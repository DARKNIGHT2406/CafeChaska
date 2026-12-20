import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { hashSecretToken, sendAndLogEmail } from '@/lib/emailProvider';
import { enforcePersistentRateLimit, getClientIp } from '@/lib/rateLimit';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError, logWarn } from '@/lib/logger';

export const runtime = 'nodejs';

const ContactSchema = z.object({
    email: z.string().trim().email('Enter a valid email address').max(160),
    phone: z
        .string()
        .trim()
        .max(24)
        .optional()
        .default('')
        .refine((v) => !v || /^[0-9+\-\s()]{7,20}$/.test(v), 'Enter a valid phone number'),
});

export async function POST(request) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireAuth(request, { role: 'owner', allowUnverifiedEmail: true });
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();
        const ip = getClientIp(request);

        const limited =
            (await enforcePersistentRateLimit(sql, request, {
                keyPrefix: 'contact-req-cafe',
                identifier: auth.cafe.slug,
                includeIp: false,
                maxRequests: 5,
                windowMs: 15 * 60_000,
            })) ||
            (await enforcePersistentRateLimit(sql, request, {
                keyPrefix: 'contact-req-ip',
                includeIp: true,
                maxRequests: 15,
                windowMs: 15 * 60_000,
            }));
        if (limited) return limited;

        const body = await request.json().catch(() => ({}));
        const parsed = ContactSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { message: parsed.error?.issues?.[0]?.message || 'Valid email is required' },
                { status: 400 }
            );
        }

        const cleanEmail = parsed.data.email.toLowerCase();
        const cleanPhone = parsed.data.phone || '';

        const existingRows = await sql`
            SELECT email, email_verified_at
            FROM cafe_users
            WHERE id = ${auth.user.id} AND cafe_id = ${auth.cafe.slug}
            LIMIT 1
        `;
        if (existingRows.length === 0) {
            await sql`
                INSERT INTO cafe_users (
                    id, cafe_id, name, username, email, password_hash, role,
                    is_active, must_change_password, token_version, created_at
                )
                SELECT
                    ${auth.user.id},
                    c.slug,
                    COALESCE(NULLIF(TRIM(c.name), ''), c.slug),
                    'owner',
                    NULL,
                    c.password,
                    'owner',
                    true,
                    false,
                    COALESCE(c.token_version, 1),
                    COALESCE(c.created_at, NOW())
                FROM cafes c
                WHERE c.slug = ${auth.cafe.slug}
                ON CONFLICT (cafe_id, username) DO NOTHING
            `;
        }
        const prevEmail = String(existingRows[0]?.email || '').toLowerCase();
        const emailChanged = prevEmail !== cleanEmail;

        await sql`
            UPDATE cafe_users
            SET
                email = ${cleanEmail},
                phone = ${cleanPhone},
                email_verified_at = CASE WHEN ${emailChanged} THEN NULL ELSE email_verified_at END
            WHERE id = ${auth.user.id} AND cafe_id = ${auth.cafe.slug}
        `;
        await sql`
            UPDATE cafes
            SET
                owner_email = ${cleanEmail},
                owner_phone = ${cleanPhone},
                owner_email_verified_at = CASE WHEN ${emailChanged} THEN NULL ELSE owner_email_verified_at END
            WHERE slug = ${auth.cafe.slug}
        `;

        const code = String(crypto.randomInt(100000, 1000000));
        const codeHash = hashSecretToken(`${auth.user.id}:${cleanEmail}:${code}`);

        await sql`
            INSERT INTO email_verification_codes (
                id, cafe_id, user_id, email, code_hash, attempts, expires_at
            )
            VALUES (
                ${crypto.randomUUID()},
                ${auth.cafe.slug},
                ${auth.user.id},
                ${cleanEmail},
                ${codeHash},
                0,
                NOW() + INTERVAL '10 minutes'
            )
        `;

        const emailResult = await sendAndLogEmail(sql, {
            to: cleanEmail,
            cafeSlug: auth.cafe.slug,
            template: 'owner_email_verification',
            subject: 'Verify your Cafe Chaska owner email',
            text: `Your Cafe Chaska verification code for ${auth.cafe.slug} is: ${code}. It expires in 10 minutes.`,
            html: `<p>Your Cafe Chaska verification code for <strong>${auth.cafe.slug}</strong> is:</p><p style="font-size:24px;font-weight:bold;letter-spacing:4px;">${code}</p><p>This code expires in 10 minutes.</p>`,
        });

        await recordCafeAudit(sql, {
            cafeSlug: auth.cafe.slug,
            actorUserId: auth.user.id,
            actorName: auth.user.name,
            actorRole: auth.user.role,
            action: 'owner_verification_code_sent',
            targetType: 'cafe_user',
            targetId: auth.user.id,
            ip,
            details: `email=${cleanEmail};delivery=${emailResult.status}`,
        });

        if (!emailResult.ok) {
            if (emailResult.errorCode === 'missing_config') {
                if (process.env.NODE_ENV === 'production') {
                    return NextResponse.json(
                        {
                            message: 'Email delivery is not configured on the server (missing RESEND_API_KEY or MAIL_FROM). Please contact your platform administrator.',
                            delivered: false,
                            deliveryStatus: 'skipped',
                            errorCode: 'missing_config',
                        },
                        { status: 503 }
                    );
                }
                logWarn({ route: '/api/cafe/contact/request-code', cafeSlug: auth.cafe.slug, code: 'EMAIL_SKIPPED', message: 'Verification email delivery skipped (missing RESEND_API_KEY or MAIL_FROM)' });
                return NextResponse.json({
                    message: 'Email provider is not configured in dev/test mode; verification email was not sent externally.',
                    delivered: false,
                    devMode: true,
                    deliveryStatus: 'skipped',
                    errorCode: 'missing_config',
                    email: cleanEmail,
                    phone: cleanPhone,
                });
            }

            return NextResponse.json(
                {
                    message: 'Mail provider failed to deliver the verification code. Please check your email settings and try again.',
                    delivered: false,
                    deliveryStatus: emailResult.status || 'failed',
                    errorCode: emailResult.errorCode || 'delivery_failed',
                },
                { status: 502 }
            );
        }

        return NextResponse.json({
            message: 'Verification code sent to your email.',
            delivered: true,
            deliveryStatus: 'sent',
            email: cleanEmail,
            phone: cleanPhone,
        });
    } catch (err) {
        if (err?.code === '42P01' || err?.code === '42703') {
            return NextResponse.json(
                { message: 'Owner email verification requires database migration 004. Please run npm run migrate first.' },
                { status: 503 }
            );
        }
        captureServerError({ err, route: '/api/cafe/contact/request-code', message: 'Request contact verification error' });
        return NextResponse.json({ message: 'Failed to send verification code' }, { status: 500 });
    }
}
