import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { requirePlatformAdmin, writePlatformAuditLogTx } from '@/lib/platformAuth';
import { getCafeQrQuota } from '@/lib/qrQuota';
import { getClientIp } from '@/lib/rateLimit';
import { verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const SubscriptionPatchSchema = z.discriminatedUnion('action', [
    z.object({
        action: z.literal('update_qr_quota'),
        extraQrQuota: z.number().int().min(0).max(10000).optional(),
        deltaExtraQr: z.number().int().min(-10000).max(10000).optional(),
        baseQrLimit: z.number().int().min(1).max(1000).optional(),
        reason: z.string().trim().min(3, 'Audit reason is required (min 3 characters)').max(200),
    }),
    z.object({
        action: z.literal('extend_trial'),
        days: z.number().int().min(1).max(90),
        reason: z.string().trim().min(3, 'Audit reason is required (min 3 characters)').max(200),
    }),
    z.object({
        action: z.literal('change_plan'),
        planCode: z.string().trim().min(1).max(40),
        reason: z.string().trim().min(3, 'Audit reason is required (min 3 characters)').max(200),
    }),
    z.object({
        action: z.literal('suspend'),
        reason: z.string().trim().min(3, 'Suspension reason is required (min 3 characters)').max(200),
    }),
    z.object({
        action: z.literal('reactivate'),
        reason: z.string().trim().min(3, 'Reactivation reason is required (min 3 characters)').max(200),
    }),
]);

export async function PATCH(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requirePlatformAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const { slug } = await context.params;
        const body = await request.json().catch(() => ({}));
        const parsed = SubscriptionPatchSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { message: parsed.error.issues[0]?.message || 'Invalid subscription/quota payload' },
                { status: 400 }
            );
        }

        const input = parsed.data;
        const cleanReason = input.reason.replace(/[<>]/g, '').trim();
        const ip = getClientIp(request);

        await ensureSchema();
        const sql = getSql();

        const cafeRows = await sql`
            SELECT
                c.slug,
                c.name,
                s.id AS subscription_id,
                COALESCE(s.plan_code, 'legacy') AS plan_code,
                COALESCE(s.status, 'active') AS status,
                s.trial_ends_at,
                s.grace_ends_at
            FROM cafes c
            LEFT JOIN subscriptions s ON s.cafe_slug = c.slug
            WHERE c.slug = ${slug}
            LIMIT 1
        `;
        if (cafeRows.length === 0) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }
        const current = cafeRows[0];

        if (input.action === 'update_qr_quota') {
            if (input.extraQrQuota === undefined && input.deltaExtraQr === undefined && input.baseQrLimit === undefined) {
                return NextResponse.json(
                    { message: 'Provide extraQrQuota, deltaExtraQr, or baseQrLimit' },
                    { status: 400 }
                );
            }

            const beforeQuota = await getCafeQrQuota(sql, slug);
            if (!beforeQuota.quotaSchemaReady) {
                return NextResponse.json(
                    { message: 'QR quota management requires database migration 015. Run npm run migrate first.' },
                    { status: 503 }
                );
            }

            const nextBase = input.baseQrLimit !== undefined ? input.baseQrLimit : beforeQuota.baseQrLimit;
            const nextExtra = input.extraQrQuota !== undefined
                ? input.extraQrQuota
                : input.deltaExtraQr !== undefined
                    ? beforeQuota.extraQrQuota + input.deltaExtraQr
                    : beforeQuota.extraQrQuota;

            if (nextExtra < 0) {
                return NextResponse.json({ message: 'extraQrQuota cannot be negative' }, { status: 400 });
            }

            const beforeState = {
                baseQrLimit: beforeQuota.baseQrLimit,
                extraQrQuota: beforeQuota.extraQrQuota,
                effectiveQrLimit: beforeQuota.effectiveQrLimit,
            };
            const afterState = {
                baseQrLimit: nextBase,
                extraQrQuota: nextExtra,
                effectiveQrLimit: nextBase + nextExtra,
            };

            await sql.transaction((tx) => [
                tx`
                    UPDATE cafes
                    SET
                        base_qr_limit = ${nextBase},
                        extra_qr_quota = ${nextExtra}
                    WHERE slug = ${slug}
                `,
                writePlatformAuditLogTx(tx, {
                    adminId: auth.admin.id,
                    adminEmail: auth.admin.email,
                    action: 'platform_update_qr_quota',
                    targetCafeSlug: slug,
                    ip,
                    details: cleanReason,
                    beforeState,
                    afterState,
                }),
            ]);

            return NextResponse.json({
                ok: true,
                message: `QR quota updated (${afterState.baseQrLimit} base + ${afterState.extraQrQuota} extra = ${afterState.effectiveQrLimit} tables).`,
                qrQuota: afterState,
            });
        }

        if (input.action === 'extend_trial') {
            const currentTrialEndMs = current.trial_ends_at ? new Date(current.trial_ends_at).getTime() : 0;
            const baseMs = currentTrialEndMs > Date.now() ? currentTrialEndMs : Date.now();
            const nextTrialEndsAt = new Date(baseMs + input.days * 24 * 60 * 60 * 1000).toISOString();
            const nextStatus =
                current.plan_code === 'legacy'
                    ? String(current.status)
                    : ['trialing', 'past_due', 'suspended', 'canceled'].includes(String(current.status))
                        ? 'trialing'
                        : String(current.status);
            const nextPlan = current.subscription_id ? String(current.plan_code) : 'starter';

            const beforeState = {
                planCode: String(current.plan_code),
                status: String(current.status),
                trialEndsAt: current.trial_ends_at || null,
                graceEndsAt: current.grace_ends_at || null,
            };
            const afterState = {
                planCode: nextPlan,
                status: nextStatus,
                trialEndsAt: nextTrialEndsAt,
                graceEndsAt: null,
            };

            await sql.transaction((tx) => [
                tx`
                    INSERT INTO subscriptions (id, cafe_slug, plan_code, status, trial_ends_at, grace_ends_at, updated_at)
                    VALUES (${crypto.randomUUID()}, ${slug}, ${nextPlan}, ${nextStatus}, ${nextTrialEndsAt}, NULL, NOW())
                    ON CONFLICT (cafe_slug) DO UPDATE SET
                        status = ${nextStatus},
                        trial_ends_at = ${nextTrialEndsAt},
                        grace_ends_at = NULL,
                        updated_at = NOW()
                `,
                writePlatformAuditLogTx(tx, {
                    adminId: auth.admin.id,
                    adminEmail: auth.admin.email,
                    action: 'platform_extend_trial',
                    targetCafeSlug: slug,
                    ip,
                    details: cleanReason,
                    beforeState,
                    afterState,
                }),
            ]);

            return NextResponse.json({
                ok: true,
                message: `Trial extended by ${input.days} days.`,
                subscription: afterState,
            });
        }

        if (input.action === 'change_plan') {
            const planRows = await sql`
                SELECT code, name FROM plans WHERE code = ${input.planCode} AND is_active = true LIMIT 1
            `;
            if (planRows.length === 0) {
                return NextResponse.json({ message: 'Target plan not found or inactive' }, { status: 404 });
            }

            const beforeState = {
                planCode: String(current.plan_code),
                status: String(current.status),
            };
            const afterState = {
                planCode: String(input.planCode),
                status: current.subscription_id ? String(current.status) : 'active',
            };

            await sql.transaction((tx) => [
                tx`
                    INSERT INTO subscriptions (id, cafe_slug, plan_code, status, updated_at)
                    VALUES (${crypto.randomUUID()}, ${slug}, ${input.planCode}, 'active', NOW())
                    ON CONFLICT (cafe_slug) DO UPDATE SET
                        plan_code = ${input.planCode},
                        updated_at = NOW()
                `,
                writePlatformAuditLogTx(tx, {
                    adminId: auth.admin.id,
                    adminEmail: auth.admin.email,
                    action: 'platform_change_plan',
                    targetCafeSlug: slug,
                    ip,
                    details: cleanReason,
                    beforeState,
                    afterState,
                }),
            ]);

            return NextResponse.json({
                ok: true,
                message: `Plan changed to ${planRows[0].name}.`,
                subscription: afterState,
            });
        }

        // suspend | reactivate
        const nextStatus = input.action === 'suspend' ? 'suspended' : 'active';
        const targetPlan = current.subscription_id ? String(current.plan_code) : 'starter';
        const beforeState = {
            planCode: String(current.plan_code),
            status: String(current.status),
            graceEndsAt: current.grace_ends_at || null,
        };
        const afterState = {
            planCode: targetPlan,
            status: nextStatus,
            graceEndsAt: input.action === 'suspend' ? current.grace_ends_at || null : null,
        };

        await sql.transaction((tx) => [
            tx`
                INSERT INTO subscriptions (id, cafe_slug, plan_code, status, grace_ends_at, updated_at)
                VALUES (${crypto.randomUUID()}, ${slug}, ${targetPlan}, ${nextStatus}, ${afterState.graceEndsAt}, NOW())
                ON CONFLICT (cafe_slug) DO UPDATE SET
                    status = ${nextStatus},
                    grace_ends_at = CASE WHEN ${nextStatus} = 'active' THEN NULL ELSE subscriptions.grace_ends_at END,
                    updated_at = NOW()
            `,
            writePlatformAuditLogTx(tx, {
                adminId: auth.admin.id,
                adminEmail: auth.admin.email,
                action: input.action === 'suspend' ? 'platform_suspend_cafe' : 'platform_reactivate_cafe',
                targetCafeSlug: slug,
                ip,
                details: cleanReason,
                beforeState,
                afterState,
            }),
        ]);

        return NextResponse.json({
            ok: true,
            message:
                input.action === 'suspend'
                    ? 'Cafe suspended (read-only mode; existing data preserved).'
                    : 'Cafe reactivated.',
            subscription: afterState,
        });
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/cafes/[slug]/subscription', message: 'Platform subscription/quota error' });
        return NextResponse.json({ message: 'Failed to update cafe subscription or QR quota' }, { status: 500 });
    }
}
