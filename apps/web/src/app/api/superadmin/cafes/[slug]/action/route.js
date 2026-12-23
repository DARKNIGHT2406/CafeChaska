import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { hashSecretToken, sendAndLogEmail } from '@/lib/emailProvider';
import { recordPlatformAudit, requirePlatformAdmin } from '@/lib/platformAuth';
import { getClientIp } from '@/lib/rateLimit';
import { verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const ActionSchema = z.discriminatedUnion('action', [
    z.object({
        action: z.literal('extend_trial'),
        days: z.number().int().min(1).max(90).default(14),
    }),
    z.object({
        action: z.literal('change_plan'),
        planCode: z.string().trim().min(1).max(40),
    }),
    z.object({
        action: z.literal('suspend'),
        reason: z.string().trim().max(160).optional(),
    }),
    z.object({
        action: z.literal('unsuspend'),
    }),
    z.object({
        action: z.literal('generate_reset_link'),
    }),
]);

export async function POST(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requirePlatformAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const { slug } = await context.params;
        const body = await request.json().catch(() => ({}));
        const parsed = ActionSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ message: 'Invalid super-admin action payload' }, { status: 400 });
        }

        const ip = getClientIp(request);
        await ensureSchema();
        const sql = getSql();

        const cafeRows = await sql`SELECT slug, name FROM cafes WHERE slug = ${slug} LIMIT 1`;
        if (cafeRows.length === 0) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }

        const input = parsed.data;
        let resultPayload = { ok: true };
        let auditDetails = '';

        if (input.action === 'extend_trial') {
            await sql`
                INSERT INTO subscriptions (id, cafe_slug, plan_code, status, trial_ends_at, updated_at)
                VALUES (
                    ${crypto.randomUUID()},
                    ${slug},
                    'starter',
                    'trialing',
                    NOW() + (${input.days} * INTERVAL '1 day'),
                    NOW()
                )
                ON CONFLICT (cafe_slug) DO UPDATE SET
                    status = CASE
                        WHEN subscriptions.plan_code = 'legacy' THEN subscriptions.status
                        WHEN subscriptions.status IN ('trialing', 'past_due', 'suspended', 'canceled') THEN 'trialing'
                        ELSE subscriptions.status
                    END,
                    trial_ends_at = CASE
                        WHEN subscriptions.trial_ends_at IS NOT NULL AND subscriptions.trial_ends_at > NOW()
                            THEN subscriptions.trial_ends_at + (${input.days} * INTERVAL '1 day')
                        ELSE NOW() + (${input.days} * INTERVAL '1 day')
                    END,
                    grace_ends_at = NULL,
                    updated_at = NOW()
            `;
            auditDetails = `days=${input.days}`;
            resultPayload = { ok: true, message: `Trial extended by ${input.days} days.` };
        } else if (input.action === 'change_plan') {
            const planRows = await sql`
                SELECT code, name FROM plans WHERE code = ${input.planCode} AND is_active = true LIMIT 1
            `;
            if (planRows.length === 0) {
                return NextResponse.json({ message: 'Target plan not found or inactive' }, { status: 404 });
            }
            await sql`
                INSERT INTO subscriptions (id, cafe_slug, plan_code, status, updated_at)
                VALUES (${crypto.randomUUID()}, ${slug}, ${input.planCode}, 'active', NOW())
                ON CONFLICT (cafe_slug) DO UPDATE SET
                    plan_code = ${input.planCode},
                    updated_at = NOW()
            `;
            auditDetails = `plan=${input.planCode}`;
            resultPayload = { ok: true, message: `Plan changed to ${planRows[0].name}.` };
        } else if (input.action === 'suspend') {
            const cleanReason = String(input.reason || 'Suspended by platform administrator').replace(/[<>]/g, '').trim();
            await sql`
                INSERT INTO subscriptions (id, cafe_slug, plan_code, status, updated_at)
                VALUES (${crypto.randomUUID()}, ${slug}, 'starter', 'suspended', NOW())
                ON CONFLICT (cafe_slug) DO UPDATE SET
                    status = 'suspended',
                    updated_at = NOW()
            `;
            auditDetails = `reason=${cleanReason}`;
            resultPayload = { ok: true, message: 'Cafe subscription suspended (read-only mode).' };
        } else if (input.action === 'unsuspend') {
            await sql`
                INSERT INTO subscriptions (id, cafe_slug, plan_code, status, updated_at)
                VALUES (${crypto.randomUUID()}, ${slug}, 'starter', 'active', NOW())
                ON CONFLICT (cafe_slug) DO UPDATE SET
                    status = 'active',
                    grace_ends_at = NULL,
                    updated_at = NOW()
            `;
            auditDetails = 'reactivated';
            resultPayload = { ok: true, message: 'Cafe reactivated.' };
        } else if (input.action === 'generate_reset_link') {
            const ownerRows = await sql`
                SELECT id, cafe_id, name, email, email_verified_at
                FROM cafe_users
                WHERE cafe_id = ${slug} AND role = 'owner'
                LIMIT 1
            `;
            if (ownerRows.length === 0) {
                return NextResponse.json(
                    { message: 'Owner user record not found in cafe_users; run migration 003 first' },
                    { status: 404 }
                );
            }
            const owner = ownerRows[0];
            if (!owner.email || !owner.email_verified_at) {
                return NextResponse.json(
                    { message: 'Cannot send password reset link: cafe owner has no verified email address' },
                    { status: 400 }
                );
            }

            const rawToken = crypto.randomBytes(32).toString('base64url');
            const tokenHash = hashSecretToken(rawToken);
            await sql`
                INSERT INTO password_reset_tokens (id, token_hash, user_id, cafe_id, expires_at, ip)
                VALUES (
                    ${crypto.randomUUID()},
                    ${tokenHash},
                    ${owner.id},
                    ${slug},
                    NOW() + INTERVAL '30 minutes',
                    ${ip}
                )
            `;

            const origin = process.env.FRONTEND_URL?.trim() || new URL(request.url).origin;
            const cleanOrigin = origin.replace(/\/+$/, '');
            const resetUrl = `${cleanOrigin}/reset-password?token=${encodeURIComponent(rawToken)}`;

            const mailRes = await sendAndLogEmail(sql, {
                to: String(owner.email),
                cafeSlug: slug,
                template: 'superadmin_owner_password_reset',
                subject: `Cafe Chaska — Password reset for ${cafeRows[0].name || slug}`,
                text: `A platform administrator initiated a password reset for ${cafeRows[0].name || slug} (${slug}). Open this one-time link within 30 minutes to set a new password: ${resetUrl}`,
                html: `<p>A platform administrator initiated a password reset for <strong>${cafeRows[0].name || slug}</strong> (${slug}).</p><p><a href="${resetUrl}">Reset your password</a> (single-use, expires in 30 minutes).</p>`,
            });
            if (!mailRes?.ok) {
                return NextResponse.json(
                    {
                        message: 'Could not deliver password reset email. Check RESEND_API_KEY and MAIL_FROM configuration.',
                        sentToVerifiedEmail: false,
                    },
                    { status: 502 }
                );
            }

            auditDetails = `ownerUserId=${owner.id};sentToVerifiedEmail=true`;
            resultPayload = {
                ok: true,
                sentToVerifiedEmail: true,
                expiresInMinutes: 30,
                message: "One-time password reset link sent to the owner's verified email.",
            };
        }

        await Promise.all([
            recordPlatformAudit(sql, {
                adminId: auth.admin.id,
                adminEmail: auth.admin.email,
                action: `platform_${input.action}`,
                targetCafeSlug: slug,
                ip,
                details: auditDetails,
            }),
            recordCafeAudit(sql, {
                cafeSlug: slug,
                actorUserId: auth.admin.id,
                actorName: auth.admin.email,
                actorRole: 'platform_admin',
                action: `platform_${input.action}`,
                targetType: 'cafe',
                targetId: slug,
                ip,
                details: auditDetails,
            }),
        ]);

        return NextResponse.json(resultPayload);
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/cafes/[slug]/action', message: 'Platform cafe action error' });
        return NextResponse.json({ message: 'Failed to execute platform action' }, { status: 500 });
    }
}
