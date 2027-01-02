import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { requirePlatformAdmin, writePlatformAuditLogTx } from '@/lib/platformAuth';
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

        const auth = await requirePlatformAdmin(request, { allowedRoles: ['super_admin'] });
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

        let cafeRows;
        try {
            cafeRows = await sql`
                SELECT
                    c.slug,
                    c.name,
                    s.id AS subscription_id,
                    COALESCE(s.plan_code, 'legacy') AS plan_code,
                    COALESCE(s.status, 'active') AS status,
                    s.trial_ends_at,
                    s.current_period_end,
                    s.grace_ends_at,
                    COALESCE(s.cancel_at_period_end, false) AS cancel_at_period_end,
                    COALESCE(s.razorpay_subscription_id, '') AS razorpay_subscription_id,
                    s.last_webhook_at,
                    COALESCE(s.suspended_by_admin, false) AS suspended_by_admin
                FROM cafes c
                LEFT JOIN subscriptions s ON s.cafe_slug = c.slug
                WHERE c.slug = ${slug}
                LIMIT 1
            `;
        } catch (err) {
            if (err?.code !== '42703') throw err;
            cafeRows = await sql`
                SELECT
                    c.slug,
                    c.name,
                    s.id AS subscription_id,
                    COALESCE(s.plan_code, 'legacy') AS plan_code,
                    COALESCE(s.status, 'active') AS status,
                    s.trial_ends_at,
                    s.current_period_end,
                    s.grace_ends_at,
                    COALESCE(s.cancel_at_period_end, false) AS cancel_at_period_end,
                    COALESCE(s.razorpay_subscription_id, '') AS razorpay_subscription_id,
                    s.last_webhook_at,
                    false AS suspended_by_admin
                FROM cafes c
                LEFT JOIN subscriptions s ON s.cafe_slug = c.slug
                WHERE c.slug = ${slug}
                LIMIT 1
            `;
        }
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

            const baseInput = input.baseQrLimit !== undefined ? input.baseQrLimit : null;
            const extraInput = input.extraQrQuota !== undefined ? input.extraQrQuota : null;
            const deltaInput = extraInput === null && input.deltaExtraQr !== undefined ? input.deltaExtraQr : null;
            const auditId = crypto.randomUUID();

            let resultRows;
            try {
                // Single atomic statement: locks cafe row FOR UPDATE, applies delta/set, and writes exact audit diff.
                resultRows = await sql`
                    WITH locked AS (
                        SELECT
                            slug,
                            COALESCE(base_qr_limit, 20)::int AS prev_base,
                            COALESCE(extra_qr_quota, 0)::int AS prev_extra
                        FROM cafes
                        WHERE slug = ${slug}
                        FOR UPDATE
                    ),
                    computed AS (
                        SELECT
                            locked.slug,
                            locked.prev_base,
                            locked.prev_extra,
                            COALESCE(${baseInput}::int, locked.prev_base) AS next_base,
                            CASE
                                WHEN ${extraInput}::int IS NOT NULL THEN ${extraInput}::int
                                WHEN ${deltaInput}::int IS NOT NULL THEN locked.prev_extra + ${deltaInput}::int
                                ELSE locked.prev_extra
                            END AS next_extra
                        FROM locked
                    ),
                    upd AS (
                        UPDATE cafes c
                        SET
                            base_qr_limit = computed.next_base,
                            extra_qr_quota = computed.next_extra
                        FROM computed
                        WHERE c.slug = computed.slug
                          AND computed.next_base >= 1
                          AND computed.next_extra >= 0
                        RETURNING
                            computed.prev_base,
                            computed.prev_extra,
                            c.base_qr_limit::int AS next_base,
                            c.extra_qr_quota::int AS next_extra
                    ),
                    audit AS (
                        INSERT INTO platform_audit_logs (
                            id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state
                        )
                        SELECT
                            ${auditId},
                            ${auth.admin.id},
                            ${auth.admin.email},
                            'platform_update_qr_quota',
                            ${slug},
                            ${ip},
                            ${cleanReason},
                            jsonb_build_object(
                                'baseQrLimit', upd.prev_base,
                                'extraQrQuota', upd.prev_extra,
                                'effectiveQrLimit', upd.prev_base + upd.prev_extra
                            ),
                            jsonb_build_object(
                                'baseQrLimit', upd.next_base,
                                'extraQrQuota', upd.next_extra,
                                'effectiveQrLimit', upd.next_base + upd.next_extra
                            )
                        FROM upd
                        RETURNING id
                    )
                    SELECT
                        upd.next_base,
                        upd.next_extra,
                        audit.id AS audit_id
                    FROM upd
                    CROSS JOIN audit
                `;
            } catch (err) {
                if (err?.code === '42703') {
                    return NextResponse.json(
                        { message: 'QR quota management requires database migration 015. Run npm run migrate first.' },
                        { status: 503 }
                    );
                }
                throw err;
            }

            if (!resultRows || resultRows.length === 0) {
                return NextResponse.json(
                    { message: 'extraQrQuota cannot be negative and baseQrLimit must be at least 1' },
                    { status: 400 }
                );
            }

            const row = resultRows[0];
            const afterState = {
                baseQrLimit: Number(row.next_base),
                extraQrQuota: Number(row.next_extra),
                effectiveQrLimit: Number(row.next_base) + Number(row.next_extra),
            };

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
                hadSubscriptionRow: Boolean(current.subscription_id),
                planCode: String(current.plan_code),
                status: String(current.status),
                trialEndsAt: current.trial_ends_at || null,
                graceEndsAt: current.grace_ends_at || null,
            };
            const afterState = {
                hadSubscriptionRow: true,
                planCode: nextPlan,
                status: nextStatus,
                trialEndsAt: nextTrialEndsAt,
                graceEndsAt: null,
            };

            await sql.transaction((tx) => [
                tx`SELECT id FROM cafes WHERE slug = ${slug} FOR UPDATE`,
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
                hadSubscriptionRow: Boolean(current.subscription_id),
                planCode: String(current.plan_code),
                status: String(current.status),
            };
            const afterState = {
                hadSubscriptionRow: true,
                planCode: String(input.planCode),
                status: current.subscription_id ? String(current.status) : 'active',
            };

            await sql.transaction((tx) => [
                tx`SELECT id FROM cafes WHERE slug = ${slug} FOR UPDATE`,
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

        if (input.action === 'suspend') {
            if (current.subscription_id && current.status === 'suspended') {
                return NextResponse.json({ message: 'Cafe is already suspended' }, { status: 409 });
            }

            const beforeState = {
                hadSubscriptionRow: Boolean(current.subscription_id),
                planCode: current.subscription_id ? String(current.plan_code) : 'legacy',
                status: current.subscription_id ? String(current.status) : 'active',
                trialEndsAt: current.trial_ends_at || null,
                currentPeriodEnd: current.current_period_end || null,
                graceEndsAt: current.grace_ends_at || null,
                cancelAtPeriodEnd: Boolean(current.cancel_at_period_end),
                suspendedByAdmin: Boolean(current.suspended_by_admin),
            };
            const afterState = {
                ...beforeState,
                hadSubscriptionRow: true,
                status: 'suspended',
                suspendedByAdmin: true,
            };

            const subId = crypto.randomUUID();
            const auditId = crypto.randomUUID();

            const runSuspend = (withSuspendedByAdminCol) =>
                sql`
                    WITH locked AS (
                        SELECT id FROM cafes WHERE slug = ${slug} FOR UPDATE
                    ),
                    upd AS (
                        INSERT INTO subscriptions (
                            id, cafe_slug, plan_code, status,
                            trial_ends_at, current_period_end, grace_ends_at, cancel_at_period_end,
                            ${withSuspendedByAdminCol ? sql`suspended_by_admin,` : sql``}
                            updated_at
                        )
                        SELECT
                            ${subId}, ${slug}, ${beforeState.planCode}, 'suspended',
                            ${beforeState.trialEndsAt}, ${beforeState.currentPeriodEnd},
                            ${beforeState.graceEndsAt}, ${beforeState.cancelAtPeriodEnd},
                            ${withSuspendedByAdminCol ? sql`true,` : sql``}
                            NOW()
                        FROM locked
                        WHERE NOT EXISTS (
                            SELECT 1 FROM subscriptions WHERE cafe_slug = ${slug} AND status = 'suspended'
                        )
                        ON CONFLICT (cafe_slug) DO UPDATE SET
                            status = 'suspended',
                            ${withSuspendedByAdminCol ? sql`suspended_by_admin = true,` : sql``}
                            updated_at = NOW()
                        WHERE subscriptions.status <> 'suspended'
                        RETURNING id
                    )
                    INSERT INTO platform_audit_logs (
                        id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state
                    )
                    SELECT
                        ${auditId},
                        ${auth.admin.id},
                        ${auth.admin.email},
                        'platform_suspend_cafe',
                        ${slug},
                        ${ip},
                        ${cleanReason},
                        ${JSON.stringify(beforeState)}::jsonb,
                        ${JSON.stringify(afterState)}::jsonb
                    FROM upd
                    RETURNING id
                `;

            let suspendedRows;
            try {
                suspendedRows = await sql`
                    WITH locked AS (
                        SELECT id FROM cafes WHERE slug = ${slug} FOR UPDATE
                    ),
                    upd AS (
                        INSERT INTO subscriptions (
                            id, cafe_slug, plan_code, status,
                            trial_ends_at, current_period_end, grace_ends_at, cancel_at_period_end,
                            suspended_by_admin, updated_at
                        )
                        SELECT
                            ${subId}, ${slug}, ${beforeState.planCode}, 'suspended',
                            ${beforeState.trialEndsAt}, ${beforeState.currentPeriodEnd},
                            ${beforeState.graceEndsAt}, ${beforeState.cancelAtPeriodEnd},
                            true, NOW()
                        FROM locked
                        WHERE NOT EXISTS (
                            SELECT 1 FROM subscriptions WHERE cafe_slug = ${slug} AND status = 'suspended'
                        )
                        ON CONFLICT (cafe_slug) DO UPDATE SET
                            status = 'suspended',
                            suspended_by_admin = true,
                            updated_at = NOW()
                        WHERE subscriptions.status <> 'suspended'
                        RETURNING id
                    )
                    INSERT INTO platform_audit_logs (
                        id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state
                    )
                    SELECT
                        ${auditId},
                        ${auth.admin.id},
                        ${auth.admin.email},
                        'platform_suspend_cafe',
                        ${slug},
                        ${ip},
                        ${cleanReason},
                        ${JSON.stringify(beforeState)}::jsonb,
                        ${JSON.stringify(afterState)}::jsonb
                    FROM upd
                    RETURNING id
                `;
            } catch (err) {
                if (err?.code !== '42703') throw err;
                suspendedRows = await sql`
                    WITH locked AS (
                        SELECT id FROM cafes WHERE slug = ${slug} FOR UPDATE
                    ),
                    upd AS (
                        INSERT INTO subscriptions (
                            id, cafe_slug, plan_code, status,
                            trial_ends_at, current_period_end, grace_ends_at, cancel_at_period_end, updated_at
                        )
                        SELECT
                            ${subId}, ${slug}, ${beforeState.planCode}, 'suspended',
                            ${beforeState.trialEndsAt}, ${beforeState.currentPeriodEnd},
                            ${beforeState.graceEndsAt}, ${beforeState.cancelAtPeriodEnd}, NOW()
                        FROM locked
                        WHERE NOT EXISTS (
                            SELECT 1 FROM subscriptions WHERE cafe_slug = ${slug} AND status = 'suspended'
                        )
                        ON CONFLICT (cafe_slug) DO UPDATE SET
                            status = 'suspended',
                            updated_at = NOW()
                        WHERE subscriptions.status <> 'suspended'
                        RETURNING id
                    )
                    INSERT INTO platform_audit_logs (
                        id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state
                    )
                    SELECT
                        ${auditId},
                        ${auth.admin.id},
                        ${auth.admin.email},
                        'platform_suspend_cafe',
                        ${slug},
                        ${ip},
                        ${cleanReason},
                        ${JSON.stringify(beforeState)}::jsonb,
                        ${JSON.stringify(afterState)}::jsonb
                    FROM upd
                    RETURNING id
                `;
            }
            void runSuspend;

            if (!suspendedRows.length) {
                return NextResponse.json({ message: 'Cafe is already suspended' }, { status: 409 });
            }

            return NextResponse.json({
                ok: true,
                message: 'Cafe suspended (read-only mode; existing data preserved).',
                subscription: afterState,
            });
        }

        // reactivate: restore the EXACT pre-suspension plan, status, dates, or absence of subscription row.
        if (!current.subscription_id || current.status !== 'suspended') {
            return NextResponse.json({ message: 'Cafe is not currently suspended' }, { status: 409 });
        }

        const suspendLogRows = await sql`
            SELECT id, before_state, created_at
            FROM platform_audit_logs
            WHERE target_cafe_slug = ${slug}
              AND action = 'platform_suspend_cafe'
            ORDER BY created_at DESC
            LIMIT 1
        `;
        const suspendLog = suspendLogRows[0] || null;
        const savedBefore = suspendLog?.before_state && typeof suspendLog.before_state === 'object'
            ? suspendLog.before_state
            : null;

        const savedPeriodMs = savedBefore?.currentPeriodEnd ? new Date(savedBefore.currentPeriodEnd).getTime() : 0;
        const livePeriodMs = current.current_period_end ? new Date(current.current_period_end).getTime() : 0;
        const hasNewerPaidPeriod =
            Boolean(current.current_period_end) &&
            Number.isFinite(livePeriodMs) &&
            livePeriodMs > (Number.isFinite(savedPeriodMs) ? savedPeriodMs : 0);

        const suspendCreatedMs = suspendLog?.created_at ? new Date(suspendLog.created_at).getTime() : 0;
        const lastWebhookMs = current.last_webhook_at ? new Date(current.last_webhook_at).getTime() : 0;
        const hasNewerWebhook =
            Boolean(suspendCreatedMs && current.last_webhook_at) &&
            Number.isFinite(lastWebhookMs) &&
            lastWebhookMs > suspendCreatedMs;
        const paymentOccurredWhileSuspended = hasNewerPaidPeriod || hasNewerWebhook;

        const currentSuspendedState = {
            hadSubscriptionRow: true,
            planCode: String(current.plan_code),
            status: 'suspended',
            trialEndsAt: current.trial_ends_at || null,
            currentPeriodEnd: current.current_period_end || null,
            graceEndsAt: current.grace_ends_at || null,
            cancelAtPeriodEnd: Boolean(current.cancel_at_period_end),
            suspendedByAdmin: Boolean(current.suspended_by_admin),
        };

        const shouldDeleteRow = !paymentOccurredWhileSuspended && (
            savedBefore
                ? savedBefore.hadSubscriptionRow === false
                : current.plan_code === 'legacy'
        );

        const restoredState = shouldDeleteRow
            ? {
                  hadSubscriptionRow: false,
                  planCode: 'legacy',
                  status: 'active',
                  trialEndsAt: null,
                  currentPeriodEnd: null,
                  graceEndsAt: null,
                  cancelAtPeriodEnd: false,
                  suspendedByAdmin: false,
              }
            : {
                  hadSubscriptionRow: true,
                  planCode: paymentOccurredWhileSuspended && current.plan_code !== 'legacy'
                      ? String(current.plan_code)
                      : String(savedBefore?.planCode || current.plan_code || 'starter'),
                  status: hasNewerPaidPeriod
                      ? 'active'
                      : (savedBefore?.status && savedBefore.status !== 'suspended'
                            ? String(savedBefore.status)
                            : 'active'),
                  trialEndsAt: savedBefore?.trialEndsAt ?? current.trial_ends_at ?? null,
                  currentPeriodEnd: hasNewerPaidPeriod
                      ? current.current_period_end
                      : (savedBefore?.currentPeriodEnd ?? current.current_period_end ?? null),
                  graceEndsAt: hasNewerPaidPeriod ? null : (savedBefore?.graceEndsAt ?? current.grace_ends_at ?? null),
                  cancelAtPeriodEnd: Boolean(savedBefore?.cancelAtPeriodEnd ?? current.cancel_at_period_end),
                  suspendedByAdmin: false,
              };

        const auditId = crypto.randomUUID();
        let reactivatedRows;
        if (shouldDeleteRow) {
            reactivatedRows = await sql`
                WITH locked AS (
                    SELECT id FROM cafes WHERE slug = ${slug} FOR UPDATE
                ),
                restored AS (
                    DELETE FROM subscriptions
                    WHERE cafe_slug = ${slug}
                      AND status = 'suspended'
                      AND EXISTS (SELECT 1 FROM locked)
                    RETURNING id
                )
                INSERT INTO platform_audit_logs (
                    id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state, reverts_log_id
                )
                SELECT
                    ${auditId},
                    ${auth.admin.id},
                    ${auth.admin.email},
                    'platform_reactivate_cafe',
                    ${slug},
                    ${ip},
                    ${cleanReason},
                    ${JSON.stringify(currentSuspendedState)}::jsonb,
                    ${JSON.stringify(restoredState)}::jsonb,
                    ${suspendLog?.id || null}
                FROM restored
                RETURNING id
            `;
        } else {
            try {
                reactivatedRows = await sql`
                    WITH locked AS (
                        SELECT id FROM cafes WHERE slug = ${slug} FOR UPDATE
                    ),
                    restored AS (
                        UPDATE subscriptions
                        SET
                            plan_code = ${restoredState.planCode},
                            status = ${restoredState.status},
                            trial_ends_at = ${restoredState.trialEndsAt},
                            current_period_end = ${restoredState.currentPeriodEnd},
                            grace_ends_at = ${restoredState.graceEndsAt},
                            cancel_at_period_end = ${restoredState.cancelAtPeriodEnd},
                            suspended_by_admin = false,
                            updated_at = NOW()
                        WHERE cafe_slug = ${slug}
                          AND status = 'suspended'
                          AND EXISTS (SELECT 1 FROM locked)
                        RETURNING id
                    )
                    INSERT INTO platform_audit_logs (
                        id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state, reverts_log_id
                    )
                    SELECT
                        ${auditId},
                        ${auth.admin.id},
                        ${auth.admin.email},
                        'platform_reactivate_cafe',
                        ${slug},
                        ${ip},
                        ${cleanReason},
                        ${JSON.stringify(currentSuspendedState)}::jsonb,
                        ${JSON.stringify(restoredState)}::jsonb,
                        ${suspendLog?.id || null}
                    FROM restored
                    RETURNING id
                `;
            } catch (err) {
                if (err?.code !== '42703') throw err;
                reactivatedRows = await sql`
                    WITH locked AS (
                        SELECT id FROM cafes WHERE slug = ${slug} FOR UPDATE
                    ),
                    restored AS (
                        UPDATE subscriptions
                        SET
                            plan_code = ${restoredState.planCode},
                            status = ${restoredState.status},
                            trial_ends_at = ${restoredState.trialEndsAt},
                            current_period_end = ${restoredState.currentPeriodEnd},
                            grace_ends_at = ${restoredState.graceEndsAt},
                            cancel_at_period_end = ${restoredState.cancelAtPeriodEnd},
                            updated_at = NOW()
                        WHERE cafe_slug = ${slug}
                          AND status = 'suspended'
                          AND EXISTS (SELECT 1 FROM locked)
                        RETURNING id
                    )
                    INSERT INTO platform_audit_logs (
                        id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state, reverts_log_id
                    )
                    SELECT
                        ${auditId},
                        ${auth.admin.id},
                        ${auth.admin.email},
                        'platform_reactivate_cafe',
                        ${slug},
                        ${ip},
                        ${cleanReason},
                        ${JSON.stringify(currentSuspendedState)}::jsonb,
                        ${JSON.stringify(restoredState)}::jsonb,
                        ${suspendLog?.id || null}
                    FROM restored
                    RETURNING id
                `;
            }
        }

        if (!reactivatedRows.length) {
            return NextResponse.json({ message: 'Cafe is not currently suspended' }, { status: 409 });
        }

        return NextResponse.json({
            ok: true,
            message: `Cafe reactivated (restored ${restoredState.planCode} / ${restoredState.status}).`,
            subscription: restoredState,
        });
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/cafes/[slug]/subscription', message: 'Platform subscription/quota error' });
        return NextResponse.json({ message: 'Failed to update cafe subscription or QR quota' }, { status: 500 });
    }
}
