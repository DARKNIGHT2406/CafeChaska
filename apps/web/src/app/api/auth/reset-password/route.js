import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { constantTimeHexEqual, hashSecretToken, sendAndLogEmail } from '@/lib/emailProvider';
import { recordPasswordAudit } from '@/lib/passwordChange';
import { validateNewPassword } from '@/lib/passwordPolicy';
import { normalizeRole } from '@/lib/permissions';
import { enforcePersistentRateLimit, getClientIp } from '@/lib/rateLimit';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const BCRYPT_COST = 12;

async function commitResetPasswordAtomic(sql, { resetId, userId, cafeId, passwordHash }) {
    const runAtomic = (withTempExpiryCol) => {
        if (withTempExpiryCol) {
            return sql`
                WITH consumed AS (
                    UPDATE password_reset_tokens
                    SET used_at = NOW()
                    WHERE id = ${resetId} AND used_at IS NULL AND expires_at > NOW()
                    RETURNING id
                ),
                updated_user AS (
                    UPDATE cafe_users u
                    SET
                        password_hash = ${passwordHash},
                        must_change_password = false,
                        temp_password_expires_at = NULL,
                        token_version = COALESCE(u.token_version, 1) + 1
                    FROM consumed
                    WHERE u.id = ${userId} AND u.cafe_id = ${cafeId} AND u.is_active = true
                    RETURNING u.role, COALESCE(u.token_version, 1) AS token_version
                ),
                updated_cafe AS (
                    UPDATE cafes c
                    SET password = ${passwordHash}, token_version = uu.token_version
                    FROM updated_user uu
                    WHERE c.slug = ${cafeId} AND uu.role = 'owner'
                    RETURNING c.slug
                ),
                invalidated_siblings AS (
                    UPDATE password_reset_tokens t
                    SET used_at = NOW()
                    FROM consumed
                    WHERE t.user_id = ${userId}
                      AND t.id <> ${resetId}
                      AND t.used_at IS NULL
                    RETURNING t.id
                )
                SELECT uu.role, uu.token_version, (SELECT COUNT(*) FROM updated_cafe) AS cafe_updated
                FROM updated_user uu
            `;
        }

        return sql`
            WITH consumed AS (
                UPDATE password_reset_tokens
                SET used_at = NOW()
                WHERE id = ${resetId} AND used_at IS NULL AND expires_at > NOW()
                RETURNING id
            ),
            updated_user AS (
                UPDATE cafe_users u
                SET
                    password_hash = ${passwordHash},
                    must_change_password = false,
                    token_version = COALESCE(u.token_version, 1) + 1
                FROM consumed
                WHERE u.id = ${userId} AND u.cafe_id = ${cafeId} AND u.is_active = true
                RETURNING u.role, COALESCE(u.token_version, 1) AS token_version
            ),
            updated_cafe AS (
                UPDATE cafes c
                SET password = ${passwordHash}, token_version = uu.token_version
                FROM updated_user uu
                WHERE c.slug = ${cafeId} AND uu.role = 'owner'
                RETURNING c.slug
            ),
            invalidated_siblings AS (
                UPDATE password_reset_tokens t
                SET used_at = NOW()
                FROM consumed
                WHERE t.user_id = ${userId}
                  AND t.id <> ${resetId}
                  AND t.used_at IS NULL
                RETURNING t.id
            )
            SELECT uu.role, uu.token_version, (SELECT COUNT(*) FROM updated_cafe) AS cafe_updated
            FROM updated_user uu
        `;
    };

    try {
        return await runAtomic(true);
    } catch (err) {
        if (err?.code === '42703') {
            return await runAtomic(false);
        }
        throw err;
    }
}

