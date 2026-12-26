import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { hashSecretToken, isEmailDeliveryConfigured, sendAndLogEmail } from '@/lib/emailProvider';
import { enforcePersistentRateLimit, getClientIp } from '@/lib/rateLimit';
import { captureServerError, logWarn } from '@/lib/logger';

export const runtime = 'nodejs';

const GENERIC_MESSAGE = 'If an account with a verified owner email matches, we sent a password reset link.';

const ForgotSchema = z.object({
    cafeId: z.string().trim().min(1).max(60),
    email: z.string().trim().email().max(160),
});

function resolveResetBaseUrl(request) {
    if (process.env.FRONTEND_URL) {
        try {
            return new URL(process.env.FRONTEND_URL).origin;
        } catch {
            return process.env.FRONTEND_URL.replace(/\/+$/, '');
        }
    }
    const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || 'localhost:3000';
    const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || (host.startsWith('localhost') ? 'http' : 'https');
    return `${proto}://${host}`;
}

export async function POST(request) {
    try {
        if (!isEmailDeliveryConfigured()) {
            return NextResponse.json(
                {
                    message: 'Password reset emails are unavailable because server email delivery (RESEND_API_KEY / MAIL_FROM) is not configured. Ask a platform administrator for a temporary password.',
                    code: 'EMAIL_NOT_CONFIGURED',
                },
                { status: 503 }
            );
        }

        await ensureSchema();
        const sql = getSql();
        const ip = getClientIp(request);

        const body = await request.json().catch(() => ({}));
        const parsed = ForgotSchema.safeParse(body);
        const cafeIdentifier = String(body?.cafeId || '').trim().slice(0, 60);

        const limited =
            (await enforcePersistentRateLimit(sql, request, {
                keyPrefix: 'forgot-pw-ip',
                includeIp: true,
                maxRequests: 15,
                windowMs: 15 * 60_000,
            })) ||
            (cafeIdentifier
                ? await enforcePersistentRateLimit(sql, request, {
                      keyPrefix: 'forgot-pw-cafe',
                      identifier: cafeIdentifier,
                      includeIp: false,
                      maxRequests: 5,
                      windowMs: 15 * 60_000,
                  })
                : null);
        if (limited) return limited;

        if (!parsed.success) {
            return NextResponse.json({ message: GENERIC_MESSAGE });
        }

        const cafeId = parsed.data.cafeId;
        const cleanEmail = parsed.data.email.toLowerCase();

        // Constant-work pre-hash so timing stays uniform regardless of account match
        const rawToken = crypto.randomBytes(32).toString('base64url');
        const tokenHash = hashSecretToken(rawToken);

        const rows = await sql`
            SELECT u.id, u.cafe_id, u.name, u.email, c.name AS cafe_name
            FROM cafe_users u
            JOIN cafes c ON c.slug = u.cafe_id
            WHERE u.cafe_id = ${cafeId}
              AND u.role = 'owner'
              AND u.is_active = true
              AND u.email_verified_at IS NOT NULL
              AND LOWER(COALESCE(u.email, '')) = ${cleanEmail}
            LIMIT 1
        `;

        if (rows.length > 0) {
            const owner = rows[0];
            await sql`
                INSERT INTO password_reset_tokens (
                    id, token_hash, user_id, cafe_id, expires_at, ip
                )
                VALUES (
                    ${crypto.randomUUID()},
                    ${tokenHash},
                    ${owner.id},
                    ${owner.cafe_id},
                    NOW() + INTERVAL '30 minutes',
                    ${ip}
                )
            `;

            const resetUrl = `${resolveResetBaseUrl(request)}/reset-password?token=${encodeURIComponent(rawToken)}`;
            const emailResult = await sendAndLogEmail(sql, {
                to: cleanEmail,
                cafeSlug: owner.cafe_id,
                template: 'password_reset_link',
                subject: `Reset your ${owner.cafe_name || owner.cafe_id} password`,
                text: `A password reset was requested for ${owner.cafe_id}. Open this single-use link within 30 minutes to reset your password: ${resetUrl}`,
                html: `<p>A password reset was requested for <strong>${owner.cafe_name || owner.cafe_id}</strong> (${owner.cafe_id}).</p><p><a href="${resetUrl}">Reset Password (valid 30 minutes, single-use)</a></p><p>If you did not request this, you can safely ignore this email.</p>`,
            });
            if (!emailResult.ok) {
                logWarn({
                    route: '/api/auth/forgot-password',
                    cafeSlug: owner.cafe_id,
                    code: emailResult.errorCode || 'EMAIL_FAILED',
                    message: 'Password reset email delivery did not succeed',
                });
            }

            await recordCafeAudit(sql, {
                cafeSlug: owner.cafe_id,
                actorUserId: owner.id,
                actorName: owner.name,
                actorRole: 'owner',
                action: 'password_reset_requested',
                targetType: 'cafe_user',
                targetId: owner.id,
                ip,
            });
        }

        return NextResponse.json({ message: GENERIC_MESSAGE });
    } catch (err) {
        captureServerError({ err, route: '/api/auth/forgot-password', message: 'Forgot password error' });
        return NextResponse.json({ message: GENERIC_MESSAGE });
    }
}
