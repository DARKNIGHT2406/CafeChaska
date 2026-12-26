'use client';

import { use, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { API_URL } from '@/config';

function formatDateTime(val) {
    if (!val) return '—';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
}

export default function SuperAdminCafeDetailPage({ params }) {
    const { slug } = use(params);
    const [detail, setDetail] = useState(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [trialDays, setTrialDays] = useState(14);
    const [selectedPlan, setSelectedPlan] = useState('');
    const [reauthPassword, setReauthPassword] = useState('');
    const [tempTtlHours, setTempTtlHours] = useState(24);
    const [issuedTempPassword, setIssuedTempPassword] = useState(null);
    const [copiedTempPw, setCopiedTempPw] = useState(false);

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
            setSelectedPlan(data?.cafe?.planCode || '');
        } catch {
            setError('Failed to connect to platform API');
        } finally {
            setLoading(false);
        }
    }, [slug]);

    useEffect(() => {
        let active = true;
        const init = async () => {
            try {
                const res = await fetch(`${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}`, {
                    credentials: 'include',
                });
                const data = await res.json().catch(() => ({}));
                if (!active) return;
                if (!res.ok) {
                    setError(data.message || 'Failed to load cafe details');
                    return;
                }
                setDetail(data);
                setSelectedPlan(data?.cafe?.planCode || '');
            } catch {
                if (active) setError('Failed to connect to platform API');
            } finally {
                if (active) setLoading(false);
            }
        };
        init();
        return () => { active = false; };
    }, [slug]);

    const runAction = async (payload) => {
        setBusy(true);
        setError('');
        setMessage('');
        try {
            const res = await fetch(`${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}/action`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify(payload),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Action failed');
                return;
            }
            if (payload.action === 'issue_temp_password' && data.temporaryPassword) {
                setIssuedTempPassword({
                    temporaryPassword: data.temporaryPassword,
                    expiresInHours: data.expiresInHours || 24,
                    username: data.username || 'owner',
                });
                setReauthPassword('');
                setCopiedTempPw(false);
            }
            setMessage(data.message || 'Action completed');
            await refreshDetail();
        } catch {
            setError('Failed to execute action');
        } finally {
            setBusy(false);
        }
    };

    const handleCopyTempPw = async (pw) => {
        try {
            if (navigator?.clipboard?.writeText) {
                await navigator.clipboard.writeText(pw);
                setCopiedTempPw(true);
                setTimeout(() => setCopiedTempPw(false), 2000);
            }
        } catch {
            // Ignore clipboard failures
        }
    };

    if (loading) {
        return <div className="py-12 text-center text-sm text-dark/60">Loading cafe record...</div>;
    }

    if (!detail?.cafe) {
        return (
            <div className="space-y-4">
                <Link href="/superadmin" className="text-xs font-bold text-wood hover:underline">
                    Back to Cafes
                </Link>
                <div className="bg-red-50 border border-red-200 text-red-700 p-4 rounded-xl text-sm">
                    {error || 'Cafe not found'}
                </div>
            </div>
        );
    }

    const { cafe, plans = [], cafeAuditLogs = [], platformAuditLogs = [] } = detail;

    return (
        <div className="space-y-6">
            <div className="flex items-center justify-between gap-4">
                <div>
                    <Link href="/superadmin" className="text-xs font-bold text-wood hover:underline">
                        &larr; All Cafes
                    </Link>
                    <h1 className="text-2xl font-bold text-dark mt-1">{cafe.name}</h1>
                    <p className="text-xs font-mono text-dark/60">Slug: {cafe.slug}</p>
                </div>
                <span className="px-3 py-1 rounded-full text-xs font-bold uppercase bg-white border border-wood/20">
                    {cafe.subscriptionStatus}
                </span>
            </div>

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

            <section className="grid grid-cols-2 md:grid-cols-4 gap-4 bg-white rounded-2xl border border-wood/15 p-5 shadow-sm text-sm">
                <div>
                    <p className="text-xs text-dark/50">Plan</p>
                    <p className="font-bold text-dark">{cafe.planName} ({cafe.planCode})</p>
                </div>
                <div>
                    <p className="text-xs text-dark/50">Trial Ends</p>
                    <p className="font-semibold">{formatDateTime(cafe.trialEndsAt)}</p>
                </div>
                <div>
                    <p className="text-xs text-dark/50">Last Login</p>
                    <p className="font-semibold">{formatDateTime(cafe.lastLoginAt)}</p>
                </div>
                <div>
                    <p className="text-xs text-dark/50">Orders / Active Staff</p>
                    <p className="font-semibold">{cafe.orderCount} orders / {cafe.activeUserCount} users</p>
                </div>
            </section>

            <section className="bg-white rounded-2xl border border-wood/15 p-6 shadow-sm space-y-4">
                <h2 className="text-lg font-bold text-dark">Support &amp; Billing Actions</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="flex items-center gap-2 border border-wood/15 rounded-xl p-3">
                        <input
                            type="number"
                            min={1}
                            max={90}
                            value={trialDays}
                            onChange={(e) => setTrialDays(Number(e.target.value) || 14)}
                            className="w-20 px-3 py-2 rounded-lg border border-wood/20 text-sm"
                        />
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => runAction({ action: 'extend_trial', days: trialDays })}
                            className="flex-1 bg-wood text-cream py-2 px-3 rounded-lg text-xs font-bold hover:opacity-90 disabled:opacity-50"
                        >
                            Extend Trial (days)
                        </button>
                    </div>

                    <div className="flex items-center gap-2 border border-wood/15 rounded-xl p-3">
                        <select
                            value={selectedPlan}
                            onChange={(e) => setSelectedPlan(e.target.value)}
                            className="flex-1 px-3 py-2 rounded-lg border border-wood/20 text-sm bg-white"
                        >
                            {plans.map((p) => (
                                <option key={p.code} value={p.code}>
                                    {p.name} (₹{p.priceInrMonthly}/mo)
                                </option>
                            ))}
                        </select>
                        <button
                            type="button"
                            disabled={busy || !selectedPlan}
                            onClick={() => runAction({ action: 'change_plan', planCode: selectedPlan })}
                            className="bg-wood text-cream py-2 px-3 rounded-lg text-xs font-bold hover:opacity-90 disabled:opacity-50"
                        >
                            Change Plan
                        </button>
                    </div>
                </div>

                <div className="flex flex-wrap gap-3 pt-2">
                    {cafe.subscriptionStatus === 'suspended' ? (
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => runAction({ action: 'unsuspend' })}
                            className="px-4 py-2 rounded-xl bg-green-700 text-white text-xs font-bold hover:opacity-90 disabled:opacity-50"
                        >
                            Unsuspend Cafe
                        </button>
                    ) : (
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => runAction({ action: 'suspend', reason: 'Manual super-admin suspension' })}
                            className="px-4 py-2 rounded-xl bg-red-700 text-white text-xs font-bold hover:opacity-90 disabled:opacity-50"
                        >
                            Suspend Cafe (Read-Only)
                        </button>
                    )}

                    <button
                        type="button"
                        disabled={busy}
                        onClick={() => runAction({ action: 'generate_reset_link' })}
                        className="px-4 py-2 rounded-xl border border-wood/30 text-wood text-xs font-bold hover:bg-cream disabled:opacity-50"
                    >
                        Email Owner Password Reset Link
                    </button>
                </div>
            </section>

            <section className="bg-white rounded-2xl border border-wood/15 p-6 shadow-sm space-y-4">
                <div>
                    <h2 className="text-lg font-bold text-dark">Account Recovery Fallback (When Email Fails)</h2>
                    <p className="text-xs text-dark/60 mt-0.5">
                        Re-authenticate with your super-admin password to issue a one-time expiring temporary owner password. This immediately logs out all old owner sessions and forces a password change on login.
                    </p>
                </div>

                {issuedTempPassword?.temporaryPassword && (
                    <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-bold text-amber-950">
                                Temporary Password for {cafe.slug} ({issuedTempPassword.username}) — Shown Once Only
                            </p>
                            <button
                                type="button"
                                onClick={() => setIssuedTempPassword(null)}
                                className="text-xs underline text-amber-900"
                            >
                                Clear
                            </button>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            <code className="px-3 py-1.5 rounded-lg bg-white border border-amber-300 font-mono text-sm font-bold text-dark select-all">
                                {issuedTempPassword.temporaryPassword}
                            </code>
                            <button
                                type="button"
                                onClick={() => handleCopyTempPw(issuedTempPassword.temporaryPassword)}
                                className="px-3 py-1.5 rounded-lg bg-wood text-cream text-xs font-bold hover:opacity-90"
                            >
                                {copiedTempPw ? 'Copied!' : 'Copy'}
                            </button>
                        </div>
                        <p className="text-[11px] text-amber-900">
                            Expires in {issuedTempPassword.expiresInHours} hours. Prior sessions revoked; owner must set a new password upon sign-in.
                        </p>
                    </div>
                )}

                <form
                    onSubmit={(e) => {
                        e.preventDefault();
                        runAction({
                            action: 'issue_temp_password',
                            adminPassword: reauthPassword,
                            ttlHours: Number(tempTtlHours) || 24,
                        });
                    }}
                    className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end"
                >
                    <div>
                        <label htmlFor="superadmin-reauth-pw" className="block text-xs font-semibold text-dark/75 mb-1">
                            Your Super-Admin Password (Required)
                        </label>
                        <input
                            id="superadmin-reauth-pw"
                            type="password"
                            required
                            value={reauthPassword}
                            onChange={(e) => setReauthPassword(e.target.value)}
                            placeholder="Enter current platform password"
                            className="w-full px-3 py-2 rounded-xl border border-wood/20 text-sm focus:border-wood focus:outline-none"
                        />
                    </div>
                    <div>
                        <label htmlFor="temp-pw-ttl" className="block text-xs font-semibold text-dark/75 mb-1">
                            Expiry Window
                        </label>
                        <select
                            id="temp-pw-ttl"
                            value={tempTtlHours}
                            onChange={(e) => setTempTtlHours(Number(e.target.value))}
                            className="w-full px-3 py-2 rounded-xl border border-wood/20 bg-white text-sm focus:border-wood focus:outline-none"
                        >
                            <option value={6}>6 hours</option>
                            <option value={24}>24 hours</option>
                            <option value={48}>48 hours</option>
                            <option value={72}>72 hours</option>
                        </select>
                    </div>
                    <button
                        type="submit"
                        disabled={busy || !reauthPassword}
                        className="px-4 py-2 rounded-xl bg-dark text-white text-xs font-bold hover:bg-wood transition-colors disabled:opacity-50"
                    >
                        {busy ? 'Issuing...' : 'Issue Expiring Temp Password'}
                    </button>
                </form>
            </section>

            <section className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="bg-white rounded-2xl border border-wood/15 p-5 shadow-sm">
                    <h2 className="text-base font-bold text-dark mb-3">Platform Audit Log</h2>
                    <div className="space-y-2 max-h-72 overflow-y-auto text-xs">
                        {platformAuditLogs.length === 0 ? (
                            <p className="text-dark/50">No platform actions logged for this cafe.</p>
                        ) : (
                            platformAuditLogs.map((l) => (
                                <div key={l.id} className="border-b border-wood/10 pb-2">
                                    <div className="font-semibold text-dark">{l.action}</div>
                                    <div className="text-dark/60">
                                        {l.adminEmail} • {formatDateTime(l.createdAt)} {l.details ? `• ${l.details}` : ''}
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                </div>

                <div className="bg-white rounded-2xl border border-wood/15 p-5 shadow-sm">
                    <h2 className="text-base font-bold text-dark mb-3">Recent Cafe Audit Log</h2>
                    <div className="space-y-2 max-h-72 overflow-y-auto text-xs">
                        {cafeAuditLogs.length === 0 ? (
                            <p className="text-dark/50">No cafe audit entries found.</p>
                        ) : (
                            cafeAuditLogs.map((l) => (
                                <div key={l.id} className="border-b border-wood/10 pb-2">
                                    <div className="font-semibold text-dark">{l.action}</div>
                                    <div className="text-dark/60">
                                        {l.actorName || l.actorRole} • {formatDateTime(l.createdAt)}{' '}
                                        {l.details ? `• ${l.details}` : ''}
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                </div>
            </section>
        </div>
    );
}
