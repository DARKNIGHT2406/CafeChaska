import { NextResponse } from 'next/server';
import { ensureSchema, getSql, mapOrder } from '@/lib/db';
import { deriveDailyOrderCode } from '@/lib/orderCode';
import { PERMISSIONS } from '@/lib/permissions';
import { requireAuth } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const IST_OFFSET_MS = 330 * 60 * 1000;

function toIstParts(date) {
    const shifted = new Date(date.getTime() + IST_OFFSET_MS);
    return {
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth(),
        day: shifted.getUTCDate(),
        hour: shifted.getUTCHours(),
    };
}

function istMidnightToUtcDate(year, monthIndex, day) {
    return new Date(Date.UTC(year, monthIndex, day) - IST_OFFSET_MS);
}

function getRangeBounds(range) {
    const nowParts = toIstParts(new Date());
    const startOfToday = istMidnightToUtcDate(nowParts.year, nowParts.month, nowParts.day);

    if (range === 'today') {
        const prevStart = new Date(startOfToday.getTime() - 24 * 3600 * 1000);
        return { startDate: startOfToday, prevStart, prevEnd: startOfToday, bucketType: 'hour', days: 1, todayParts: nowParts };
    }

    if (range === '7d') {
        const startDate = new Date(startOfToday.getTime() - 6 * 24 * 3600 * 1000);
        const prevStart = new Date(startDate.getTime() - 7 * 24 * 3600 * 1000);
        return { startDate, prevStart, prevEnd: startDate, bucketType: 'day', days: 7, todayParts: nowParts };
    }

    if (range === '30d') {
        const startDate = new Date(startOfToday.getTime() - 29 * 24 * 3600 * 1000);
        const prevStart = new Date(startDate.getTime() - 30 * 24 * 3600 * 1000);
        return { startDate, prevStart, prevEnd: startDate, bucketType: 'day', days: 30, todayParts: nowParts };
    }

    return { startDate: null, prevStart: null, prevEnd: null, bucketType: 'all', days: null, todayParts: nowParts };
}

function calcTrendPercent(current, previous) {
    if (!Number.isFinite(previous) || previous <= 0) return null;
    return Math.round(((current - previous) / previous) * 1000) / 10;
}

