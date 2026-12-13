import { NextResponse } from 'next/server';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { ensureSchema, getSql } from '@/lib/db';
import { validateNewPassword } from '@/lib/passwordPolicy';
import {
    checkPersistentRateLimit,
    clearPersistentRateLimit,
    getClientIp,
    incrementPersistentRateLimit,
} from '@/lib/rateLimit';
import {
    attachAuthCookie,
    requireCafeAdmin,
    signCafeToken,
    verifySameOrigin,
} from '@/lib/serverAuth';

export const runtime = 'nodejs';

const BCRYPT_COST = 12;
const FAIL_WINDOW_MS = 15 * 60_000;
const MAX_CAFE_FAILS = 5;
const MAX_IP_FAILS = 15;

async function recordPasswordAudit(sql, { cafeSlug, ip, success, reason }) {
    try {
        await sql`
            INSERT INTO password_audit_logs (id, cafe_slug, ip, success, reason)
            VALUES (${crypto.randomUUID()}, ${cafeSlug}, ${ip}, ${Boolean(success)}, ${String(reason || '').slice(0, 64)})
        `;
    } catch (auditErr) {
        // Never fail an already-succeeded password change or leak audit internals
        console.error('Password audit log write failed:', auditErr?.code || 'unknown');
    }
}

export async function PATCH(request) {
    try {
        const originError = verifySameOrigin(request);
        if (originError) return originError;

        const auth = await requireCafeAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();
        const cafeSlug = auth.cafe.slug;
        const clientIp = getClientIp(request);

        const cafeLimitOpts = {
            keyPrefix: 'pw-fail-cafe',
            identifier: cafeSlug,
            includeIp: false,
            maxRequests: MAX_CAFE_FAILS,
            windowMs: FAIL_WINDOW_MS,
        };
        const ipLimitOpts = {
            keyPrefix: 'pw-fail-ip',
            identifier: '',
            includeIp: true,
            maxRequests: MAX_IP_FAILS,
            windowMs: FAIL_WINDOW_MS,
        };

        const limited =
            (await checkPersistentRateLimit(sql, request, cafeLimitOpts)) ||
            (await checkPersistentRateLimit(sql, request, ipLimitOpts));
        if (limited) {
            await recordPasswordAudit(sql, {
                cafeSlug,
                ip: clientIp,
                success: false,
                reason: 'rate_limited',
            });
            return limited;
        }

        const body = await request.json().catch(() => ({}));
        const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
        const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

        if (!currentPassword || !newPassword) {
            return NextResponse.json({ message: 'Current password and new password are required' }, { status: 400 });
        }

        const rows = await sql`
            SELECT id, slug, name, password
            FROM cafes
            WHERE slug = ${cafeSlug}
            LIMIT 1
        `;

        if (rows.length === 0) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }

        const cafeRow = rows[0];
        const currentHash = cafeRow.password;

        const isMatch = await bcrypt.compare(currentPassword, currentHash);
        if (!isMatch) {
            await Promise.all([
                incrementPersistentRateLimit(sql, request, cafeLimitOpts),
                incrementPersistentRateLimit(sql, request, ipLimitOpts),
                recordPasswordAudit(sql, {
                    cafeSlug,
                    ip: clientIp,
                    success: false,
                    reason: 'wrong_current_password',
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
                ip: clientIp,
                success: false,
                reason: policy.reason || 'policy_rejected',
            });
            return NextResponse.json({ message: policy.error }, { status: 400 });
        }

        const hashed = await bcrypt.hash(newPassword, BCRYPT_COST);

        const updatedRows = await sql`
            UPDATE cafes
            SET
                password = ${hashed},
                token_version = COALESCE(token_version, 1) + 1
            WHERE slug = ${cafeSlug} AND password = ${currentHash}
            RETURNING id, slug, COALESCE(token_version, 1) AS token_version
        `;

        if (updatedRows.length === 0) {
            await recordPasswordAudit(sql, {
                cafeSlug,
                ip: clientIp,
                success: false,
                reason: 'concurrent_update_conflict',
            });
            return NextResponse.json(
                { message: 'Password could not be updated because credentials changed. Please sign in and retry.' },
                { status: 409 }
            );
        }

        await clearPersistentRateLimit(sql, request, cafeLimitOpts);

        const updatedCafe = updatedRows[0];
        const nextToken = signCafeToken({
            id: updatedCafe.id,
            slug: updatedCafe.slug,
            tokenVersion: updatedCafe.token_version,
        });

        await recordPasswordAudit(sql, {
            cafeSlug,
            ip: clientIp,
            success: true,
            reason: 'updated',
        });

        const response = NextResponse.json({
            message: 'Password updated successfully. Other active sessions have been signed out.',
        });
        return attachAuthCookie(response, nextToken, request);
    } catch (err) {
        console.error('Change password error:', err?.name || 'Error');
        return NextResponse.json({ message: 'Failed to update password' }, { status: 500 });
    }
}
