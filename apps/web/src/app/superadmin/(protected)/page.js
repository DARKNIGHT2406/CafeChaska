'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
    formatAuditActionLabel,
    formatAuditDiffLines,
    formatInrFromPaise,
} from '@/lib/superadminAuditFormat';

function formatIstDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        dateStyle: 'medium',
        timeStyle: 'short',
    });
}

export default function SuperAdminDashboardPage() {
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    const loadDashboard = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const res = await fetch('/api/superadmin/dashboard', { cache: 'no-store' });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(json.message || 'Failed to load platform dashboard');
                return;
            }
            setData(json);
        } catch {
            setError('Network error loading platform dashboard');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await fetch('/api/superadmin/dashboard', { cache: 'no-store' });
                const json = await res.json().catch(() => ({}));
                if (cancelled) return;
                if (!res.ok) {
                    setError(json.message || 'Failed to load platform dashboard');
                    return;
                }
                setData(json);
            } catch {
                if (!cancelled) setError('Network error loading platform dashboard');
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    const counts = data?.cafeCounts || {};
    const alerts = data?.alerts || {};
    const pastDueCafes = Array.isArray(alerts.pastDueCafes) ? alerts.pastDueCafes : [];
    const expiringTrialCafes = Array.isArray(alerts.expiringTrialCafes) ? alerts.expiringTrialCafes : [];
    const recentActivity = Array.isArray(data?.recentActivity) ? data.recentActivity : [];

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-dark">Platform Dashboard</h1>
                    <p className="text-sm text-dark/65">
                        Live multi-tenant overview across all registered cafes (IST timezone).
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        onClick={loadDashboard}
                        disabled={loading}
                        className="px-3.5 py-2 rounded-xl border border-wood/20 bg-white text-xs font-semibold text-dark hover:bg-cream disabled:opacity-50"
                    >
                        {loading ? 'Refreshing...' : 'Refresh'}
                    </button>
                    <Link
                        href="/superadmin/cafes"
                        className="px-4 py-2 rounded-xl bg-wood text-cream text-xs font-semibold hover:opacity-90"
                    >
                        Manage Cafes &rarr;
                    </Link>
                    <Link
                        href="/superadmin/logs"
                        className="px-4 py-2 rounded-xl border border-wood/20 bg-white text-xs font-semibold text-dark hover:bg-cream"
                    >
                        Global Audit Logs
                    </Link>
                </div>
            </div>

            {error && (
                <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">
                    {error}
                </div>
            )}

            <section aria-label="Platform KPIs" className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
                <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                    <p className="text-[11px] font-medium text-dark/60">Total Cafes</p>
                    <p className="text-2xl font-bold text-dark mt-1">{counts.total ?? '—'}</p>
                </div>
                <div className="bg-white rounded-2xl border border-emerald-200/80 p-4 shadow-sm">
                    <p className="text-[11px] font-medium text-emerald-800/80">Active (Paid)</p>
                    <p className="text-2xl font-bold text-emerald-900 mt-1">{counts.active ?? '—'}</p>
                </div>
                <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                    <p className="text-[11px] font-medium text-dark/60">Legacy</p>
                    <p className="text-2xl font-bold text-dark mt-1">{counts.legacy ?? '—'}</p>
                </div>
                <div className="bg-white rounded-2xl border border-blue-200/80 p-4 shadow-sm">
                    <p className="text-[11px] font-medium text-blue-800/80">Trialing</p>
                    <p className="text-2xl font-bold text-blue-900 mt-1">{counts.trialing ?? '—'}</p>
                </div>
                <div className="bg-white rounded-2xl border border-amber-200 p-4 shadow-sm">
                    <p className="text-[11px] font-medium text-amber-800">Past Due</p>
                    <p className="text-2xl font-bold text-amber-900 mt-1">{counts.past_due ?? '—'}</p>
                </div>
                <div className="bg-white rounded-2xl border border-red-200 p-4 shadow-sm">
                    <p className="text-[11px] font-medium text-red-700">Suspended</p>
                    <p className="text-2xl font-bold text-red-800 mt-1">{counts.suspended ?? '—'}</p>
                </div>
                <div className="bg-white rounded-2xl border border-wood/20 p-4 shadow-sm">
                    <p className="text-[11px] font-medium text-dark/60">Orders Today (IST)</p>
                    <p className="text-2xl font-bold text-dark mt-1">
                        {data?.todayOrdersCount ?? '—'}
                    </p>
                </div>
                <div className="bg-white rounded-2xl border border-wood/20 p-4 shadow-sm col-span-2 sm:col-span-1">
                    <p className="text-[11px] font-medium text-dark/60">Paid Today (IST)</p>
                    <p className="text-xl font-bold text-wood mt-1">
                        {data ? formatInrFromPaise(data.todayPaidRevenuePaise) : '—'}
                    </p>
                </div>
            </section>

            <section aria-label="Actionable Alerts" className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-white rounded-2xl border border-amber-200 shadow-sm overflow-hidden">
                    <div className="px-5 py-4 border-b border-amber-100 bg-amber-50/60 flex items-center justify-between">
                        <div>
                            <h2 className="text-sm font-bold text-amber-950">Past Due Subscriptions</h2>
                            <p className="text-[11px] text-amber-900/70">Cafes requiring billing follow-up</p>
                        </div>
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-900">
                            {pastDueCafes.length}
                        </span>
                    </div>
                    {pastDueCafes.length === 0 ? (
                        <div className="p-6 text-xs text-dark/55 text-center">No past-due cafes right now.</div>
                    ) : (
                        <ul className="divide-y divide-wood/10">
                            {pastDueCafes.map((c) => (
                                <li key={c.slug} className="px-5 py-3.5 flex items-center justify-between gap-3">
                                    <div>
                                        <p className="text-sm font-semibold text-dark">{c.name}</p>
                                        <p className="text-[11px] text-dark/60 font-mono">
                                            {c.slug} • {c.planCode}
                                            {c.graceEndsAt ? ` • grace ends ${formatIstDateTime(c.graceEndsAt)}` : ''}
                                        </p>
                                    </div>
                                    <Link
                                        href={`/superadmin/cafes/${encodeURIComponent(c.slug)}`}
                                        className="px-3 py-1.5 rounded-lg bg-wood text-cream text-xs font-semibold hover:opacity-90 whitespace-nowrap"
                                    >
                                        Inspect &rarr;
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>

                <div className="bg-white rounded-2xl border border-blue-200 shadow-sm overflow-hidden">
                    <div className="px-5 py-4 border-b border-blue-100 bg-blue-50/50 flex items-center justify-between">
                        <div>
                            <h2 className="text-sm font-bold text-blue-950">Trials Expiring Soon (&le; 3 Days)</h2>
                            <p className="text-[11px] text-blue-900/70">Extend trial or assist onboarding</p>
                        </div>
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-100 text-blue-900">
                            {expiringTrialCafes.length}
                        </span>
                    </div>
                    {expiringTrialCafes.length === 0 ? (
                        <div className="p-6 text-xs text-dark/55 text-center">No trials expiring within 3 days.</div>
                    ) : (
                        <ul className="divide-y divide-wood/10">
                            {expiringTrialCafes.map((c) => (
                                <li key={c.slug} className="px-5 py-3.5 flex items-center justify-between gap-3">
                                    <div>
                                        <div className="flex items-center gap-2">
                                            <p className="text-sm font-semibold text-dark">{c.name}</p>
                                            {c.isExpired && (
                                                <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-red-100 text-red-800">
                                                    Expired
                                                </span>
                                            )}
                                        </div>
                                        <p className="text-[11px] text-dark/60 font-mono">
                                            {c.slug} • {c.planCode} • ends {formatIstDateTime(c.trialEndsAt)}
                                        </p>
                                    </div>
                                    <Link
                                        href={`/superadmin/cafes/${encodeURIComponent(c.slug)}`}
                                        className="px-3 py-1.5 rounded-lg bg-wood text-cream text-xs font-semibold hover:opacity-90 whitespace-nowrap"
                                    >
                                        Inspect &rarr;
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </section>

            <section aria-label="Recent Platform Activity" className="bg-white rounded-2xl border border-wood/15 shadow-sm overflow-hidden">
                <div className="px-5 py-4 border-b border-wood/15 bg-cream/40 flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <h2 className="text-sm font-bold text-dark">Recent Platform Activity</h2>
                        <p className="text-[11px] text-dark/60">Last 10 super-admin audit events</p>
                    </div>
                    <Link href="/superadmin/logs" className="text-xs font-bold text-wood hover:underline">
                        Open Audit Logs &amp; Revert &rarr;
                    </Link>
                </div>
                {recentActivity.length === 0 ? (
                    <div className="p-8 text-xs text-dark/55 text-center">
                        {loading ? 'Loading recent activity...' : 'No recent platform audit events.'}
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs">
                            <thead>
                                <tr className="bg-cream/50 border-b border-wood/10 text-[11px] uppercase tracking-wider text-dark/65">
                                    <th className="py-2.5 px-4 font-bold">Time (IST)</th>
                                    <th className="py-2.5 px-4 font-bold">Actor</th>
                                    <th className="py-2.5 px-4 font-bold">Cafe</th>
                                    <th className="py-2.5 px-4 font-bold">Action</th>
                                    <th className="py-2.5 px-4 font-bold">Details</th>
                                    <th className="py-2.5 px-4 font-bold">Status</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-wood/10">
                                {recentActivity.map((item) => {
                                    const diffs = formatAuditDiffLines(item.beforeState, item.afterState);
                                    return (
                                        <tr key={item.id} className="hover:bg-cream/30">
                                            <td className="py-2.5 px-4 whitespace-nowrap text-dark/70">
                                                {formatIstDateTime(item.createdAt)}
                                            </td>
                                            <td className="py-2.5 px-4 text-dark/85">{item.adminEmail || '—'}</td>
                                            <td className="py-2.5 px-4 font-mono">
                                                {item.targetCafeSlug ? (
                                                    <Link
                                                        href={`/superadmin/cafes/${encodeURIComponent(item.targetCafeSlug)}`}
                                                        className="text-wood font-semibold hover:underline"
                                                    >
                                                        {item.targetCafeSlug}
                                                    </Link>
                                                ) : (
                                                    '—'
                                                )}
                                            </td>
                                            <td className="py-2.5 px-4 font-semibold text-dark">
                                                {formatAuditActionLabel(item.action)}
                                            </td>
                                            <td className="py-2.5 px-4 text-dark/75 max-w-[260px] break-words">
                                                <div>{item.details || '—'}</div>
                                                {diffs.length > 0 && (
                                                    <div className="text-[10px] text-dark/55 mt-0.5">
                                                        {diffs[0].key}: {diffs[0].before} &rarr; {diffs[0].after}
                                                    </div>
                                                )}
                                            </td>
                                            <td className="py-2.5 px-4 whitespace-nowrap">
                                                {item.isReverted ? (
                                                    <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 border border-amber-200 text-amber-900">
                                                        Reverted
                                                    </span>
                                                ) : (
                                                    <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 border border-emerald-200 text-emerald-800">
                                                        Active
                                                    </span>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>
        </div>
    );
}
