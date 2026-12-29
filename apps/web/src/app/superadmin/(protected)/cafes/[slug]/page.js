'use client';

import { use, useCallback, useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { API_URL } from '@/config';
import CafeEmployeesTab from '@/components/superadmin/CafeEmployeesTab';
import CafeLogsTab from '@/components/superadmin/CafeLogsTab';
import CafeSubscriptionTab from '@/components/superadmin/CafeSubscriptionTab';

const TABS = [
    { id: 'dashboard', label: 'Cafe Dashboard' },
    { id: 'employees', label: 'Emp Management' },
    { id: 'logs', label: 'Update Logs' },
    { id: 'subscription', label: 'Subscription Management' },
    { id: 'payments', label: 'Payment Management' },
    { id: 'reports', label: 'Report Section' },
];

function formatDateTime(val) {
    if (!val) return '—';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
}

export default function SuperAdminCafeDetailPage({ params }) {
    const { slug } = use(params);
    const [activeTab, setActiveTab] = useState('dashboard');
    const [detail, setDetail] = useState(null);
    const [loading, setLoading] = useState(true);
    const [savingProfile, setSavingProfile] = useState(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');

    const [profileForm, setProfileForm] = useState({
        name: '',
        logoUrl: '',
        address: '',
        ownerEmail: '',
        ownerPhone: '',
        reason: '',
    });

    const syncProfileForm = (cafe) => {
        if (!cafe) return;
        setProfileForm({
            name: cafe.name || '',
            logoUrl: cafe.logoUrl || '',
            address: cafe.address || '',
            ownerEmail: cafe.ownerEmail || '',
            ownerPhone: cafe.ownerPhone || '',
            reason: '',
        });
    };

    const refreshDetail = useCallback(async () => {
        try {
            const res = await fetch(`${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}`, {
                credentials: 'include',
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Failed to load cafe details');
                return;
            }
            setDetail(data);
            syncProfileForm(data.cafe);
        } catch {
            setError('Failed to connect to platform API');
        } finally {
            setLoading(false);
        }
    }, [slug]);

    useEffect(() => {
        let active = true;
        fetch(`${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}`, {
            credentials: 'include',
        })
            .then(async (res) => ({ ok: res.ok, data: await res.json().catch(() => ({})) }))
            .then(({ ok, data }) => {
                if (!active) return;
                if (!ok) {
                    setError(data.message || 'Failed to load cafe details');
                    return;
                }
                setDetail(data);
                syncProfileForm(data.cafe);
            })
            .catch(() => {
                if (active) setError('Failed to connect to platform API');
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => {
            active = false;
        };
    }, [slug]);

    const handleNotify = useCallback(({ error: nextErr, message: nextMsg }) => {
        if (nextErr !== undefined) setError(nextErr);
        if (nextMsg !== undefined) setMessage(nextMsg);
    }, []);

    const handleSaveMetadata = async (e) => {
        e.preventDefault();
        setSavingProfile(true);
        setError('');
        setMessage('');
        try {
            const res = await fetch(`${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({
                    name: profileForm.name,
                    logoUrl: profileForm.logoUrl.trim() ? profileForm.logoUrl.trim() : null,
                    address: profileForm.address,
                    ownerEmail: profileForm.ownerEmail,
                    ownerPhone: profileForm.ownerPhone,
                    reason: profileForm.reason.trim(),
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Failed to update cafe metadata');
                return;
            }
            setMessage(data.message || 'Cafe profile updated');
            await refreshDetail();
        } catch {
            setError('Network error saving cafe profile');
        } finally {
            setSavingProfile(false);
        }
    };

    if (loading) {
        return <div className="py-12 text-center text-sm text-dark/60">Loading cafe record...</div>;
    }

    if (!detail?.cafe) {
        return (
            <div className="space-y-4">
                <Link href="/superadmin/cafes" className="text-xs font-bold text-wood hover:underline">
                    Back to Cafes
                </Link>
                <div className="bg-red-50 border border-red-200 text-red-700 p-4 rounded-xl text-sm">
                    {error || 'Cafe not found'}
                </div>
            </div>
        );
    }

    const { cafe, metrics = {}, plans = [], cafeAuditLogs = [] } = detail;

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                    {cafe.logoUrl && (
                        <Image
                            src={cafe.logoUrl}
                            alt={`${cafe.name} logo`}
                            width={48}
                            height={48}
                            unoptimized
                            className="w-12 h-12 rounded-xl object-cover border border-wood/20 bg-white"
                        />
                    )}
                    <div>
                        <Link href="/superadmin/cafes" className="text-xs font-bold text-wood hover:underline">
                            &larr; All Cafes
                        </Link>
                        <h1 className="text-2xl font-bold text-dark mt-0.5">{cafe.name}</h1>
                        <p className="text-xs font-mono text-dark/60">
                            Slug: {cafe.slug} • QR: {cafe.tableCount ?? 0} / {cafe.effectiveQrLimit ?? 20}
                        </p>
                    </div>
                </div>
                <span
                    className={`px-3 py-1 rounded-full text-xs font-bold uppercase border ${
                        cafe.subscriptionStatus === 'suspended'
                            ? 'bg-red-50 border-red-200 text-red-700'
                            : 'bg-white border-wood/20 text-dark'
                    }`}
                >
                    {cafe.subscriptionStatus}
                </span>
            </div>

            <nav aria-label="Cafe detail sections" className="bg-white rounded-2xl border border-wood/15 p-1.5 shadow-sm flex flex-wrap gap-1">
                {TABS.map((t) => {
                    const active = activeTab === t.id;
                    return (
                        <button
                            key={t.id}
                            type="button"
                            onClick={() => setActiveTab(t.id)}
                            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-colors ${
                                active
                                    ? 'bg-wood text-cream shadow-sm'
                                    : 'text-dark/70 hover:bg-cream/60 hover:text-dark'
                            }`}
                        >
                            {t.label}
                        </button>
                    );
                })}
            </nav>

            {error && (
                <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">
                    {error}
                </div>
            )}
            {message && (
                <div className="bg-green-50 border border-green-200 text-green-800 px-4 py-3 rounded-xl text-sm">
                    {message}
                </div>
            )}

            {activeTab === 'dashboard' && (
                <div className="space-y-6">
                    <section className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
                        <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                            <p className="text-[11px] text-dark/55">Paid Revenue (IST)</p>
                            <p className="text-lg font-bold text-dark mt-1">
                                ₹{Number(metrics.paidRevenueInr || 0).toLocaleString('en-IN')}
                            </p>
                        </div>
                        <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                            <p className="text-[11px] text-dark/55">Total Orders</p>
                            <p className="text-lg font-bold text-dark mt-1">{metrics.totalOrders ?? cafe.orderCount ?? 0}</p>
                        </div>
                        <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                            <p className="text-[11px] text-dark/55">Orders Today (IST)</p>
                            <p className="text-lg font-bold text-dark mt-1">{metrics.ordersTodayIst ?? 0}</p>
                        </div>
                        <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                            <p className="text-[11px] text-dark/55">QR Tables / Quota</p>
                            <p className="text-lg font-bold text-dark mt-1">
                                {cafe.tableCount ?? 0} / {cafe.effectiveQrLimit ?? 20}
                            </p>
                        </div>
                        <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                            <p className="text-[11px] text-dark/55">Active / Total Staff</p>
                            <p className="text-lg font-bold text-dark mt-1">
                                {cafe.activeUserCount ?? 0} / {cafe.staffCount ?? cafe.activeUserCount ?? 0}
                            </p>
                        </div>
                        <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                            <p className="text-[11px] text-dark/55">Last Order (IST)</p>
                            <p className="text-xs font-semibold text-dark mt-1">{formatDateTime(metrics.lastOrderAt)}</p>
                        </div>
                    </section>

                    <form
                        onSubmit={handleSaveMetadata}
                        className="bg-white rounded-2xl border border-wood/15 p-6 shadow-sm space-y-4"
                    >
                        <div>
                            <h2 className="text-lg font-bold text-dark">Edit Cafe Profile</h2>
                            <p className="text-xs text-dark/60">
                                Immutable Slug: <code className="font-mono">{cafe.slug}</code>. Every change requires an audit reason.
                            </p>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div>
                                <label htmlFor="edit-cafe-name" className="block text-xs font-semibold text-dark/75 mb-1">
                                    Cafe Display Name
                                </label>
                                <input
                                    id="edit-cafe-name"
                                    type="text"
                                    required
                                    maxLength={50}
                                    value={profileForm.name}
                                    onChange={(e) => setProfileForm((p) => ({ ...p, name: e.target.value }))}
                                    className="w-full px-3 py-2 rounded-lg border border-wood/20 text-sm"
                                />
                            </div>
                            <div>
                                <label htmlFor="edit-cafe-logo" className="block text-xs font-semibold text-dark/75 mb-1">
                                    Logo URL (HTTPS or base64 data URL, blank to clear)
                                </label>
                                <input
                                    id="edit-cafe-logo"
                                    type="text"
                                    value={profileForm.logoUrl}
                                    onChange={(e) => setProfileForm((p) => ({ ...p, logoUrl: e.target.value }))}
                                    placeholder="https://..."
                                    className="w-full px-3 py-2 rounded-lg border border-wood/20 text-sm"
                                />
                            </div>
                            <div>
                                <label htmlFor="edit-cafe-email" className="block text-xs font-semibold text-dark/75 mb-1">
                                    Cafe Contact Email{' '}
                                    <span className={cafe.ownerEmailVerified ? 'text-emerald-700' : 'text-dark/50'}>
                                        ({cafe.ownerEmailVerified ? 'verified' : 'unverified'})
                                    </span>
                                </label>
                                <input
                                    id="edit-cafe-email"
                                    type="email"
                                    value={profileForm.ownerEmail}
                                    onChange={(e) => setProfileForm((p) => ({ ...p, ownerEmail: e.target.value }))}
                                    className="w-full px-3 py-2 rounded-lg border border-wood/20 text-sm"
                                />
                                <p className="text-[11px] text-dark/55 mt-1">
                                    Changing contact email clears verification status until re-verified.
                                </p>
                            </div>
                            <div>
                                <label htmlFor="edit-cafe-phone" className="block text-xs font-semibold text-dark/75 mb-1">
                                    Cafe Contact Phone
                                </label>
                                <input
                                    id="edit-cafe-phone"
                                    type="text"
                                    value={profileForm.ownerPhone}
                                    onChange={(e) => setProfileForm((p) => ({ ...p, ownerPhone: e.target.value }))}
                                    className="w-full px-3 py-2 rounded-lg border border-wood/20 text-sm"
                                />
                            </div>
                            <div className="sm:col-span-2">
                                <label htmlFor="edit-cafe-address" className="block text-xs font-semibold text-dark/75 mb-1">
                                    Cafe Address
                                </label>
                                <input
                                    id="edit-cafe-address"
                                    type="text"
                                    maxLength={160}
                                    value={profileForm.address}
                                    onChange={(e) => setProfileForm((p) => ({ ...p, address: e.target.value }))}
                                    className="w-full px-3 py-2 rounded-lg border border-wood/20 text-sm"
                                />
                            </div>
                            <div className="sm:col-span-2">
                                <label htmlFor="edit-cafe-reason" className="block text-xs font-semibold text-dark/75 mb-1">
                                    Mandatory Audit Reason
                                </label>
                                <input
                                    id="edit-cafe-reason"
                                    type="text"
                                    required
                                    minLength={3}
                                    maxLength={200}
                                    value={profileForm.reason}
                                    onChange={(e) => setProfileForm((p) => ({ ...p, reason: e.target.value }))}
                                    placeholder="e.g. Updated cafe contact per owner request"
                                    className="w-full px-3 py-2 rounded-lg border border-wood/20 text-sm"
                                />
                            </div>
                        </div>

                        <button
                            type="submit"
                            disabled={savingProfile || profileForm.reason.trim().length < 3}
                            className="px-5 py-2.5 rounded-xl bg-wood text-cream text-xs font-bold hover:opacity-90 disabled:opacity-50"
                        >
                            {savingProfile ? 'Saving...' : 'Save Cafe Profile'}
                        </button>
                    </form>
                </div>
            )}

            {activeTab === 'employees' && (
                <CafeEmployeesTab
                    cafe={cafe}
                    slug={slug}
                    onNotify={handleNotify}
                    onRefreshDetail={refreshDetail}
                />
            )}

            {activeTab === 'logs' && (
                <CafeLogsTab slug={slug} cafeAuditLogs={cafeAuditLogs} />
            )}

            {activeTab === 'subscription' && (
                <CafeSubscriptionTab
                    cafe={cafe}
                    plans={plans}
                    slug={slug}
                    onNotify={handleNotify}
                    onRefreshDetail={refreshDetail}
                />
            )}

            {activeTab === 'payments' && (
                <section className="bg-white rounded-2xl border border-wood/15 p-8 shadow-sm text-center space-y-2">
                    <span className="inline-block text-[11px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-cream border border-wood/20 text-wood">
                        Coming in Phase 2
                    </span>
                    <h2 className="text-lg font-bold text-dark">Payment Management</h2>
                    <p className="text-sm text-dark/65 max-w-lg mx-auto">
                        Razorpay subscription invoices, settlement sync, and billing payout history will appear here in Phase 2.
                    </p>
                </section>
            )}

            {activeTab === 'reports' && (
                <section className="bg-white rounded-2xl border border-wood/15 p-8 shadow-sm text-center space-y-2">
                    <span className="inline-block text-[11px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-cream border border-wood/20 text-wood">
                        Coming in Phase 2
                    </span>
                    <h2 className="text-lg font-bold text-dark">Report Section</h2>
                    <p className="text-sm text-dark/65 max-w-lg mx-auto">
                        Scheduled CSV &amp; PDF reports for orders, GST summaries, and QR table utilization will appear here in Phase 2.
                    </p>
                </section>
            )}
        </div>
    );
}
