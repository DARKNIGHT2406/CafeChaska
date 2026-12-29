import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { requirePlatformAdmin } from '@/lib/platformAuth';
import { isPlainObject, isReversibleAuditEntry } from '@/lib/superadminRevert';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function GET(request) {
    try {
        const auth = await requirePlatformAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();

        const [cafeCountsRows, todayActivityRows, pastDueRows, expiringTrialRows, recentLogRows] = await Promise.all([
            sql`
                SELECT
                    COUNT(*)::int AS total,
                    COUNT(*) FILTER (
                        WHERE s.id IS NOT NULL
                          AND COALESCE(s.plan_code, 'legacy') <> 'legacy'
                          AND s.status = 'active'
                    )::int AS active,
                    COUNT(*) FILTER (WHERE s.status = 'trialing')::int AS trialing,
                    COUNT(*) FILTER (WHERE s.status = 'past_due')::int AS past_due,
                    COUNT(*) FILTER (WHERE s.status = 'suspended')::int AS suspended,
                    COUNT(*) FILTER (
                        WHERE (s.id IS NULL OR s.plan_code = 'legacy')
                          AND COALESCE(s.status, 'active') <> 'suspended'
                    )::int AS legacy,
                    COUNT(*) FILTER (WHERE s.status = 'canceled')::int AS canceled
                FROM cafes c
                LEFT JOIN subscriptions s ON s.cafe_slug = c.slug
            `,
            sql`
                SELECT
                    COUNT(*) FILTER (
                        WHERE (created_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                    )::int AS today_orders_count,
                    COALESCE(
                        SUM(ROUND(total_amount * 100)) FILTER (
                            WHERE payment_status = 'paid'
                              AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                        ),
                        0
                    )::bigint AS today_paid_revenue_paise
                FROM orders
            `,
            sql`
                SELECT
                    c.slug,
                    c.name,
                    s.plan_code,
                    s.grace_ends_at,
                    s.current_period_end,
                    COALESCE(c.owner_email, '') AS owner_email
                FROM subscriptions s
                JOIN cafes c ON c.slug = s.cafe_slug
                WHERE s.status = 'past_due'
                ORDER BY COALESCE(s.grace_ends_at, s.updated_at, c.created_at) ASC
                LIMIT 50
            `,
            sql`
                SELECT
                    c.slug,
                    c.name,
                    s.plan_code,
                    s.trial_ends_at,
                    COALESCE(c.owner_email, '') AS owner_email
                FROM subscriptions s
                JOIN cafes c ON c.slug = s.cafe_slug
                WHERE s.status = 'trialing'
                  AND s.trial_ends_at IS NOT NULL
                  AND s.trial_ends_at <= NOW() + INTERVAL '3 days'
                ORDER BY s.trial_ends_at ASC
                LIMIT 50
            `,
            sql`
                SELECT
                    l.id,
                    l.admin_id,
                    l.admin_email,
                    l.action,
                    l.target_cafe_slug,
                    l.details,
                    l.before_state,
                    l.after_state,
                    l.reverts_log_id,
                    l.created_at,
                    (
                        SELECT r.id
                        FROM platform_audit_logs r
                        WHERE r.reverts_log_id = l.id
                        ORDER BY r.created_at DESC
                        LIMIT 1
                    ) AS reverted_by_log_id
                FROM platform_audit_logs l
                ORDER BY l.created_at DESC, l.id DESC
                LIMIT 10
            `.catch((err) => {
                if (err?.code === '42703') return [];
                throw err;
            }),
        ]);

        const counts = cafeCountsRows[0] || {};
        const today = todayActivityRows[0] || {};
        const activeCount = Number(counts.active || 0);
        const legacyCount = Number(counts.legacy || 0);

        const cafeCounts = {
            total: Number(counts.total || 0),
            active: activeCount,
            trialing: Number(counts.trialing || 0),
            past_due: Number(counts.past_due || 0),
            suspended: Number(counts.suspended || 0),
            legacy: legacyCount,
            canceled: Number(counts.canceled || 0),
            operationalTotal: activeCount + legacyCount,
        };

        const todayOrdersCount = Number(today.today_orders_count || 0);
        const todayPaidRevenuePaise = Number(today.today_paid_revenue_paise || 0);

        return NextResponse.json({
            cafeCounts,
            todayOrdersCount,
            todayPaidRevenuePaise,
            today_orders_count: todayOrdersCount,
            today_paid_revenue_paise: todayPaidRevenuePaise,
            alerts: {
                pastDueCafes: pastDueRows.map((r) => ({
                    slug: String(r.slug),
                    name: String(r.name || r.slug),
                    planCode: String(r.plan_code || 'starter'),
                    graceEndsAt: r.grace_ends_at || null,
                    currentPeriodEnd: r.current_period_end || null,
                    ownerEmail: String(r.owner_email || ''),
                })),
                expiringTrialCafes: expiringTrialRows.map((r) => ({
                    slug: String(r.slug),
                    name: String(r.name || r.slug),
                    planCode: String(r.plan_code || 'starter'),
                    trialEndsAt: r.trial_ends_at,
                    ownerEmail: String(r.owner_email || ''),
                    isExpired: r.trial_ends_at ? new Date(r.trial_ends_at).getTime() <= Date.now() : false,
                })),
            },
            recentActivity: recentLogRows.map((r) => {
                const beforeState = isPlainObject(r.before_state) ? r.before_state : null;
                const afterState = isPlainObject(r.after_state) ? r.after_state : null;
                const revertedByLogId = r.reverted_by_log_id ? String(r.reverted_by_log_id) : null;
                const isReverted = Boolean(revertedByLogId);
                const targetCafeSlug = r.target_cafe_slug ? String(r.target_cafe_slug) : null;
                const actionName = String(r.action || '');
                const isReversible = isReversibleAuditEntry({
                    action: actionName,
                    beforeState,
                    afterState,
                    targetCafeSlug,
                    revertedByLogId,
                    isReverted,
                });
                return {
                    id: String(r.id),
                    adminId: String(r.admin_id || ''),
                    adminEmail: String(r.admin_email || ''),
                    action: actionName,
                    targetCafeSlug,
                    details: String(r.details || ''),
                    beforeState,
                    afterState,
                    revertsLogId: r.reverts_log_id ? String(r.reverts_log_id) : null,
                    createdAt: r.created_at,
                    isReverted,
                    revertedByLogId,
                    isReversible,
                    is_reverted: isReverted,
                    reverted_by_log_id: revertedByLogId,
                    is_reversible: isReversible,
                };
            }),
        });
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/dashboard', message: 'Platform dashboard KPIs error' });
        return NextResponse.json({ message: 'Failed to load platform dashboard metrics' }, { status: 500 });
    }
}
