import { NextResponse } from 'next/server';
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
import {
    attachAuthCookie,
    requireAuth,
    signCafeToken,
    verifySameOrigin,
} from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const BCRYPT_COST = 12;
const FAIL_WINDOW_MS = 15 * 60_000;

export async function POST(request) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireAuth(request, { allowMustChangePassword: true, allowUnverifiedEmail: true });
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();
        const ip = getClientIp(request);
        const cafeSlug = auth.cafe.slug;
        const userId = auth.user.id;

        const userLimitOpts = {
            keyPrefix: 'user-pw-fail',
            identifier: `${cafeSlug}:${userId}`,
            includeIp: false,
            maxRequests: 5,
            windowMs: FAIL_WINDOW_MS,
        };
        const ipLimitOpts = {
            keyPrefix: 'user-pw-fail-ip',
            includeIp: true,
            maxRequests: 15,
            windowMs: FAIL_WINDOW_MS,
        };

        const limited =
            (await checkPersistentRateLimit(sql, request, userLimitOpts)) ||
            (await checkPersistentRateLimit(sql, request, ipLimitOpts));
        if (limited) return limited;

        const body = await request.json().catch(() => ({}));
        const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
        const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
        if (!currentPassword || !newPassword) {
            return NextResponse.json({ message: 'Current password and new password are required' }, { status: 400 });
        }

        const userRows = await sql`
            SELECT u.id, u.cafe_id, u.name, u.username, u.role, u.password_hash, COALESCE(u.token_version, 1) AS token_version,
                   c.id AS cafe_row_id, c.name AS cafe_name
            FROM cafe_users u
            JOIN cafes c ON c.slug = u.cafe_id
            WHERE u.id = ${userId} AND u.cafe_id = ${cafeSlug} AND u.is_active = true
            LIMIT 1
        `;
        if (userRows.length === 0) {
            return NextResponse.json({ message: 'User account not found' }, { status: 404 });
        }

        const row = userRows[0];
        const isMatch = await bcrypt.compare(currentPassword, row.password_hash);
        if (!isMatch) {
            await Promise.all([
                incrementPersistentRateLimit(sql, request, userLimitOpts),
                incrementPersistentRateLimit(sql, request, ipLimitOpts),
            ]);
            return NextResponse.json({ message: 'Current password is incorrect' }, { status: 400 });
        }

        const policy = validateNewPassword(newPassword, {
            currentPassword,
            cafeSlug,
            cafeName: row.cafe_name,
        });
        if (!policy.valid) {
            return NextResponse.json({ message: policy.error }, { status: 400 });
        }

        const hashed = await bcrypt.hash(newPassword, BCRYPT_COST);
        const updatedRows = await sql`
            UPDATE cafe_users
            SET
                password_hash = ${hashed},
                must_change_password = false,
                token_version = COALESCE(token_version, 1) + 1
            WHERE id = ${userId} AND cafe_id = ${cafeSlug} AND password_hash = ${row.password_hash}
            RETURNING id, cafe_id, name, username, role, COALESCE(token_version, 1) AS token_version
        `;
        if (updatedRows.length === 0) {
            return NextResponse.json({ message: 'Password change conflicted. Please retry.' }, { status: 409 });
        }

        const nextVersion = Number(updatedRows[0].token_version);
        await sql`
            UPDATE cafe_users
            SET temp_password_expires_at = NULL
            WHERE id = ${userId} AND cafe_id = ${cafeSlug}
        `.catch(() => {});
        if (row.role === 'owner') {
            await sql`
                UPDATE cafes
                SET password = ${hashed}, token_version = ${nextVersion}
                WHERE slug = ${cafeSlug}
            `.catch(() => {});
        }

        await Promise.all([
            clearPersistentRateLimit(sql, request, userLimitOpts),
            clearPersistentRateLimit(sql, request, ipLimitOpts),
            recordCafeAudit(sql, {
                cafeSlug,
                actorUserId: userId,
                actorName: row.name,
                actorRole: row.role,
                action: 'user_password_changed',
                targetType: 'cafe_user',
                targetId: userId,
                ip,
            }),
        ]);

        const freshToken = signCafeToken(
            { id: row.cafe_row_id, slug: cafeSlug, name: row.cafe_name, tokenVersion: nextVersion },
            { id: userId, role: row.role, name: row.name, tokenVersion: nextVersion }
        );
        const response = NextResponse.json({
            message: 'Password updated successfully',
            mustChangePassword: false,
            role: row.role,
        });
        return attachAuthCookie(response, freshToken, request);
    } catch (err) {
        captureServerError({ err, route: '/api/auth/change-password', message: 'User password change error' });
        return NextResponse.json({ message: 'Failed to update password' }, { status: 500 });
    }
}
