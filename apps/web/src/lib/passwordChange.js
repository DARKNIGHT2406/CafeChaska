import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { validateNewPassword } from '@/lib/passwordPolicy';
import {
    checkPersistentRateLimit,
    clearPersistentRateLimit,
    getClientIp,
    incrementPersistentRateLimit,
} from '@/lib/rateLimit';
import { attachAuthCookie, signCafeToken } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

const BCRYPT_COST = 12;
const FAIL_WINDOW_MS = 15 * 60_000;
const MAX_USER_FAILS = 5;
const MAX_IP_FAILS = 15;

export async function recordPasswordAudit(
    sql,
    { cafeSlug, actorUserId = '', actorName = '', ip, success, reason, route = '/api/auth/change-password' }
) {
    try {
        await sql`
            INSERT INTO password_audit_logs (id, cafe_slug, actor_user_id, actor_name, ip, success, reason)
            VALUES (
                ${crypto.randomUUID()},
                ${cafeSlug},
                ${String(actorUserId || '').slice(0, 80)},
                ${String(actorName || '').slice(0, 80)},
                ${ip},
                ${Boolean(success)},
                ${String(reason || '').slice(0, 64)}
            )
        `;
    } catch (auditErr) {
        if (auditErr?.code === '42703') {
            try {
                await sql`
                    INSERT INTO password_audit_logs (id, cafe_slug, ip, success, reason)
                    VALUES (${crypto.randomUUID()}, ${cafeSlug}, ${ip}, ${Boolean(success)}, ${String(reason || '').slice(0, 64)})
                `;
            } catch (fallbackErr) {
                captureServerError({ err: fallbackErr, route, message: 'Password audit log fallback write failed' });
            }
            return;
        }
        // Best-effort audit logging: never fail an already-committed password change or leak DB errors.
        captureServerError({ err: auditErr, route, message: 'Password audit log write failed' });
    }
}

async function commitUserAndOptionalOwnerTx(sql, { userId, cafeSlug, hashed, currentHash, nextVersion, includeOwnerCafeUpdate }) {
    const runTx = async (clearTempExpiry) => {
        return sql.transaction((tx) => {
            const ops = [
                clearTempExpiry
                    ? tx`
                        UPDATE cafe_users
                        SET
                            password_hash = ${hashed},
                            must_change_password = false,
                            temp_password_expires_at = NULL,
                            token_version = ${nextVersion}
                        WHERE id = ${userId} AND cafe_id = ${cafeSlug} AND password_hash = ${currentHash}
                        RETURNING id, cafe_id, name, username, role, COALESCE(token_version, 1) AS token_version
                    `
                    : tx`
                        UPDATE cafe_users
                        SET
                            password_hash = ${hashed},
                            must_change_password = false,
                            token_version = ${nextVersion}
                        WHERE id = ${userId} AND cafe_id = ${cafeSlug} AND password_hash = ${currentHash}
                        RETURNING id, cafe_id, name, username, role, COALESCE(token_version, 1) AS token_version
                    `,
            ];

            if (includeOwnerCafeUpdate) {
                ops.push(tx`
                    UPDATE cafes
                    SET password = ${hashed}, token_version = ${nextVersion}
                    WHERE slug = ${cafeSlug}
                      AND EXISTS (
                          SELECT 1 FROM cafe_users
                          WHERE id = ${userId} AND cafe_id = ${cafeSlug} AND password_hash = ${hashed} AND role = 'owner'
                      )
                `);
            }
            return ops;
        });
    };

    try {
        return await runTx(true);
    } catch (err) {
        if (err?.code === '42703') {
            return await runTx(false);
        }
        throw err;
    }
}

/**
 * Shared hardened password change implementation used by both
 * POST /api/auth/change-password (owner/manager/staff) and PATCH /api/cafe/password (owner).
 * Enforces one shared persistent rate-limit bucket, transactional DB updates,
 * owner-only cafes.password sync, and failure+success audit logging.
 */
