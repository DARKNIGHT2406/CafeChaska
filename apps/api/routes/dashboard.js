const express = require('express');
const router = express.Router();
const Order = require('../models/Order');
const Table = require('../models/Table');
const MenuItem = require('../models/MenuItem');
const { requireCafeAdmin } = require('../middleware/auth');

function getRangeBounds(range) {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    if (range === 'today') {
        const prevStart = new Date(startOfToday);
        prevStart.setDate(prevStart.getDate() - 1);
        return { startDate: startOfToday, prevStart, prevEnd: startOfToday, bucketType: 'hour', days: 1 };
    }

    if (range === '7d') {
        const startDate = new Date(startOfToday);
        startDate.setDate(startDate.getDate() - 6);
        const prevStart = new Date(startDate);
        prevStart.setDate(prevStart.getDate() - 7);
        return { startDate, prevStart, prevEnd: startDate, bucketType: 'day', days: 7 };
    }

    if (range === '30d') {
        const startDate = new Date(startOfToday);
        startDate.setDate(startDate.getDate() - 29);
        const prevStart = new Date(startDate);
        prevStart.setDate(prevStart.getDate() - 30);
        return { startDate, prevStart, prevEnd: startDate, bucketType: 'day', days: 30 };
    }

    return { startDate: null, prevStart: null, prevEnd: null, bucketType: 'all', days: null };
}

function calcTrendPercent(current, previous) {
    if (!Number.isFinite(previous) || previous <= 0) return null;
    return Math.round(((current - previous) / previous) * 1000) / 10;
}

function formatDayKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function formatDayLabel(date) {
    return date.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' });
}

function formatHourLabel(hour) {
    if (hour === 0) return '12a';
    if (hour < 12) return `${hour}a`;
    if (hour === 12) return '12p';
    return `${hour - 12}p`;
}

function buildTrendSeries(validOrders, bounds) {
    const { bucketType, days } = bounds;
    const now = new Date();

    if (bucketType === 'hour') {
        const buckets = Array.from({ length: 24 }, (_, hour) => ({
            key: String(hour),
            label: formatHourLabel(hour),
            revenue: 0,
            orders: 0,
        }));
        for (const order of validOrders) {
            const h = new Date(order.createdAt).getHours();
            if (buckets[h]) {
                buckets[h].revenue += Number(order.totalAmount) || 0;
                buckets[h].orders += 1;
            }
        }
        return buckets;
    }

    if (bucketType === 'day' && days) {
        const bucketsMap = new Map();
        const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        start.setDate(start.getDate() - (days - 1));

        for (let i = 0; i < days; i++) {
            const d = new Date(start);
            d.setDate(start.getDate() + i);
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

    // 'all': group chronologically by day across all valid orders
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

// GET /api/dashboard/:cafeId?range=today|7d|30d|all
router.get('/:cafeId', requireCafeAdmin, async (req, res) => {
    try {
        const { cafeId } = req.params;
        const rawRange = String(req.query.range || 'today');
        const range = ['today', '7d', '30d', 'all'].includes(rawRange) ? rawRange : 'today';
        const bounds = getRangeBounds(range);

        const currentQuery = { cafeId };
        if (bounds.startDate) {
            currentQuery.createdAt = { $gte: bounds.startDate };
        }

        const prevQuery = bounds.prevStart && bounds.prevEnd
            ? { cafeId, createdAt: { $gte: bounds.prevStart, $lt: bounds.prevEnd } }
            : null;

        const [
            ordersInRange,
            prevOrders,
            tables,
            totalMenuItems,
            activeAllOrders
        ] = await Promise.all([
            Order.find(currentQuery).sort({ createdAt: -1 }).lean(),
            prevQuery ? Order.find(prevQuery).select('totalAmount status').lean() : Promise.resolve(null),
            Table.find({ cafeId }).select('id tableNumber').lean(),
            MenuItem.countDocuments({ cafeId }),
            Order.find({
                cafeId,
                status: { $in: ['pending', 'confirmed', 'preparing', 'ready'] }
            }).select('tableId status').lean()
        ]);

        const validOrders = ordersInRange.filter((o) => o.status !== 'cancelled');
        const totalRevenue = validOrders.reduce((sum, o) => sum + (Number(o.totalAmount) || 0), 0);
        const totalOrders = ordersInRange.length;
        const validOrderCount = validOrders.length;
        const averageOrderValue = validOrderCount > 0 ? Math.round(totalRevenue / validOrderCount) : 0;

        const activeOrdersCount = ordersInRange.filter((o) =>
            ['pending', 'confirmed', 'preparing', 'ready'].includes(o.status)
        ).length;
        const pendingOrdersCount = ordersInRange.filter((o) => o.status === 'pending').length;
        const completedOrdersCount = ordersInRange.filter((o) => o.status === 'completed').length;
        const cancelledOrdersCount = ordersInRange.filter((o) => o.status === 'cancelled').length;

        let revenueTrend = null;
        let ordersTrend = null;
        if (Array.isArray(prevOrders)) {
            const prevValid = prevOrders.filter((o) => o.status !== 'cancelled');
            const prevRevenue = prevValid.reduce((sum, o) => sum + (Number(o.totalAmount) || 0), 0);
            revenueTrend = calcTrendPercent(totalRevenue, prevRevenue);
            ordersTrend = calcTrendPercent(totalOrders, prevOrders.length);
        }

        const tableMap = new Map(tables.map((t) => [t.id, t.tableNumber]));
        const busyTablesCount = new Set(activeAllOrders.map((o) => o.tableId).filter(Boolean)).size;

        // Top Selling Items across valid orders in range
        const itemStats = new Map();
        for (const order of validOrders) {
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

        const recentOrders = ordersInRange.slice(0, 8).map((order) => ({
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

        const trendSeries = buildTrendSeries(validOrders, bounds);

        res.json({
            cafeId,
            range,
            kpis: {
                totalRevenue,
                totalOrders,
                validOrderCount,
                activeOrdersCount,
                pendingOrdersCount,
                completedOrdersCount,
                cancelledOrdersCount,
                averageOrderValue,
                totalTables: tables.length,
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
        console.error('Dashboard Metrics Error:', err);
        res.status(500).json({ message: 'Failed to load dashboard metrics', error: err.message });
    }
});

module.exports = router;
