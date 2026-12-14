'use client';

import Link from 'next/link';
import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
    ArrowRight,
    Award,
    IndianRupee,
    ReceiptText,
    ShoppingBag,
    TrendingDown,
    TrendingUp,
    UtensilsCrossed,
} from 'lucide-react';
import { API_URL } from '@/config';
import { useCafe } from '@/context/CafeContext';
import { getAuthHeaders } from '@/lib/cafeAuth';

const DATE_RANGES = [
    { id: 'today', label: 'Today' },
    { id: '7d', label: 'Last 7 Days' },
    { id: '30d', label: 'Last 30 Days' },
    { id: 'all', label: 'All Time' },
];

const STATUS_BADGE_MAP = {
    pending: { label: 'NEW', classes: 'bg-amber-100 text-amber-800 border-amber-200' },
    confirmed: { label: 'CONFIRMED', classes: 'bg-blue-100 text-blue-800 border-blue-200' },
    preparing: { label: 'PREPARING', classes: 'bg-orange-100 text-orange-800 border-orange-200' },
    ready: { label: 'READY', classes: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
    completed: { label: 'COMPLETED', classes: 'bg-green-100 text-green-800 border-green-200' },
    cancelled: { label: 'CANCELLED', classes: 'bg-red-100 text-red-700 border-red-200' },
};

function formatINR(amount) {
    const num = Number(amount) || 0;
    return `₹${num.toLocaleString('en-IN')}`;
}

function formatTimeAgo(isoDate) {
    if (!isoDate) return 'Just now';
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(isoDate).getTime()) / 1000));
    if (diffSec < 60) return 'Just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDays = Math.floor(diffHr / 24);
    return `${diffDays}d ago`;
}

