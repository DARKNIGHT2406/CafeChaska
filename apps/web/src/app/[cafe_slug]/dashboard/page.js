'use client';

import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import BillingStatusBanner from '@/components/dashboard/BillingStatusBanner';
import DashboardChartsAndFeed from '@/components/dashboard/DashboardChartsAndFeed';
import DashboardKpiGrid from '@/components/dashboard/DashboardKpiGrid';
import OwnerContactBanner from '@/components/dashboard/OwnerContactBanner';
import { API_URL } from '@/config';
import { useCafe } from '@/context/CafeContext';
import { getAuthHeaders } from '@/lib/cafeAuth';

const DATE_RANGES = [
    { id: 'today', label: 'Today' },
    { id: '7d', label: 'Last 7 Days' },
    { id: '30d', label: 'Last 30 Days' },
    { id: 'all', label: 'All Time' },
];

export default function Dashboard({ params }) {
    const { cafe_slug } = use(params);
    const router = useRouter();
    const { cafe, user, isOwner, billingEnabled, entitlement, isAuthenticated, loading: cafeLoading, streamConnected, subscribeOrderEvents } = useCafe();
    const displayCafeName = cafe?.name || cafe_slug;

    const [range, setRange] = useState('today');
    const [chartMetric, setChartMetric] = useState('revenue');
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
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

        const unsubscribe = subscribeOrderEvents((_eventType, payload) => {
            if (payload?.cafeId === cafe_slug) {
                fetchDashboard();
            }
        });

        return () => {
            unsubscribe();
        };
    }, [cafe_slug, fetchDashboard, cafeLoading, isAuthenticated, subscribeOrderEvents]);

    // Poll only while SSE is disconnected and tab is visible
    useEffect(() => {
        if (cafeLoading || !isAuthenticated || streamConnected) return;
        const interval = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            fetchDashboard();
        }, 15000);
        return () => clearInterval(interval);
    }, [cafeLoading, isAuthenticated, streamConnected, fetchDashboard]);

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

            <BillingStatusBanner
                cafeSlug={cafe_slug}
                entitlement={entitlement}
                billingEnabled={billingEnabled}
                isOwner={isOwner}
            />

            <OwnerContactBanner cafeSlug={cafe_slug} user={user} />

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
            <DashboardKpiGrid loading={loading} kpis={kpis} />

            {/* Charts, Top Items & Recent Orders */}
            <DashboardChartsAndFeed
                cafeSlug={cafe_slug}
                displayCafeName={displayCafeName}
                range={range}
                chartMetric={chartMetric}
                onChangeChartMetric={setChartMetric}
                loading={loading}
                hasChartActivity={hasChartActivity}
                trendSeries={trendSeries}
                maxChartVal={maxChartVal}
                topItems={topItems}
                maxTopQty={maxTopQty}
                recentOrders={recentOrders}
            />
        </div>
    );
}