function formatDayKey(date) {
    const parts = toIstParts(date);
    const y = parts.year;
    const m = String(parts.month + 1).padStart(2, '0');
    const d = String(parts.day).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function formatDayLabel(date) {
    return date.toLocaleDateString('en-IN', {
        timeZone: 'Asia/Kolkata',
        month: 'short',
        day: 'numeric',
    });
}

function formatHourLabel(hour) {
    if (hour === 0) return '12a';
    if (hour < 12) return `${hour}a`;
    if (hour === 12) return '12p';
    return `${hour - 12}p`;
}

function buildTrendSeries(validOrders, bounds) {
    const { bucketType, days, startDate } = bounds;

    if (bucketType === 'hour') {
        const buckets = Array.from({ length: 24 }, (_, hour) => ({
            key: String(hour),
            label: formatHourLabel(hour),
            revenue: 0,
            orders: 0,
        }));
        for (const order of validOrders) {
            const { hour } = toIstParts(new Date(order.createdAt));
            if (buckets[hour]) {
                buckets[hour].revenue += Number(order.totalAmount) || 0;
                buckets[hour].orders += 1;
            }
        }
        return buckets;
    }

    if (bucketType === 'day' && days && startDate) {
        const bucketsMap = new Map();
        for (let i = 0; i < days; i++) {
            const d = new Date(startDate.getTime() + i * 24 * 3600 * 1000);
            const key = formatDayKey(d);
            bucketsMap.set(key, {
                key,
                label: formatDayLabel(d),
                revenue: 0,
                orders: 0,
            });
        }

        for (const order of validOrders) {
            const key = formatDayKey(new Date(order.createdAt));
            const bucket = bucketsMap.get(key);
            if (bucket) {
                bucket.revenue += Number(order.totalAmount) || 0;
                bucket.orders += 1;
            }
        }
        return Array.from(bucketsMap.values());
    }

    const dayMap = new Map();
    const sorted = [...validOrders].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    for (const order of sorted) {
        const d = new Date(order.createdAt);
        const key = formatDayKey(d);
        if (!dayMap.has(key)) {
            dayMap.set(key, {
                key,
                label: formatDayLabel(d),
                revenue: 0,
                orders: 0,
            });
        }
        const entry = dayMap.get(key);
        entry.revenue += Number(order.totalAmount) || 0;
        entry.orders += 1;
    }
    return Array.from(dayMap.values());
}

export async function GET(request, context) {
    try {
        const { cafeId } = await context.params;
        const auth = await requireAuth(request, { cafeId, permission: PERMISSIONS.DASHBOARD_VIEW });
        if (auth.errorResponse) return auth.errorResponse;

        const { searchParams } = new URL(request.url);
        const rawRange = String(searchParams.get('range') || 'today');
        const range = ['today', '7d', '30d', 'all'].includes(rawRange) ? rawRange : 'today';
        const bounds = getRangeBounds(range);

        await ensureSchema();
        const sql = getSql();

        const [
            kpiRows,
            prevKpiRows,
            paidOrderRows,
            recentOrderRows,
            tableRows,
            menuCountRows,
            activeOrderRows,
            cafeFlagRows,
        ] = await Promise.all([
            bounds.startDate
                ? sql`
                    SELECT
                        COUNT(*)::int AS total_orders,
                        COUNT(*) FILTER (WHERE status <> 'cancelled' AND payment_status = 'paid')::int AS valid_order_count,
                        COALESCE(SUM(total_amount) FILTER (WHERE status <> 'cancelled' AND payment_status = 'paid'), 0)::float8 AS total_revenue,
                        COUNT(*) FILTER (WHERE status IN ('pending', 'confirmed', 'preparing', 'ready'))::int AS active_orders_count,
                        COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_orders_count,
                        COUNT(*) FILTER (WHERE status = 'completed')::int AS completed_orders_count,
                        COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_orders_count
                    FROM orders
                    WHERE cafe_id = ${cafeId} AND created_at >= ${bounds.startDate.toISOString()}
                `
                : sql`
                    SELECT
                        COUNT(*)::int AS total_orders,
                        COUNT(*) FILTER (WHERE status <> 'cancelled' AND payment_status = 'paid')::int AS valid_order_count,
                        COALESCE(SUM(total_amount) FILTER (WHERE status <> 'cancelled' AND payment_status = 'paid'), 0)::float8 AS total_revenue,
                        COUNT(*) FILTER (WHERE status IN ('pending', 'confirmed', 'preparing', 'ready'))::int AS active_orders_count,
                        COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_orders_count,
                        COUNT(*) FILTER (WHERE status = 'completed')::int AS completed_orders_count,
                        COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_orders_count
                    FROM orders
                    WHERE cafe_id = ${cafeId}
                `,
            bounds.prevStart && bounds.prevEnd
                ? sql`
                    SELECT
                        COUNT(*)::int AS total_orders,
                        COALESCE(SUM(total_amount) FILTER (WHERE status <> 'cancelled' AND payment_status = 'paid'), 0)::float8 AS total_revenue
                    FROM orders
                    WHERE cafe_id = ${cafeId} AND created_at >= ${bounds.prevStart.toISOString()} AND created_at < ${bounds.prevEnd.toISOString()}
                `
                : Promise.resolve(null),
            bounds.startDate
                ? sql`
                    SELECT id, items, total_amount, created_at
                    FROM orders
                    WHERE cafe_id = ${cafeId}
                      AND status <> 'cancelled'
                      AND payment_status = 'paid'
                      AND created_at >= ${bounds.startDate.toISOString()}
                    ORDER BY created_at DESC
                `
                : sql`
                    SELECT id, items, total_amount, created_at
                    FROM orders
                    WHERE cafe_id = ${cafeId}
                      AND status <> 'cancelled'
                      AND payment_status = 'paid'
                    ORDER BY created_at DESC
                `,
            bounds.startDate
                ? sql`
                    SELECT id, table_id, table_number, items, total_amount, status, payment_status, customer_name, created_at
                    FROM orders
                    WHERE cafe_id = ${cafeId} AND created_at >= ${bounds.startDate.toISOString()}
                    ORDER BY created_at DESC
                    LIMIT 8
                `
                : sql`
                    SELECT id, table_id, table_number, items, total_amount, status, payment_status, customer_name, created_at
                    FROM orders
                    WHERE cafe_id = ${cafeId}
                    ORDER BY created_at DESC
                    LIMIT 8
                `,
            sql`SELECT id, table_number FROM cafe_tables WHERE cafe_id = ${cafeId}`,
            sql`SELECT COUNT(*)::int AS count FROM menu_items WHERE cafe_id = ${cafeId}`,
            sql`SELECT table_id, status FROM orders WHERE cafe_id = ${cafeId} AND status IN ('pending', 'confirmed', 'preparing', 'ready')`,
            sql`SELECT COALESCE(order_code_enabled, false) AS order_code_enabled FROM cafes WHERE slug = ${cafeId} LIMIT 1`,
        ]);

        const kpiRow = kpiRows[0] || {};
        const paidOrders = paidOrderRows.map(mapOrder);
        const recentMapped = recentOrderRows.map(mapOrder);

        const totalRevenue = Number(kpiRow.total_revenue) || 0;
        const totalOrders = Number(kpiRow.total_orders) || 0;
        const validOrderCount = Number(kpiRow.valid_order_count) || 0;
        const averageOrderValue = validOrderCount > 0 ? Math.round(totalRevenue / validOrderCount) : 0;

        const activeOrdersCount = Number(kpiRow.active_orders_count) || 0;
        const pendingOrdersCount = Number(kpiRow.pending_orders_count) || 0;
        const completedOrdersCount = Number(kpiRow.completed_orders_count) || 0;
        const cancelledOrdersCount = Number(kpiRow.cancelled_orders_count) || 0;

        let revenueTrend = null;
        let ordersTrend = null;
        if (Array.isArray(prevKpiRows) && prevKpiRows.length > 0) {
            const prevRevenue = Number(prevKpiRows[0].total_revenue) || 0;
            const prevOrders = Number(prevKpiRows[0].total_orders) || 0;
            revenueTrend = calcTrendPercent(totalRevenue, prevRevenue);
            ordersTrend = calcTrendPercent(totalOrders, prevOrders);
        }

        const tableMap = new Map(tableRows.map((t) => [t.id, t.table_number]));
        const busyTablesCount = new Set(activeOrderRows.map((o) => o.table_id).filter(Boolean)).size;
        const totalMenuItems = menuCountRows[0]?.count || 0;

        const itemStats = new Map();
        for (const order of paidOrders) {
            for (const item of order.items || []) {
                const key = item.itemId || item.name;
                const qty = Number(item.quantity) || 0;
                const rev = (Number(item.price) || 0) * qty;
                if (!itemStats.has(key)) {
                    itemStats.set(key, {
                        itemId: item.itemId || key,
                        name: item.name,
                        quantitySold: 0,
                        revenue: 0,
                    });
                }
                const stat = itemStats.get(key);
                stat.quantitySold += qty;
                stat.revenue += rev;
            }
        }

        const topItems = Array.from(itemStats.values())
            .sort((a, b) => b.quantitySold - a.quantitySold || b.revenue - a.revenue)
            .slice(0, 6);

        const recentOrders = recentMapped.map((order) => ({
            id: order.id,
            tableId: order.tableId,
            tableNumber: order.tableNumber || tableMap.get(order.tableId) || order.tableId?.slice(0, 4) || 'Unknown',
            customerName: order.customerName || 'Guest',
            totalAmount: Number(order.totalAmount) || 0,
            status: order.status,
            paymentStatus: order.paymentStatus || 'pending',
            itemCount: (order.items || []).reduce((sum, i) => sum + (Number(i.quantity) || 0), 0),
            createdAt: order.createdAt,
        }));

        const trendSeries = buildTrendSeries(paidOrders, bounds);

        const orderCodeEnabled = Boolean(cafeFlagRows[0]?.order_code_enabled);
        const dailyOrderCode = orderCodeEnabled ? deriveDailyOrderCode(cafeId) : null;

        return NextResponse.json({
            cafeId,
            range,
            orderCodeEnabled,
            dailyOrderCode,
            kpis: {
                totalRevenue,
                totalOrders,
                validOrderCount,
                activeOrdersCount,
                pendingOrdersCount,
                completedOrdersCount,
                cancelledOrdersCount,
                averageOrderValue,
                totalTables: tableRows.length,
                busyTablesCount,
                totalMenuItems,
                revenueTrend,
                ordersTrend,
            },
            trendSeries,
            topItems,
            recentOrders,
        });
    } catch (err) {
        captureServerError({ err, route: '/api/dashboard/[cafeId]', message: 'Dashboard Metrics Error' });
        return NextResponse.json({ message: 'Failed to load dashboard metrics' }, { status: 500 });
    }
}