export default function Dashboard({ params }) {
    const { cafe_slug } = use(params);
    const router = useRouter();
    const { cafe, isAuthenticated, loading: cafeLoading } = useCafe();
    const displayCafeName = cafe?.name || cafe_slug;

    const [range, setRange] = useState('today');
    const [chartMetric, setChartMetric] = useState('revenue');
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [streamConnected, setStreamConnected] = useState(false);
    const rangeRef = useRef(range);

    useEffect(() => {
        rangeRef.current = range;
    }, [range]);

    const fetchDashboard = useCallback(async (selectedRange) => {
        const targetRange = selectedRange || rangeRef.current;
        if (!cafe_slug || !isAuthenticated) return;
        try {
            const res = await fetch(`${API_URL}/api/dashboard/${cafe_slug}?range=${targetRange}`, {
                headers: getAuthHeaders(),
                credentials: 'include',
            });
            if (res.status === 401 || res.status === 403) {
                router.push('/login');
                return;
            }
            if (!res.ok) {
                throw new Error('Failed to load dashboard metrics');
            }
            const json = await res.json();
            if (json?.cafeId === cafe_slug) {
                setData(json);
                setError('');
            }
        } catch (err) {
            setError(err.message || 'Unable to load dashboard metrics');
        } finally {
            setLoading(false);
        }
    }, [cafe_slug, router, isAuthenticated]);

    useEffect(() => {
        if (cafeLoading) return;
        if (!isAuthenticated) {
            router.push('/login');
            return;
        }
        let active = true;
        const load = async () => {
            try {
                const res = await fetch(`${API_URL}/api/dashboard/${cafe_slug}?range=${range}`, {
                    headers: getAuthHeaders(),
                    credentials: 'include',
                });
                if (!active) return;
                if (res.status === 401 || res.status === 403) {
                    router.push('/login');
                    return;
                }
                if (!res.ok) {
                    throw new Error('Failed to load dashboard metrics');
                }
                const json = await res.json();
                if (active && json?.cafeId === cafe_slug) {
                    setData(json);
                    setError('');
                }
            } catch (err) {
                if (active) setError(err.message || 'Unable to load dashboard metrics');
            } finally {
                if (active) setLoading(false);
            }
        };
        load();
        return () => { active = false; };
    }, [cafe_slug, range, router, cafeLoading, isAuthenticated]);

    useEffect(() => {
        if (cafeLoading || !isAuthenticated) return;

        let eventSource = null;
        try {
            eventSource = new EventSource(`${API_URL}/api/orders/${cafe_slug}/stream`, {
                withCredentials: true,
            });
            eventSource.addEventListener('connected', () => setStreamConnected(true));
            eventSource.addEventListener('new-order', (event) => {
                const payload = JSON.parse(event.data || '{}');
                if (payload.cafeId === cafe_slug) {
                    fetchDashboard();
                }
            });
            eventSource.addEventListener('order-updated', (event) => {
                const payload = JSON.parse(event.data || '{}');
                if (payload.cafeId === cafe_slug) {
                    fetchDashboard();
                }
            });
            eventSource.onerror = () => setStreamConnected(false);
        } catch {
            // Leave streamConnected as false when EventSource fails
        }

        const interval = setInterval(() => fetchDashboard(), 15000);
        return () => {
            if (eventSource) eventSource.close();
            clearInterval(interval);
        };
    }, [cafe_slug, fetchDashboard, cafeLoading, isAuthenticated]);

    const kpis = data?.kpis || {
        totalRevenue: 0,
        totalOrders: 0,
        validOrderCount: 0,
        activeOrdersCount: 0,
        pendingOrdersCount: 0,
        completedOrdersCount: 0,
        cancelledOrdersCount: 0,
        averageOrderValue: 0,
        totalTables: 0,
        busyTablesCount: 0,
        totalMenuItems: 0,
        revenueTrend: null,
        ordersTrend: null,
    };

    const trendSeries = useMemo(() => data?.trendSeries || [], [data]);
    const topItems = useMemo(() => data?.topItems || [], [data]);
    const recentOrders = data?.recentOrders || [];

    const maxChartVal = useMemo(() => {
        const max = Math.max(0, ...trendSeries.map((b) => (chartMetric === 'revenue' ? b.revenue : b.orders)));
        return max > 0 ? max : 1;
    }, [trendSeries, chartMetric]);

    const hasChartActivity = useMemo(
        () => trendSeries.some((b) => b.revenue > 0 || b.orders > 0),
        [trendSeries]
    );

    const maxTopQty = useMemo(
        () => Math.max(1, ...topItems.map((i) => i.quantitySold)),
        [topItems]
    );

    return (
        <div className="min-h-screen bg-cream font-sans max-w-6xl mx-auto">
            {/* Header & Date Range Filter */}
            <header className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 mb-8">
                <div>
                    <div className="flex items-center gap-3">
                        <h1 className="text-3xl md:text-4xl font-bold text-dark">Dashboard</h1>
                        <span className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full ${streamConnected
                            ? 'bg-green-100 text-green-700'
                            : 'bg-amber-100 text-amber-700'
                            }`}>
                            <span className={`w-2 h-2 rounded-full ${streamConnected ? 'bg-green-500 animate-pulse' : 'bg-amber-500'}`} />
                            {streamConnected ? 'Live' : 'Syncing'}
                        </span>
                    </div>
                    <p className="text-dark/60 mt-1">
                        Live performance overview for <span className="font-semibold text-wood">{displayCafeName}</span>
                    </p>
                </div>

                {/* Date Range Filter */}
                <div className="flex flex-wrap gap-2 bg-white p-1.5 rounded-2xl border border-wood/10 shadow-sm self-start lg:self-auto">
                    {DATE_RANGES.map((item) => {
                        const active = range === item.id;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => {
                                    setLoading(true);
                                    setRange(item.id);
                                }}
                                className={`px-3.5 py-2 rounded-xl text-xs md:text-sm font-semibold transition-all ${active
                                    ? 'bg-wood text-cream shadow-sm'
                                    : 'text-dark/65 hover:text-wood hover:bg-cream/60'
                                    }`}
                            >
                                {item.label}
                            </button>
                        );
                    })}
                </div>
            </header>

            {error && (
                <div className="mb-6 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">
                    {error}
                </div>
            )}

            {data?.orderCodeEnabled && data?.dailyOrderCode && (
                <div className="mb-6 bg-white border border-wood/15 rounded-2xl px-5 py-4 shadow-sm flex flex-wrap items-center justify-between gap-4">
                    <div>
                        <p className="text-xs font-bold uppercase tracking-wider text-wood">Today&apos;s Counter Order Code (Asia/Kolkata)</p>
                        <p className="text-xs text-dark/60 mt-0.5">
                            Share or display this 4-digit code inside the cafe for Pay-at-Counter QR orders.
                        </p>
                    </div>
                    <div className="px-4 py-2 rounded-xl bg-cream border border-wood/20 text-2xl font-mono font-extrabold tracking-[0.25em] text-dark">
                        {data.dailyOrderCode}
                    </div>
                </div>
            )}

            {/* KPI Summary Cards */}
            {loading ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5 mb-8">
                    {[1, 2, 3, 4].map((n) => (
                        <div key={n} className="bg-white p-6 rounded-2xl border border-wood/10 animate-pulse">
                            <div className="h-4 bg-wood/10 rounded w-24 mb-4" />
                            <div className="h-8 bg-wood/15 rounded w-32 mb-3" />
                            <div className="h-3 bg-wood/10 rounded w-36" />
                        </div>
                    ))}
                </div>
            ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5 mb-8">
                    <KpiCard
                        title="Total Revenue"
                        value={formatINR(kpis.totalRevenue)}
                        subtitle={
                            kpis.validOrderCount > 0
                                ? `From ${kpis.validOrderCount} paid order${kpis.validOrderCount === 1 ? '' : 's'}`
                                : 'Counts paid orders only'
                        }
                        trend={kpis.revenueTrend}
                        icon={<IndianRupee size={18} className="text-wood" />}
                    />
                    <KpiCard
                        title="Total Orders"
                        value={String(kpis.totalOrders)}
                        subtitle={`${kpis.activeOrdersCount} Active • ${kpis.completedOrdersCount} Completed`}
                        trend={kpis.ordersTrend}
                        icon={<ShoppingBag size={18} className="text-wood" />}
                    />
                    <KpiCard
                        title="Avg Order Value"
                        value={formatINR(kpis.averageOrderValue)}
                        subtitle={
                            kpis.validOrderCount > 0
                                ? `Across ${kpis.validOrderCount} paid order${kpis.validOrderCount === 1 ? '' : 's'}`
                                : 'No paid orders in range'
                        }
                        icon={<ReceiptText size={18} className="text-wood" />}
                    />
                    <KpiCard
                        title="Tables & Menu"
                        value={`${kpis.busyTablesCount} / ${kpis.totalTables}`}
                        subtitle={`Busy Tables • ${kpis.totalMenuItems} Menu Item${kpis.totalMenuItems === 1 ? '' : 's'}`}
                        icon={<UtensilsCrossed size={18} className="text-wood" />}
                    />
                </div>
            )}

            {/* Chart & Top Selling Items */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-8">
                {/* Sales / Order Trend Chart */}
                <section className="lg:col-span-2 bg-white rounded-2xl p-6 shadow-sm border border-wood/10">
                    <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
                        <div>
                            <h2 className="text-lg font-bold text-dark">Sales & Order Trend</h2>
                            <p className="text-xs text-dark/50">
                                {range === 'today' ? 'Hourly breakdown for today' : 'Daily performance'}
                            </p>
                        </div>
                        <div className="flex bg-cream/70 p-1 rounded-xl border border-wood/10">
                            <button
                                type="button"
                                aria-pressed={chartMetric === 'revenue'}
                                onClick={() => setChartMetric('revenue')}
                                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${chartMetric === 'revenue'
                                    ? 'bg-wood text-cream'
                                    : 'text-dark/60 hover:text-wood'
                                    }`}
                            >
                                Revenue (₹)
                            </button>
                            <button
                                type="button"
                                aria-pressed={chartMetric === 'orders'}
                                onClick={() => setChartMetric('orders')}
                                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${chartMetric === 'orders'
                                    ? 'bg-wood text-cream'
                                    : 'text-dark/60 hover:text-wood'
                                    }`}
                            >
                                Orders
                            </button>
                        </div>
                    </div>

                    {loading ? (
                        <div className="h-56 bg-cream/40 rounded-xl animate-pulse" />
                    ) : !hasChartActivity ? (
                        <div className="h-56 rounded-xl border border-dashed border-wood/20 bg-cream/25 flex flex-col items-center justify-center text-center px-4">
                            <p className="font-semibold text-wood/70">No order activity in this period</p>
                            <p className="text-xs text-dark/45 mt-1">
                                Orders placed via table QR codes will appear here automatically.
                            </p>
                        </div>
                    ) : (
                        <div className="h-56 flex items-end gap-1.5 pt-6 pb-1 overflow-x-auto">
                            {trendSeries.map((bucket, idx) => {
                                const val = chartMetric === 'revenue' ? bucket.revenue : bucket.orders;
                                const heightPct = val > 0 ? Math.max(8, Math.round((val / maxChartVal) * 100)) : 2;
                                const showLabel =
                                    trendSeries.length <= 10 ||
                                    idx === 0 ||
                                    idx === trendSeries.length - 1 ||
                                    idx % Math.ceil(trendSeries.length / 8) === 0;
                                return (
                                    <div
                                        key={bucket.key}
                                        className="flex-1 min-w-[14px] h-full flex flex-col items-center justify-end group relative"
                                    >
                                        {/* Hover Tooltip */}
                                        <div className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute -top-2 z-10 bg-dark text-cream text-[11px] px-2 py-1 rounded-lg whitespace-nowrap shadow-md">
                                            {bucket.label}: {formatINR(bucket.revenue)} ({bucket.orders})
                                        </div>
                                        <div className="w-full flex-1 flex items-end justify-center">
                                            <div
                                                style={{ height: `${heightPct}%` }}
                                                className={`w-full max-w-[26px] rounded-t-md transition-all ${val > 0
                                                    ? 'bg-wood group-hover:bg-amber-600'
                                                    : 'bg-wood/10'
                                                    }`}
                                            />
                                        </div>
                                        <span className="mt-2 text-[10px] text-dark/50 h-4 leading-4 whitespace-nowrap">
                                            {showLabel ? bucket.label : ''}
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </section>

                {/* Top Selling Items */}
                <section className="bg-white rounded-2xl p-6 shadow-sm border border-wood/10 flex flex-col">
                    <div className="flex items-center justify-between mb-5">
                        <div>
                            <h2 className="text-lg font-bold text-dark">Top Selling Items</h2>
                            <p className="text-xs text-dark/50">By quantity ordered</p>
                        </div>
                        <Award size={20} className="text-wood/70" />
                    </div>

                    {loading ? (
                        <div className="space-y-4">
                            {[1, 2, 3].map((n) => (
                                <div key={n} className="h-10 bg-cream/50 rounded-xl animate-pulse" />
                            ))}
                        </div>
                    ) : topItems.length === 0 ? (
                        <div className="flex-1 rounded-xl border border-dashed border-wood/20 bg-cream/25 flex flex-col items-center justify-center text-center p-6">
                            <p className="text-sm font-medium text-wood/70">No items sold yet</p>
                            <p className="text-xs text-dark/45 mt-1">Top dishes will rank here once orders arrive.</p>
                        </div>
                    ) : (
                        <div className="space-y-4">
                            {topItems.map((item, idx) => {
                                const widthPct = Math.max(8, Math.round((item.quantitySold / maxTopQty) * 100));
                                return (
                                    <div key={item.itemId || item.name} className="space-y-1.5">
                                        <div className="flex items-center justify-between text-sm">
                                            <span className="font-semibold text-dark truncate pr-2">
                                                <span className="text-wood font-bold mr-1.5">#{idx + 1}</span>
                                                {item.name}
                                            </span>
                                            <span className="text-xs font-bold text-wood shrink-0">
                                                {item.quantitySold} sold • {formatINR(item.revenue)}
                                            </span>
                                        </div>
                                        <div className="w-full h-2 bg-cream rounded-full overflow-hidden">
                                            <div
                                                style={{ width: `${widthPct}%` }}
                                                className="h-full bg-wood rounded-full transition-all"
                                            />
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </section>
            </div>

            {/* Recent Orders Feed */}
            <section className="bg-white rounded-2xl p-6 shadow-sm border border-wood/10">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                    <div>
                        <h2 className="text-lg font-bold text-dark">Recent Orders</h2>
                        <p className="text-xs text-dark/50">Latest incoming QR table orders for {displayCafeName}</p>
                    </div>
                    <Link
                        href={`/${cafe_slug}/order-management`}
                        className="inline-flex items-center gap-1.5 text-sm font-semibold text-wood hover:underline"
                    >
                        Manage Orders <ArrowRight size={15} />
                    </Link>
                </div>

                {loading ? (
                    <div className="space-y-3">
                        {[1, 2, 3].map((n) => (
                            <div key={n} className="h-14 bg-cream/50 rounded-xl animate-pulse" />
                        ))}
                    </div>
                ) : recentOrders.length === 0 ? (
                    <div className="py-12 rounded-xl border border-dashed border-wood/20 bg-cream/25 text-center">
                        <p className="font-medium text-wood/70">No orders yet for {displayCafeName}</p>
                        <p className="text-xs text-dark/45 mt-1">
                            Scan a table QR code to place your first order and watch metrics update live.
                        </p>
                    </div>
                ) : (
                    <div className="divide-y divide-wood/10">
                        {recentOrders.map((order) => {
                            const badge = STATUS_BADGE_MAP[order.status] || STATUS_BADGE_MAP.pending;
                            return (
                                <Link
                                    key={order.id}
                                    href={`/${cafe_slug}/order-management`}
                                    className="py-3.5 px-2 -mx-2 rounded-xl hover:bg-cream/40 transition-colors flex flex-wrap items-center justify-between gap-3"
                                >
                                    <div className="flex items-center gap-3 min-w-0">
                                        <span className="px-3 py-1 rounded-lg bg-wood text-cream text-xs font-bold shrink-0">
                                            Table {order.tableNumber}
                                        </span>
                                        <div className="min-w-0">
                                            <p className="text-sm font-semibold text-dark truncate">
                                                #{order.id.slice(0, 8).toUpperCase()} • {order.customerName}
                                            </p>
                                            <p className="text-xs text-dark/50">
                                                {order.itemCount} item{order.itemCount === 1 ? '' : 's'} • {formatTimeAgo(order.createdAt)}
                                            </p>
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-3">
                                        <span className="font-bold text-wood text-sm">{formatINR(order.totalAmount)}</span>
                                        <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${badge.classes}`}>
                                            {badge.label}
                                        </span>
                                    </div>
                                </Link>
                            );
                        })}
                    </div>
                )}
            </section>
        </div>
    );
}

function KpiCard({ title, value, subtitle, trend = null, icon }) {
    const hasTrend = typeof trend === 'number' && Number.isFinite(trend);
    const isPositive = hasTrend && trend >= 0;

    return (
        <div className="bg-white p-6 rounded-2xl shadow-sm border border-wood/10 hover:shadow-md transition-all">
            <div className="flex items-center justify-between">
                <h3 className="text-sm font-medium text-dark/60">{title}</h3>
                <div className="p-2 rounded-xl bg-cream/80">{icon}</div>
            </div>
            <div className="mt-3 flex items-baseline gap-2.5 flex-wrap">
                <span className="text-3xl font-bold text-wood">{value}</span>
                {hasTrend && (
                    <span className={`inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full ${isPositive
                        ? 'text-green-700 bg-green-50'
                        : 'text-red-700 bg-red-50'
                        }`}>
                        {isPositive ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
                        {isPositive ? `+${trend}%` : `${trend}%`}
                    </span>
                )}
            </div>
            <p className="mt-2 text-xs text-dark/50">{subtitle}</p>
        </div>
    );
}
