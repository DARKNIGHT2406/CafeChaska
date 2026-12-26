import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { requirePlatformAdmin } from '@/lib/platformAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function GET(request, context) {
    try {
        const auth = await requirePlatformAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const { slug } = await context.params;
        await ensureSchema();
        const sql = getSql();

        const cafeRows = await sql`
            SELECT
                c.slug,
                c.name,
                c.created_at,
                COALESCE(s.plan_code, 'legacy') AS plan_code,
                COALESCE(p.name, 'Legacy Plan') AS plan_name,
                COALESCE(s.status, 'active') AS subscription_status,
                s.trial_ends_at,
                s.current_period_end,
                s.grace_ends_at,
                s.cancel_at_period_end,
                (
                    SELECT MAX(u.last_login_at)
                    FROM cafe_users u
                    WHERE u.cafe_id = c.slug
                ) AS last_login_at,
                (
                    SELECT COUNT(*)::int
                    FROM orders o
                    WHERE o.cafe_id = c.slug
                ) AS order_count,
                (
                    SELECT COUNT(*)::int
                    FROM cafe_users u
                    WHERE u.cafe_id = c.slug AND u.is_active = true
                ) AS active_user_count
            FROM cafes c
            LEFT JOIN subscriptions s ON s.cafe_slug = c.slug
            LEFT JOIN plans p ON p.code = COALESCE(s.plan_code, 'legacy')
            WHERE c.slug = ${slug}
            LIMIT 1
        `;

        if (cafeRows.length === 0) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }

        const c = cafeRows[0];

        const [planRows, cafeAuditRows, platformAuditRows] = await Promise.all([
            sql`SELECT code, name, price_inr_monthly, is_active FROM plans WHERE is_active = true ORDER BY price_inr_monthly ASC`,
            sql`
                SELECT id, actor_name, actor_role, action, target_type, target_id, details, created_at
                FROM cafe_audit_logs
                WHERE cafe_slug = ${slug}
                ORDER BY created_at DESC
                LIMIT 50
            `.catch(() => []),
            sql`
                SELECT id, admin_email, action, details, created_at
                FROM platform_audit_logs
                WHERE target_cafe_slug = ${slug}
                ORDER BY created_at DESC
                LIMIT 50
            `,
        ]);

        return NextResponse.json({
            cafe: {
                slug: String(c.slug),
                name: String(c.name || c.slug),
                createdAt: c.created_at,
                planCode: String(c.plan_code || 'legacy'),
                planName: String(c.plan_name || c.plan_code || 'Legacy Plan'),
                subscriptionStatus: String(c.subscription_status || 'active'),
                trialEndsAt: c.trial_ends_at || null,
                currentPeriodEnd: c.current_period_end || null,
                graceEndsAt: c.grace_ends_at || null,
                cancelAtPeriodEnd: Boolean(c.cancel_at_period_end),
                lastLoginAt: c.last_login_at || null,
                orderCount: Number(c.order_count || 0),
                activeUserCount: Number(c.active_user_count || 0),
            },
            plans: planRows.map((p) => ({
                code: String(p.code),
                name: String(p.name),
                priceInrMonthly: Number(p.price_inr_monthly || 0),
            })),
            cafeAuditLogs: cafeAuditRows.map((a) => ({
                id: a.id,
                actorName: a.actor_name,
                actorRole: a.actor_role,
                action: a.action,
                targetType: a.target_type,
                targetId: a.target_id,
                details: a.details,
                createdAt: a.created_at,
            })),
            platformAuditLogs: platformAuditRows.map((a) => ({
                id: a.id,
                adminEmail: a.admin_email,
                action: a.action,
                details: a.details,
                createdAt: a.created_at,
            })),
        });
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/cafes/[slug]', message: 'Platform get cafe detail error' });
        return NextResponse.json({ message: 'Failed to load cafe details' }, { status: 500 });
    }
}
