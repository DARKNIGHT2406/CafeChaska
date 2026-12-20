import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { requirePlatformAdmin } from '@/lib/platformAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function GET(request) {
    try {
        const auth = await requirePlatformAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const { searchParams } = new URL(request.url);
        const query = String(searchParams.get('q') || '').trim().toLowerCase();
        const statusFilter = String(searchParams.get('status') || '').trim().toLowerCase();

        await ensureSchema();
        const sql = getSql();

        const rows = await sql`
            SELECT
                c.slug,
                c.name,
                c.created_at,
                COALESCE(s.plan_code, 'legacy') AS plan_code,
                COALESCE(s.status, 'active') AS subscription_status,
                s.trial_ends_at,
                s.current_period_end,
                s.grace_ends_at,
                (
                    SELECT MAX(u.last_login_at)
                    FROM cafe_users u
                    WHERE u.cafe_id = c.slug
                ) AS last_login_at,
                (
                    SELECT COUNT(*)::int
                    FROM orders o
                    WHERE o.cafe_id = c.slug
                ) AS order_count
            FROM cafes c
            LEFT JOIN subscriptions s ON s.cafe_slug = c.slug
            ORDER BY c.created_at DESC
            LIMIT 250
        `;

        const cafes = rows
            .map((r) => ({
                slug: String(r.slug),
                name: String(r.name || r.slug),
                createdAt: r.created_at,
                planCode: String(r.plan_code || 'legacy'),
                subscriptionStatus: String(r.subscription_status || 'active'),
                trialEndsAt: r.trial_ends_at || null,
                currentPeriodEnd: r.current_period_end || null,
                graceEndsAt: r.grace_ends_at || null,
                lastLoginAt: r.last_login_at || null,
                orderCount: Number(r.order_count || 0),
            }))
            .filter((item) => {
                if (query && !item.slug.toLowerCase().includes(query) && !item.name.toLowerCase().includes(query)) {
                    return false;
                }
                if (statusFilter && statusFilter !== 'all' && item.subscriptionStatus !== statusFilter) {
                    return false;
                }
                return true;
            });

        return NextResponse.json({ cafes });
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/cafes', message: 'Platform list cafes error' });
        return NextResponse.json({ message: 'Failed to load cafes' }, { status: 500 });
    }
}
