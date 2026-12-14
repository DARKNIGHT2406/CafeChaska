'use client';

import Link from 'next/link';
import { ArrowRight, Award } from 'lucide-react';
import { formatINR } from '@/components/dashboard/DashboardKpiGrid';

const STATUS_BADGE_MAP = {
    pending: { label: 'NEW', classes: 'bg-amber-100 text-amber-800 border-amber-200' },
    confirmed: { label: 'CONFIRMED', classes: 'bg-blue-100 text-blue-800 border-blue-200' },
    preparing: { label: 'PREPARING', classes: 'bg-orange-100 text-orange-800 border-orange-200' },
    ready: { label: 'READY', classes: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
    completed: { label: 'COMPLETED', classes: 'bg-green-100 text-green-800 border-green-200' },
    cancelled: { label: 'CANCELLED', classes: 'bg-red-100 text-red-700 border-red-200' },
};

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

export default function DashboardChartsAndFeed({
    cafeSlug,
    displayCafeName,
    range,
    chartMetric,
    onChangeChartMetric,
    loading,
    hasChartActivity,
    trendSeries,
    maxChartVal,
    topItems,
    maxTopQty,
    recentOrders,
}) {
    return (
        <>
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
                                onClick={() => onChangeChartMetric('revenue')}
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
                                onClick={() => onChangeChartMetric('orders')}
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
                        href={`/${cafeSlug}/order-management`}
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
                                    href={`/${cafeSlug}/order-management`}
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
        </>
    );
}