export async function executeAuthenticatedPasswordChange(
    request,
    auth,
    { route, auditAction }
) {
    try {
        await ensureSchema();
        const sql = getSql();
        const ip = getClientIp(request);
        const cafeSlug = auth.cafe.slug;
        const userId = auth.user.id;

        const userLimitOpts = {
            keyPrefix: 'pw-change-fail-user',
            identifier: `${cafeSlug}:${userId}`,
            includeIp: false,
            maxRequests: MAX_USER_FAILS,
            windowMs: FAIL_WINDOW_MS,
        };
        const ipLimitOpts = {
            keyPrefix: 'pw-change-fail-ip',
            identifier: '',
            includeIp: true,
            maxRequests: MAX_IP_FAILS,
            windowMs: FAIL_WINDOW_MS,
        };

        const limited =
            (await checkPersistentRateLimit(sql, request, userLimitOpts)) ||
            (await checkPersistentRateLimit(sql, request, ipLimitOpts));
        if (limited) {
            await recordPasswordAudit(sql, {
                cafeSlug,
                actorUserId: userId,
                actorName: auth.user.name,
                ip,
                success: false,
                reason: 'rate_limited',
                route,
            });
            return limited;
        }

        const body = await request.json().catch(() => ({}));
        const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
        const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
        if (!currentPassword || !newPassword) {
            return NextResponse.json({ message: 'Current password and new password are required' }, { status: 400 });
        }

        let userRow = null;
        let cafeUsersMissing = false;
        try {
            const userRows = await sql`
                SELECT u.id, u.cafe_id, u.name, u.username, u.role, u.password_hash,
                       COALESCE(u.token_version, 1) AS token_version,
                       c.id AS cafe_row_id, c.name AS cafe_name
                FROM cafe_users u
                JOIN cafes c ON c.slug = u.cafe_id
                WHERE u.id = ${userId} AND u.cafe_id = ${cafeSlug} AND u.is_active = true
                LIMIT 1
            `;
            userRow = userRows[0] || null;
        } catch (err) {
            if (err?.code === '42P01') {
                cafeUsersMissing = true;
            } else {
                throw err;
            }
        }

        if (userRow) {
            const isMatch = await bcrypt.compare(currentPassword, userRow.password_hash);
            if (!isMatch) {
                await Promise.all([
                    incrementPersistentRateLimit(sql, request, userLimitOpts),
                    incrementPersistentRateLimit(sql, request, ipLimitOpts),
                    recordPasswordAudit(sql, {
                        cafeSlug,
                        actorUserId: userId,
                        actorName: userRow.name,
                        ip,
                        success: false,
                        reason: 'wrong_current_password',
                        route,
                    }),
                ]);
                return NextResponse.json({ message: 'Current password is incorrect' }, { status: 400 });
            }

            const policy = validateNewPassword(newPassword, {
                currentPassword,
                cafeSlug,
                cafeName: userRow.cafe_name,
            });
            if (!policy.valid) {
                await recordPasswordAudit(sql, {
                    cafeSlug,
                    actorUserId: userId,
                    actorName: userRow.name,
                    ip,
                    success: false,
                    reason: policy.reason || 'policy_rejected',
                    route,
                });
                return NextResponse.json({ message: policy.error }, { status: 400 });
            }

            const hashed = await bcrypt.hash(newPassword, BCRYPT_COST);
            const nextVersion = Number(userRow.token_version || 1) + 1;
            const txResults = await commitUserAndOptionalOwnerTx(sql, {
                userId,
                cafeSlug,
                hashed,
                currentHash: userRow.password_hash,
                nextVersion,
                includeOwnerCafeUpdate: userRow.role === 'owner',
            });

            const updatedUsers = txResults[0] || [];
            if (updatedUsers.length === 0) {
                return NextResponse.json(
                    { message: 'Password update conflicted with another change. Please try again.' },
                    { status: 409 }
                );
            }

            await Promise.all([
                clearPersistentRateLimit(sql, request, userLimitOpts),
                clearPersistentRateLimit(sql, request, ipLimitOpts),
                recordPasswordAudit(sql, {
                    cafeSlug,
                    actorUserId: userId,
                    actorName: userRow.name,
                    ip,
                    success: true,
                    reason: 'updated',
                    route,
                }),
                recordCafeAudit(sql, {
                    cafeSlug,
                    actorUserId: userId,
                    actorName: userRow.name,
                    actorRole: userRow.role,
                    action: auditAction || (userRow.role === 'owner' ? 'owner_password_changed' : 'user_password_changed'),
                    targetType: 'cafe_user',
                    targetId: userId,
                    ip,
                }),
            ]);

            const freshToken = signCafeToken(
                { id: userRow.cafe_row_id, slug: cafeSlug, name: userRow.cafe_name, tokenVersion: nextVersion },
                { id: userId, role: userRow.role, name: userRow.name, tokenVersion: nextVersion }
            );
            const response = NextResponse.json({
                message: 'Password updated successfully',
                mustChangePassword: false,
                role: userRow.role,
            });
            return attachAuthCookie(response, freshToken, request);
        }

        // Backward-compatible legacy owner path only when cafe_users table/owner row does not yet exist
        if (auth.user.role !== 'owner' || (!cafeUsersMissing && userId !== `owner-${cafeSlug}`)) {
            return NextResponse.json({ message: 'User account not found' }, { status: 404 });
        }

        const cafeRows = await sql`
            SELECT id, slug, name, password, COALESCE(token_version, 1) AS token_version
            FROM cafes
            WHERE slug = ${cafeSlug}
            LIMIT 1
        `;
        if (cafeRows.length === 0) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }

        const cafeRow = cafeRows[0];
        const isMatch = await bcrypt.compare(currentPassword, cafeRow.password);
        if (!isMatch) {
            await Promise.all([
                incrementPersistentRateLimit(sql, request, userLimitOpts),
                incrementPersistentRateLimit(sql, request, ipLimitOpts),
                recordPasswordAudit(sql, {
                    cafeSlug,
                    actorUserId: userId,
                    actorName: auth.user.name,
                    ip,
                    success: false,
                    reason: 'wrong_current_password',
                    route,
                }),
            ]);
            return NextResponse.json({ message: 'Current password is incorrect' }, { status: 400 });
        }

        const policy = validateNewPassword(newPassword, {
            currentPassword,
            cafeSlug: cafeRow.slug,
            cafeName: cafeRow.name,
        });
        if (!policy.valid) {
            await recordPasswordAudit(sql, {
                cafeSlug,
                actorUserId: userId,
                actorName: auth.user.name,
                ip,
                success: false,
                reason: policy.reason || 'policy_rejected',
                route,
            });
            return NextResponse.json({ message: policy.error }, { status: 400 });
        }

        const hashed = await bcrypt.hash(newPassword, BCRYPT_COST);
        const updatedCafes = await sql`
            UPDATE cafes
            SET
                password = ${hashed},
                token_version = COALESCE(token_version, 1) + 1
            WHERE slug = ${cafeSlug} AND password = ${cafeRow.password}
            RETURNING id, slug, COALESCE(token_version, 1) AS token_version
        `;
        if (updatedCafes.length === 0) {
            return NextResponse.json(
                { message: 'Password update conflicted with another change. Please try again.' },
                { status: 409 }
            );
        }

        const nextVersion = Number(updatedCafes[0].token_version);
        await Promise.all([
            clearPersistentRateLimit(sql, request, userLimitOpts),
            clearPersistentRateLimit(sql, request, ipLimitOpts),
            recordPasswordAudit(sql, {
                cafeSlug,
                actorUserId: userId,
                actorName: auth.user.name,
                ip,
                success: true,
                reason: 'updated',
                route,
            }),
            recordCafeAudit(sql, {
                cafeSlug,
                actorUserId: userId,
                actorName: auth.user.name,
                actorRole: 'owner',
                action: auditAction || 'owner_password_changed',
                targetType: 'cafe_user',
                targetId: userId,
                ip,
            }),
        ]);

        const freshToken = signCafeToken(
            { id: cafeRow.id, slug: cafeRow.slug, name: cafeRow.name, tokenVersion: nextVersion },
            { ...auth.user, tokenVersion: nextVersion }
        );
        const response = NextResponse.json({
            message: 'Password updated successfully',
            mustChangePassword: false,
            role: 'owner',
        });
        return attachAuthCookie(response, freshToken, request);
    } catch (err) {
        captureServerError({ err, route, message: 'Password change error' });
        return NextResponse.json({ message: 'Failed to update password' }, { status: 500 });
    }
}
