'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { API_URL } from '@/config';

function formatShortDate(val) {
    if (!val) return '—';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

export default function SuperAdminCafesPage() {
    const [cafes, setCafes] = useState([]);
    const [query, setQuery] = useState('');
    const [status, setStatus] = useState('all');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    useEffect(() => {
        let active = true;
        const timer = setTimeout(async () => {
            try {
                const params = new URLSearchParams();
                if (query.trim()) params.set('q', query.trim());
                if (status !== 'all') params.set('status', status);
                const res = await fetch(`${API_URL}/api/superadmin/cafes?${params.toString()}`, {
                    credentials: 'include',
                });
                const data = await res.json().catch(() => ({}));
                if (!active) return;
                if (!res.ok) {
                    setError(data.message || 'Failed to load cafes');
                    return;
                }
                setError('');
                setCafes(Array.isArray(data.cafes) ? data.cafes : []);
            } catch {
                if (active) setError('Network error loading cafes');
            } finally {
                if (active) setLoading(false);
            }
        }, 120);

        return () => {
            active = false;
            clearTimeout(timer);
        };
    }, [query, status]);

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-dark">Registered Cafes</h1>
                    <p className="text-xs text-dark/60 mt-1">
                        View subscription health and perform audited support actions. Customer PII and payment secrets are never exposed.
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <input
                        type="search"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Search slug or name..."
                        className="px-3.5 py-2 rounded-xl border border-wood/20 bg-white text-sm focus:border-wood focus:outline-none"
                    />
                    <select
                        value={status}
                        onChange={(e) => setStatus(e.target.value)}
                        className="px-3.5 py-2 rounded-xl border border-wood/20 bg-white text-sm focus:border-wood focus:outline-none"
                    >
                        <option value="all">All Statuses</option>
                        <option value="active">Active</option>
                        <option value="trialing">Trialing</option>
                        <option value="past_due">Past Due</option>
                        <option value="suspended">Suspended</option>
                        <option value="canceled">Canceled</option>
                    </select>
                </div>
            </div>

            {error && (
                <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">
                    {error}
                </div>
            )}

            <div className="bg-white rounded-2xl border border-wood/15 shadow-sm overflow-x-auto">
                <table className="w-full text-left text-sm">
                    <thead className="bg-cream/60 text-xs uppercase tracking-wider text-dark/60 border-b border-wood/10">
                        <tr>
                            <th className="px-4 py-3">Cafe</th>
                            <th className="px-4 py-3">Plan</th>
                            <th className="px-4 py-3">Status</th>
                            <th className="px-4 py-3">Trial End</th>
                            <th className="px-4 py-3">Last Login</th>
                            <th className="px-4 py-3 text-right">Orders</th>
                            <th className="px-4 py-3 text-right">Action</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-wood/10">
                        {loading ? (
                            <tr>
                                <td colSpan={7} className="px-4 py-8 text-center text-dark/55">
                                    Loading cafes...
                                </td>
                            </tr>
                        ) : cafes.length === 0 ? (
                            <tr>
                                <td colSpan={7} className="px-4 py-8 text-center text-dark/55">
                                    No cafes match this filter.
                                </td>
                            </tr>
                        ) : (
                            cafes.map((c) => (
                                <tr key={c.slug} className="hover:bg-cream/30">
                                    <td className="px-4 py-3">
                                        <div className="font-semibold text-dark">{c.name}</div>
                                        <div className="text-xs font-mono text-wood">{c.slug}</div>
                                    </td>
                                    <td className="px-4 py-3 font-medium">{c.planCode}</td>
                                    <td className="px-4 py-3">
                                        <span className="inline-block px-2.5 py-0.5 rounded-full text-xs font-bold uppercase bg-cream border border-wood/15">
                                            {c.subscriptionStatus}
                                        </span>
                                    </td>
                                    <td className="px-4 py-3 text-xs text-dark/70">{formatShortDate(c.trialEndsAt)}</td>
                                    <td className="px-4 py-3 text-xs text-dark/70">{formatShortDate(c.lastLoginAt)}</td>
                                    <td className="px-4 py-3 text-right font-mono">{c.orderCount}</td>
                                    <td className="px-4 py-3 text-right">
                                        <Link
                                            href={`/superadmin/cafes/${encodeURIComponent(c.slug)}`}
                                            className="inline-block px-3 py-1.5 rounded-lg bg-wood text-cream text-xs font-semibold hover:opacity-90"
                                        >
                                            Manage
                                        </Link>
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
