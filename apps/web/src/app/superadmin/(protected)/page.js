'use client';

import { useCallback, useEffect, useState } from 'react';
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
    const [page, setPage] = useState(1);
    const [totalCount, setTotalCount] = useState(0);
    const [totalPages, setTotalPages] = useState(1);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    // Add cafe form state
    const [showAddForm, setShowAddForm] = useState(false);
    const [creating, setCreating] = useState(false);
    const [createError, setCreateError] = useState('');
    const [createdResult, setCreatedResult] = useState(null);
    const [copiedPw, setCopiedPw] = useState(false);
    const [newCafe, setNewCafe] = useState({
        cafeName: '',
        ownerName: '',
        email: '',
        phone: '',
        planCode: 'starter',
        billingMode: 'trial',
        trialDays: 14,
    });

    const loadCafes = useCallback(async ({ targetPage = page, q = query, st = status } = {}) => {
        try {
            const params = new URLSearchParams();
            if (q.trim()) params.set('q', q.trim());
            if (st !== 'all') params.set('status', st);
            params.set('page', String(targetPage));
            params.set('pageSize', '50');
            const res = await fetch(`${API_URL}/api/superadmin/cafes?${params.toString()}`, {
                credentials: 'include',
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Failed to load cafes');
                return;
            }
            setError('');
            setCafes(Array.isArray(data.cafes) ? data.cafes : []);
            setTotalCount(Number(data.totalCount ?? (data.cafes?.length || 0)));
            setTotalPages(Math.max(1, Number(data.totalPages || 1)));
        } catch {
            setError('Network error loading cafes');
        } finally {
            setLoading(false);
        }
    }, [page, query, status]);

    useEffect(() => {
        let active = true;
        const timer = setTimeout(() => {
            if (active) loadCafes({ targetPage: page, q: query, st: status });
        }, 120);
        return () => {
            active = false;
            clearTimeout(timer);
        };
    }, [loadCafes, page, query, status]);

    const handleCreateCafe = async (e) => {
        e.preventDefault();
        setCreating(true);
        setCreateError('');
        setCreatedResult(null);
        setCopiedPw(false);
        try {
            const res = await fetch(`${API_URL}/api/superadmin/cafes`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({
                    ...newCafe,
                    trialDays: Number(newCafe.trialDays) || 14,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setCreateError(data.message || 'Failed to create cafe');
                return;
            }
            setCreatedResult(data);
            setShowAddForm(false);
            setNewCafe({
                cafeName: '',
                ownerName: '',
                email: '',
                phone: '',
                planCode: 'starter',
                billingMode: 'trial',
                trialDays: 14,
            });
            setPage(1);
            await loadCafes({ targetPage: 1, q: '', st: 'all' });
        } catch {
            setCreateError('Network error creating cafe');
        } finally {
            setCreating(false);
        }
    };

    const handleCopyPassword = async (text) => {
        try {
            if (navigator?.clipboard?.writeText) {
                await navigator.clipboard.writeText(text);
                setCopiedPw(true);
                setTimeout(() => setCopiedPw(false), 2000);
            }
        } catch {
            // Ignore clipboard errors in restricted browsers
        }
    };

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-dark">
                        Registered Cafes <span className="text-sm font-mono text-dark/55">({totalCount})</span>
                    </h1>
                    <p className="text-xs text-dark/60 mt-1">
                        View subscription health, create workspaces, and perform audited support actions. Customer PII and payment secrets are never exposed.
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <input
                        type="search"
                        value={query}
                        onChange={(e) => {
                            setQuery(e.target.value);
                            setPage(1);
                        }}
                        placeholder="Search slug, name, email..."
                        className="px-3.5 py-2 rounded-xl border border-wood/20 bg-white text-sm focus:border-wood focus:outline-none"
                    />
                    <select
                        value={status}
                        onChange={(e) => {
                            setStatus(e.target.value);
                            setPage(1);
                        }}
                        className="px-3.5 py-2 rounded-xl border border-wood/20 bg-white text-sm focus:border-wood focus:outline-none"
                    >
                        <option value="all">All Statuses</option>
                        <option value="active">Active</option>
                        <option value="trialing">Trialing</option>
                        <option value="past_due">Past Due</option>
                        <option value="suspended">Suspended</option>
                        <option value="canceled">Canceled</option>
                    </select>
                    <button
                        type="button"
                        onClick={() => {
                            setShowAddForm((prev) => !prev);
                            setCreateError('');
                        }}
                        className="px-4 py-2 rounded-xl bg-wood text-cream text-sm font-bold hover:opacity-90"
                    >
                        {showAddForm ? 'Cancel' : '+ Add Cafe'}
                    </button>
                </div>
            </div>

            {createdResult?.temporaryPassword && (
                <div className="bg-amber-50 border border-amber-300 rounded-2xl p-5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-sm font-bold text-amber-950">
                            Workspace Created: {createdResult.cafe?.name} ({createdResult.cafe?.slug})
                        </h2>
                        <button
                            type="button"
                            onClick={() => setCreatedResult(null)}
                            className="text-xs font-semibold text-amber-900 underline"
                        >
                            Dismiss
                        </button>
                    </div>
                    <p className="text-xs text-amber-900">
                        One-time temporary owner password (valid {createdResult.expiresInHours || 72}h, required to change on first login — <strong>shown once only</strong>):
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                        <code className="px-3 py-1.5 rounded-lg bg-white border border-amber-300 font-mono text-sm font-bold text-dark select-all">
                            {createdResult.temporaryPassword}
                        </code>
                        <button
                            type="button"
                            onClick={() => handleCopyPassword(createdResult.temporaryPassword)}
                            className="px-3 py-1.5 rounded-lg bg-wood text-cream text-xs font-bold hover:opacity-90"
                        >
                            {copiedPw ? 'Copied!' : 'Copy Password'}
                        </button>
                    </div>
                    {createdResult.cafe?.slug && (
                        <p className="text-xs text-amber-900">
                            Cafe ID: <strong className="font-mono">{createdResult.cafe.slug}</strong> •{' '}
                            <Link
                                href={`/superadmin/cafes/${encodeURIComponent(createdResult.cafe.slug)}`}
                                className="underline font-semibold"
                            >
                                Open cafe details
                            </Link>
                        </p>
                    )}
                </div>
            )}

            {showAddForm && (
                <form
                    onSubmit={handleCreateCafe}
                    className="bg-white rounded-2xl border border-wood/15 p-6 shadow-sm space-y-4"
                >
                    <div>
                        <h2 className="text-lg font-bold text-dark">Add New Cafe Workspace</h2>
                        <p className="text-xs text-dark/60">
                            Creates cafe, owner account, and initial subscription atomically with a one-time random temporary password.
                        </p>
                    </div>
                    {createError && (
                        <div className="bg-red-50 border border-red-200 text-red-700 px-3.5 py-2.5 rounded-xl text-xs">
                            {createError}
                        </div>
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                        <div>
                            <label htmlFor="add-cafe-name" className="block text-xs font-semibold text-dark/75 mb-1">
                                Cafe Name
                            </label>
                            <input
                                id="add-cafe-name"
                                type="text"
                                required
                                maxLength={50}
                                value={newCafe.cafeName}
                                onChange={(e) => setNewCafe((p) => ({ ...p, cafeName: e.target.value }))}
                                placeholder="e.g. Chai Corner"
                                className="w-full px-3.5 py-2 rounded-xl border border-wood/20 bg-cream/20 text-sm focus:border-wood focus:outline-none"
                            />
                        </div>
                        <div>
                            <label htmlFor="add-owner-name" className="block text-xs font-semibold text-dark/75 mb-1">
                                Owner Name
                            </label>
                            <input
                                id="add-owner-name"
                                type="text"
                                required
                                maxLength={60}
                                value={newCafe.ownerName}
                                onChange={(e) => setNewCafe((p) => ({ ...p, ownerName: e.target.value }))}
                                placeholder="Owner full name"
                                className="w-full px-3.5 py-2 rounded-xl border border-wood/20 bg-cream/20 text-sm focus:border-wood focus:outline-none"
                            />
                        </div>
                        <div>
                            <label htmlFor="add-owner-email" className="block text-xs font-semibold text-dark/75 mb-1">
                                Owner Email
                            </label>
                            <input
                                id="add-owner-email"
                                type="email"
                                required
                                maxLength={160}
                                value={newCafe.email}
                                onChange={(e) => setNewCafe((p) => ({ ...p, email: e.target.value }))}
                                placeholder="owner@cafe.com"
                                className="w-full px-3.5 py-2 rounded-xl border border-wood/20 bg-cream/20 text-sm focus:border-wood focus:outline-none"
                            />
                        </div>
                        <div>
                            <label htmlFor="add-owner-phone" className="block text-xs font-semibold text-dark/75 mb-1">
                                Phone Number
                            </label>
                            <input
                                id="add-owner-phone"
                                type="tel"
                                required
                                maxLength={24}
                                value={newCafe.phone}
                                onChange={(e) => setNewCafe((p) => ({ ...p, phone: e.target.value }))}
                                placeholder="+91 9876543210"
                                className="w-full px-3.5 py-2 rounded-xl border border-wood/20 bg-cream/20 text-sm focus:border-wood focus:outline-none"
                            />
                        </div>
                        <div>
                            <label htmlFor="add-cafe-plan" className="block text-xs font-semibold text-dark/75 mb-1">
                                Plan
                            </label>
                            <select
                                id="add-cafe-plan"
                                value={newCafe.planCode}
                                onChange={(e) => setNewCafe((p) => ({ ...p, planCode: e.target.value }))}
                                className="w-full px-3.5 py-2 rounded-xl border border-wood/20 bg-white text-sm focus:border-wood focus:outline-none"
                            >
                                <option value="starter">Starter (₹499/mo)</option>
                                <option value="growth">Growth (₹999/mo)</option>
                                <option value="legacy">Legacy (Grandfathered)</option>
                            </select>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <div>
                                <label htmlFor="add-cafe-mode" className="block text-xs font-semibold text-dark/75 mb-1">
                                    Mode
                                </label>
                                <select
                                    id="add-cafe-mode"
                                    value={newCafe.planCode === 'legacy' ? 'active' : newCafe.billingMode}
                                    disabled={newCafe.planCode === 'legacy'}
                                    onChange={(e) => setNewCafe((p) => ({ ...p, billingMode: e.target.value }))}
                                    className="w-full px-2.5 py-2 rounded-xl border border-wood/20 bg-white text-sm focus:border-wood focus:outline-none"
                                >
                                    <option value="trial">Trial</option>
                                    <option value="active">Active</option>
                                </select>
                            </div>
                            {newCafe.billingMode === 'trial' && newCafe.planCode !== 'legacy' && (
                                <div>
                                    <label htmlFor="add-cafe-days" className="block text-xs font-semibold text-dark/75 mb-1">
                                        Trial Days
                                    </label>
                                    <input
                                        id="add-cafe-days"
                                        type="number"
                                        min={1}
                                        max={90}
                                        value={newCafe.trialDays}
                                        onChange={(e) => setNewCafe((p) => ({ ...p, trialDays: e.target.value }))}
                                        className="w-full px-2.5 py-2 rounded-xl border border-wood/20 bg-cream/20 text-sm focus:border-wood focus:outline-none"
                                    />
                                </div>
                            )}
                        </div>
                    </div>
                    <div className="flex justify-end gap-2">
                        <button
                            type="submit"
                            disabled={creating}
                            className="px-5 py-2 rounded-xl bg-wood text-cream text-sm font-bold hover:opacity-90 disabled:opacity-50"
                        >
                            {creating ? 'Creating Cafe...' : 'Create Cafe & Generate Password'}
                        </button>
                    </div>
                </form>
            )}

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

            {totalPages > 1 && (
                <div className="flex items-center justify-between gap-4 text-xs text-dark/70">
                    <span>
                        Page <strong>{page}</strong> of <strong>{totalPages}</strong> ({totalCount} cafes total)
                    </span>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            disabled={page <= 1 || loading}
                            onClick={() => setPage((p) => Math.max(1, p - 1))}
                            className="px-3 py-1.5 rounded-lg border border-wood/20 bg-white font-semibold hover:bg-cream disabled:opacity-40"
                        >
                            Previous
                        </button>
                        <button
                            type="button"
                            disabled={page >= totalPages || loading}
                            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                            className="px-3 py-1.5 rounded-lg border border-wood/20 bg-white font-semibold hover:bg-cream disabled:opacity-40"
                        >
                            Next
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