export async function POST(request) {
    try {
        await ensureSchema();
        const sql = getSql();
        const ip = getClientIp(request);

        const body = await request.json().catch(() => ({}));
        const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
        const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

        const tokenHash = rawToken ? hashSecretToken(rawToken) : '';
        const limited =
            (await enforcePersistentRateLimit(sql, request, {
                keyPrefix: 'reset-pw-ip',
                includeIp: true,
                maxRequests: 15,
                windowMs: 15 * 60_000,
            })) ||
            (tokenHash
                ? await enforcePersistentRateLimit(sql, request, {
                      keyPrefix: 'reset-pw-tok',
                      identifier: tokenHash.slice(0, 24),
                      includeIp: false,
                      maxRequests: 10,
                      windowMs: 15 * 60_000,
                  })
                : null);
        if (limited) return limited;

        if (!rawToken || !newPassword) {
            return NextResponse.json({ message: 'Reset token and new password are required' }, { status: 400 });
        }

        const rows = await sql`
            SELECT t.id AS reset_id, t.token_hash, t.user_id, t.cafe_id, t.expires_at, t.used_at,
                   u.name AS user_name, u.email AS user_email, u.role, u.is_active,
                   c.name AS cafe_name
            FROM password_reset_tokens t
            JOIN cafe_users u ON u.id = t.user_id AND u.cafe_id = t.cafe_id
            JOIN cafes c ON c.slug = t.cafe_id
            WHERE t.token_hash = ${tokenHash}
            LIMIT 1
        `;

        if (rows.length === 0) {
            return NextResponse.json({ message: 'Invalid or expired reset link' }, { status: 400 });
        }

        const row = rows[0];
        const targetRole = normalizeRole(row.role);
        const hashValid = constantTimeHexEqual(tokenHash, row.token_hash);
        const notExpired = new Date(row.expires_at).getTime() > Date.now();
        if (!hashValid || row.used_at || !notExpired || !targetRole || row.is_active === false) {
            return NextResponse.json({ message: 'Invalid or expired reset link' }, { status: 400 });
        }

        const policy = validateNewPassword(newPassword, {
            cafeSlug: row.cafe_id,
            cafeName: row.cafe_name,
        });
        if (!policy.valid) {
            return NextResponse.json({ message: policy.error }, { status: 400 });
        }

        const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
        const committed = await commitResetPasswordAtomic(sql, {
            resetId: row.reset_id,
            userId: row.user_id,
            cafeId: row.cafe_id,
            passwordHash,
        });

        if (committed.length === 0) {
            return NextResponse.json({ message: 'Invalid or expired reset link' }, { status: 400 });
        }

        await Promise.all([
            recordPasswordAudit(sql, {
                cafeSlug: row.cafe_id,
                actorUserId: row.user_id,
                actorName: row.user_name,
                ip,
                success: true,
                reason: 'email_reset',
                route: '/api/auth/reset-password',
            }),
            recordCafeAudit(sql, {
                cafeSlug: row.cafe_id,
                actorUserId: row.user_id,
                actorName: row.user_name,
                actorRole: targetRole,
                action: 'password_reset_completed',
                targetType: 'cafe_user',
                targetId: row.user_id,
                ip,
            }),
        ]);

        if (row.user_email) {
            await sendAndLogEmail(sql, {
                to: row.user_email,
                cafeSlug: row.cafe_id,
                template: 'password_changed_notice',
                subject: `Your ${row.cafe_name || row.cafe_id} password was changed`,
                text: `Your ${targetRole} password for ${row.cafe_id} was just changed. All prior sessions have been signed out.`,
                html: `<p>Your <strong>${targetRole}</strong> password for <strong>${row.cafe_name || row.cafe_id}</strong> (${row.cafe_id}) was just changed. All prior sessions have been signed out.</p><p>If you did not perform this change, contact support immediately.</p>`,
            });
        }

        return NextResponse.json({ message: 'Password reset successful. Please sign in with your new password.' });
    } catch (err) {
        captureServerError({ err, route: '/api/auth/reset-password', message: 'Reset password error' });
        return NextResponse.json({ message: 'Failed to reset password' }, { status: 500 });
    }
}
