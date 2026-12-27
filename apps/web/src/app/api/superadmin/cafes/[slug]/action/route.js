import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { generateRandomTempPassword } from '@/lib/cafeProvisioning';
import { hashSecretToken, sendAndLogEmail } from '@/lib/emailProvider';
import { recordPlatformAudit, requirePlatformAdmin } from '@/lib/platformAuth';
import {
    checkPersistentRateLimit,
    clearPersistentRateLimit,
    getClientIp,
    incrementPersistentRateLimit,
} from '@/lib/rateLimit';
import { verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const BCRYPT_COST = 12;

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
    z.object({
        action: z.literal('issue_temp_password'),
        adminPassword: z.string().min(1, 'Platform administrator password is required').max(128),
        ttlHours: z.number().int().min(1).max(72).default(24),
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
        } else if (input.action === 'issue_temp_password') {
            const reauthAdminLimit = {
                keyPrefix: 'superadmin-reauth-admin',
                identifier: String(auth.admin.id),
                includeIp: false,
                maxRequests: 5,
                windowMs: 15 * 60_000,
            };
            const reauthIpLimit = {
                keyPrefix: 'superadmin-reauth-ip',
                identifier: '',
                includeIp: true,
                maxRequests: 15,
                windowMs: 15 * 60_000,
            };
            const reauthLimited =
                (await checkPersistentRateLimit(sql, request, reauthAdminLimit)) ||
                (await checkPersistentRateLimit(sql, request, reauthIpLimit));
            if (reauthLimited) return reauthLimited;

            const adminRows = await sql`
                SELECT id, password_hash, is_active
                FROM platform_admins
                WHERE id = ${auth.admin.id}
                LIMIT 1
            `;
            const adminRow = adminRows[0];
            const reauthOk = Boolean(
                adminRow &&
                adminRow.is_active !== false &&
                (await bcrypt.compare(input.adminPassword, adminRow.password_hash))
            );
            if (!reauthOk) {
                await Promise.all([
                    incrementPersistentRateLimit(sql, request, reauthAdminLimit),
                    incrementPersistentRateLimit(sql, request, reauthIpLimit),
                    recordPlatformAudit(sql, {
                        adminId: auth.admin.id,
                        adminEmail: auth.admin.email,
                        action: 'platform_issue_temp_password_reauth_failed',
                        targetCafeSlug: slug,
                        ip,
                        details: 'invalid_platform_password',
                    }),
                ]);
                return NextResponse.json(
                    { message: 'Re-authentication failed: invalid platform administrator password' },
                    { status: 401 }
                );
            }

            await clearPersistentRateLimit(sql, request, reauthAdminLimit);

            // Ensure owner row exists in cafe_users for legacy cafes before setting temporary password
            await sql`
                INSERT INTO cafe_users (
                    id, cafe_id, name, username, email, password_hash, role,
                    is_active, must_change_password, token_version, created_at
                )
                SELECT
                    ${`owner-${slug}`},
                    c.slug,
                    COALESCE(NULLIF(TRIM(c.name), ''), c.slug),
                    'owner',
                    c.owner_email,
                    c.password,
                    'owner',
                    true,
                    false,
                    COALESCE(c.token_version, 1),
                    COALESCE(c.created_at, NOW())
                FROM cafes c
                WHERE c.slug = ${slug}
                ON CONFLICT (cafe_id, username) DO NOTHING
            `.catch(() => {});

            const ownerRows = await sql`
                SELECT id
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
            const temporaryPassword = generateRandomTempPassword(slug, cafeRows[0].name || slug);
            const hashedTemp = await bcrypt.hash(temporaryPassword, BCRYPT_COST);
            const expiresHours = input.ttlHours;
            const expiresAtIso = new Date(Date.now() + expiresHours * 3600_000).toISOString();

            let updatedUsers;
            try {
                updatedUsers = await sql.transaction((tx) => [
                    tx`
                        UPDATE cafe_users
                        SET
                            password_hash = ${hashedTemp},
                            must_change_password = true,
                            temp_password_expires_at = ${expiresAtIso}::timestamptz,
                            is_active = true,
                            token_version = COALESCE(token_version, 1) + 1
                        WHERE id = ${owner.id} AND cafe_id = ${slug}
                        RETURNING COALESCE(token_version, 1) AS token_version
                    `,
                    tx`
                        UPDATE cafes
                        SET
                            password = ${hashedTemp},
                            token_version = COALESCE(token_version, 1) + 1
                        WHERE slug = ${slug}
                    `,
                ]);
            } catch (colErr) {
                if (colErr?.code === '42703') {
                    return NextResponse.json(
                        { message: 'Temporary password expiry requires database migration 010. Run npm run migrate first.' },
                        { status: 503 }
                    );
                }
                throw colErr;
            }

            if (!updatedUsers?.[0]?.length) {
                return NextResponse.json({ message: 'Failed to update owner temporary password' }, { status: 500 });
            }

            auditDetails = `ownerUserId=${owner.id};expiresHours=${expiresHours};revokedSessions=true`;
            resultPayload = {
                ok: true,
                temporaryPassword,
                username: 'owner',
                expiresAt: expiresAtIso,
                expiresInHours: expiresHours,
                revokedOldSessions: true,
                message: `One-time expiring temporary password generated for "${slug}" (valid ${expiresHours}h). All prior owner sessions were logged out and password change will be required on login.`,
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

        return NextResponse.json(resultPayload, { headers: { 'Cache-Control': 'no-store' } });
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/cafes/[slug]/action', message: 'Platform cafe action error' });
        return NextResponse.json({ message: 'Failed to execute platform action' }, { status: 500 });
    }
}
