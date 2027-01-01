import { NextResponse } from 'next/server';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { constantTimeHexEqual, hashSecretToken } from '@/lib/emailProvider';
import { enforcePersistentRateLimit, getClientIp } from '@/lib/rateLimit';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const MAX_CODE_ATTEMPTS = 5;

const VerifySchema = z.object({
    code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit verification code'),
});

export async function POST(request) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireAuth(request, { role: 'owner', allowUnverifiedEmail: true, allowMustChangePassword: true });
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();
        const ip = getClientIp(request);

        const limited =
            (await enforcePersistentRateLimit(sql, request, {
                keyPrefix: 'contact-verify-cafe',
                identifier: auth.cafe.slug,
                includeIp: false,
                maxRequests: 10,
                windowMs: 15 * 60_000,
            })) ||
            (await enforcePersistentRateLimit(sql, request, {
                keyPrefix: 'contact-verify-ip',
                includeIp: true,
                maxRequests: 20,
                windowMs: 15 * 60_000,
            }));
        if (limited) return limited;

        const body = await request.json().catch(() => ({}));
        const parsed = VerifySchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { message: parsed.error?.issues?.[0]?.message || 'Enter the 6-digit code' },
                { status: 400 }
            );
        }

        const latestRows = await sql`
            SELECT id, email, code_hash, attempts
            FROM email_verification_codes
            WHERE user_id = ${auth.user.id}
              AND cafe_id = ${auth.cafe.slug}
              AND verified_at IS NULL
              AND expires_at > NOW()
            ORDER BY created_at DESC
            LIMIT 1
        `;
        if (latestRows.length === 0) {
            return NextResponse.json(
                { message: 'Verification code expired or missing. Please request a new code.' },
                { status: 400 }
            );
        }

        const latest = latestRows[0];
        if (Number(latest.attempts) >= MAX_CODE_ATTEMPTS) {
            return NextResponse.json(
                { message: 'Maximum verification attempts exceeded. Request a new code.' },
                { status: 429 }
            );
        }

        const incremented = await sql`
            UPDATE email_verification_codes
            SET attempts = attempts + 1
            WHERE id = ${latest.id}
              AND verified_at IS NULL
              AND expires_at > NOW()
              AND attempts < ${MAX_CODE_ATTEMPTS}
            RETURNING id, email, code_hash
        `;
        if (incremented.length === 0) {
            return NextResponse.json(
                { message: 'Verification code expired or maximum attempts exceeded.' },
                { status: 400 }
            );
        }

        const active = incremented[0];
        const expectedHash = active.code_hash;
        const suppliedHash = hashSecretToken(`${auth.user.id}:${active.email}:${parsed.data.code}`);
        if (!constantTimeHexEqual(suppliedHash, expectedHash)) {
            return NextResponse.json({ message: 'Invalid verification code' }, { status: 400 });
        }

        await sql`
            UPDATE email_verification_codes
            SET verified_at = NOW()
            WHERE id = ${active.id}
        `;
        try {
            await sql`
                UPDATE cafe_users
                SET email = ${active.email}, email_verified_at = NOW(), email_verification_required = false
                WHERE id = ${auth.user.id} AND cafe_id = ${auth.cafe.slug}
            `;
        } catch (updateErr) {
            if (updateErr?.code === '42703') {
                await sql`
                    UPDATE cafe_users
                    SET email = ${active.email}, email_verified_at = NOW()
                    WHERE id = ${auth.user.id} AND cafe_id = ${auth.cafe.slug}
                `;
            } else {
                throw updateErr;
            }
        }
        await sql`
            UPDATE cafes
            SET owner_email = ${active.email}, owner_email_verified_at = NOW()
            WHERE slug = ${auth.cafe.slug}
        `;

        await recordCafeAudit(sql, {
            cafeSlug: auth.cafe.slug,
            actorUserId: auth.user.id,
            actorName: auth.user.name,
            actorRole: auth.user.role,
            action: 'owner_email_verified',
            targetType: 'cafe_user',
            targetId: auth.user.id,
            ip,
            details: `email=${active.email}`,
        });

        return NextResponse.json({ verified: true, email: active.email });
    } catch (err) {
        if (err?.code === '42P01' || err?.code === '42703') {
            return NextResponse.json(
                { message: 'Owner email verification requires database migration 004. Please run npm run migrate first.' },
                { status: 503 }
            );
        }
        captureServerError({ err, route: '/api/cafe/contact/verify-code', message: 'Verify contact code error' });
        return NextResponse.json({ message: 'Failed to verify code' }, { status: 500 });
    }
}
