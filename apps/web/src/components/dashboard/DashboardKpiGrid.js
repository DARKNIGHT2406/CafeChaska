'use client';

import { IndianRupee, ReceiptText, ShoppingBag, TrendingDown, TrendingUp, UtensilsCrossed } from 'lucide-react';

export function formatINR(amount) {
    const num = Number(amount) || 0;
    return `₹${num.toLocaleString('en-IN')}`;
}

export function KpiCard({ title, value, subtitle, trend = null, icon }) {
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

export default function DashboardKpiGrid({ loading, kpis }) {
    if (loading) {
        return (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5 mb-8">
                {[1, 2, 3, 4].map((n) => (
                    <div key={n} className="bg-white p-6 rounded-2xl border border-wood/10 animate-pulse">
                        <div className="h-4 bg-wood/10 rounded w-24 mb-4" />
                        <div className="h-8 bg-wood/15 rounded w-32 mb-3" />
                        <div className="h-3 bg-wood/10 rounded w-36" />
                    </div>
                ))}
            </div>
        );
    }

    return (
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
    );
}
