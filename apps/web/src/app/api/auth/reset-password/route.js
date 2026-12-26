import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { constantTimeHexEqual, hashSecretToken, sendAndLogEmail } from '@/lib/emailProvider';
import { validateNewPassword } from '@/lib/passwordPolicy';
import { enforcePersistentRateLimit, getClientIp } from '@/lib/rateLimit';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const BCRYPT_COST = 12;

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
        const hashValid = constantTimeHexEqual(tokenHash, row.token_hash);
        const notExpired = new Date(row.expires_at).getTime() > Date.now();
        if (!hashValid || row.used_at || !notExpired || row.role !== 'owner' || row.is_active === false) {
            return NextResponse.json({ message: 'Invalid or expired reset link' }, { status: 400 });
        }

        const policy = validateNewPassword(newPassword, {
            cafeSlug: row.cafe_id,
            cafeName: row.cafe_name,
        });
        if (!policy.valid) {
            return NextResponse.json({ message: policy.error }, { status: 400 });
        }

        const consumed = await sql`
            UPDATE password_reset_tokens
            SET used_at = NOW()
            WHERE id = ${row.reset_id} AND used_at IS NULL AND expires_at > NOW()
            RETURNING id
        `;
        if (consumed.length === 0) {
            return NextResponse.json({ message: 'Invalid or expired reset link' }, { status: 400 });
        }

        const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);

        const updatedUser = await sql`
            UPDATE cafe_users
            SET
                password_hash = ${passwordHash},
                must_change_password = false,
                token_version = COALESCE(token_version, 1) + 1
            WHERE id = ${row.user_id} AND cafe_id = ${row.cafe_id}
            RETURNING COALESCE(token_version, 1) AS token_version
        `;
        const nextVersion = Number(updatedUser[0]?.token_version || 2);
        await sql`
            UPDATE cafe_users
            SET temp_password_expires_at = NULL
            WHERE id = ${row.user_id} AND cafe_id = ${row.cafe_id}
        `.catch(() => {});

        await sql`
            UPDATE cafes
            SET password = ${passwordHash}, token_version = ${nextVersion}
            WHERE slug = ${row.cafe_id}
        `;

        // Invalidate all other unused reset tokens for this owner
        await sql`
            UPDATE password_reset_tokens
            SET used_at = NOW()
            WHERE user_id = ${row.user_id} AND used_at IS NULL
        `;

        await Promise.all([
            sql`
                INSERT INTO password_audit_logs (id, cafe_slug, actor_user_id, actor_name, ip, success, reason)
                VALUES (${crypto.randomUUID()}, ${row.cafe_id}, ${row.user_id}, ${row.user_name}, ${ip}, true, 'email_reset')
            `.catch(() => {}),
            recordCafeAudit(sql, {
                cafeSlug: row.cafe_id,
                actorUserId: row.user_id,
                actorName: row.user_name,
                actorRole: 'owner',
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
                text: `Your owner password for ${row.cafe_id} was just changed. All prior sessions have been signed out.`,
                html: `<p>Your owner password for <strong>${row.cafe_name || row.cafe_id}</strong> (${row.cafe_id}) was just changed. All prior sessions have been signed out.</p><p>If you did not perform this change, contact support immediately.</p>`,
            });
        }

        return NextResponse.json({ message: 'Password reset successful. Please sign in with your new password.' });
    } catch (err) {
        captureServerError({ err, route: '/api/auth/reset-password', message: 'Reset password error' });
        return NextResponse.json({ message: 'Failed to reset password' }, { status: 500 });
    }
}
