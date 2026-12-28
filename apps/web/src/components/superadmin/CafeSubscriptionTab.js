'use client';

import { useState } from 'react';
import { API_URL } from '@/config';

function formatDateTime(val) {
    if (!val) return '—';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
}

export default function CafeSubscriptionTab({ cafe, plans = [], slug, onNotify, onRefreshDetail }) {
    const [busy, setBusy] = useState(false);

    // QR Quota form state
    const [baseQrLimit, setBaseQrLimit] = useState(cafe.baseQrLimit ?? 20);
    const [extraQrQuota, setExtraQrQuota] = useState(cafe.extraQrQuota ?? 0);
    const [quotaReason, setQuotaReason] = useState('');

    // Trial / Plan forms
    const [trialDays, setTrialDays] = useState(14);
    const [trialReason, setTrialReason] = useState('');
    const [selectedPlan, setSelectedPlan] = useState(cafe.planCode || '');
    const [planReason, setPlanReason] = useState('');

    // Suspend / Reactivate modal state
    const [suspendAction, setSuspendAction] = useState(null); // 'suspend' | 'reactivate' | null
    const [suspendReason, setSuspendReason] = useState('');

    const runSubscriptionPatch = async (payload) => {
        setBusy(true);
        onNotify({ error: '', message: '' });
        try {
            const res = await fetch(`${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}/subscription`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify(payload),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                onNotify({ error: data.message || 'Update failed' });
                return false;
            }
            onNotify({ message: data.message || 'Updated cleanly' });
            await onRefreshDetail();
            return true;
        } catch {
            onNotify({ error: 'Network error updating subscription' });
            return false;
        } finally {
            setBusy(false);
        }
    };

    const usedTables = Number(cafe.tableCount || 0);
    const effectiveLimit = Number(cafe.effectiveQrLimit || 20);
    const usagePct = effectiveLimit > 0 ? Math.min(100, Math.round((usedTables / effectiveLimit) * 100)) : 100;
    const isOverLegacy = usedTables > effectiveLimit;

    return (
        <div className="space-y-6">
            <section className="bg-white rounded-2xl border border-wood/15 p-6 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <h2 className="text-lg font-bold text-dark">QR Table Quota Manager</h2>
                        <p className="text-xs text-dark/60">
                            Every cafe starts with Base {cafe.baseQrLimit ?? 20} QR tables. Existing cafes above 20 keep existing tables; only new table creation enforces Base + Extra.
                        </p>
                    </div>
                    <span className="px-3 py-1 rounded-full text-xs font-bold bg-cream border border-wood/20 text-dark">
                        Used: {usedTables} / {effectiveLimit} tables
                    </span>
                </div>

                <div>
                    <div className="h-2.5 w-full rounded-full bg-cream overflow-hidden border border-wood/15">
                        <div
                            className={`h-full transition-all ${
                                usedTables >= effectiveLimit ? 'bg-amber-600' : 'bg-wood'
                            }`}
                            style={{ width: `${usagePct}%` }}
                        />
                    </div>
                    {isOverLegacy && (
                        <p className="text-xs text-amber-800 mt-1.5">
                            Grandfathered cafe: has {usedTables} existing tables against {effectiveLimit} quota. Existing QR codes keep working; new table creation is blocked until extra quota is added.
                        </p>
                    )}
                </div>

                <form
                    onSubmit={async (e) => {
                        e.preventDefault();
                        const ok = await runSubscriptionPatch({
                            action: 'update_qr_quota',
                            baseQrLimit: Number(baseQrLimit),
                            extraQrQuota: Number(extraQrQuota),
                            reason: quotaReason.trim(),
                        });
                        if (ok) setQuotaReason('');
                    }}
                    className="space-y-3 pt-2"
                >
                    <div className="flex flex-wrap gap-2">
                        <button
                            type="button"
                            onClick={() => {
                                setExtraQrQuota((v) => Number(v) + 10);
                                if (!quotaReason) setQuotaReason('Added +10 extra QR add-on tables');
                            }}
                            className="px-3 py-1.5 rounded-lg border border-wood/30 text-xs font-bold text-wood hover:bg-cream"
                        >
                            +10 Extra QR
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setExtraQrQuota((v) => Number(v) + 25);
                                if (!quotaReason) setQuotaReason('Added +25 extra QR add-on tables');
                            }}
                            className="px-3 py-1.5 rounded-lg border border-wood/30 text-xs font-bold text-wood hover:bg-cream"
                        >
                            +25 Extra QR
                        </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                            <label htmlFor="base-qr-input" className="block text-xs font-semibold text-dark/75 mb-1">
                                Base QR Limit (Default 20)
                            </label>
                            <input
                                id="base-qr-input"
                                type="number"
                                min={1}
                                max={1000}
                                value={baseQrLimit}
                                onChange={(e) => setBaseQrLimit(Number(e.target.value) || 20)}
                                className="w-full px-3 py-2 rounded-lg border border-wood/20 text-sm"
                            />
                        </div>
                        <div>
                            <label htmlFor="extra-qr-input" className="block text-xs font-semibold text-dark/75 mb-1">
                                Extra QR Add-on Quota
                            </label>
                            <input
                                id="extra-qr-input"
                                type="number"
                                min={0}
                                max={10000}
                                value={extraQrQuota}
                                onChange={(e) => setExtraQrQuota(Math.max(0, Number(e.target.value) || 0))}
                                className="w-full px-3 py-2 rounded-lg border border-wood/20 text-sm"
                            />
                        </div>
                        <div>
                            <label htmlFor="qr-reason-input" className="block text-xs font-semibold text-dark/75 mb-1">
                                Mandatory Audit Reason
                            </label>
                            <input
                                id="qr-reason-input"
                                type="text"
                                required
                                minLength={3}
                                value={quotaReason}
                                onChange={(e) => setQuotaReason(e.target.value)}
                                placeholder="e.g. Approved 10-table add-on"
                                className="w-full px-3 py-2 rounded-lg border border-wood/20 text-sm"
                            />
                        </div>
                    </div>

                    <button
                        type="submit"
                        disabled={busy || !cafe.quotaSchemaReady || quotaReason.trim().length < 3}
                        className="px-4 py-2 rounded-xl bg-wood text-cream text-xs font-bold hover:opacity-90 disabled:opacity-50"
                    >
                        {cafe.quotaSchemaReady ? 'Save QR Quota' : 'Migration 015 Pending'}
                    </button>
                </form>
            </section>

            <section className="bg-white rounded-2xl border border-wood/15 p-6 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h2 className="text-lg font-bold text-dark">Plan, Trial &amp; Service Status</h2>
                        <p className="text-xs text-dark/60">
                            Current Plan: <strong>{cafe.planName} ({cafe.planCode})</strong> • Status:{' '}
                            <strong className="uppercase">{cafe.subscriptionStatus}</strong> • Trial Ends:{' '}
                            {formatDateTime(cafe.trialEndsAt)}
                        </p>
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <form
                        onSubmit={async (e) => {
                            e.preventDefault();
                            const ok = await runSubscriptionPatch({
                                action: 'extend_trial',
                                days: Number(trialDays),
                                reason: trialReason.trim(),
                            });
                            if (ok) setTrialReason('');
                        }}
                        className="border border-wood/15 rounded-xl p-4 space-y-2.5"
                    >
                        <div className="text-xs font-bold text-dark">Extend Trial</div>
                        <div className="flex gap-2">
                            <input
                                type="number"
                                min={1}
                                max={90}
                                value={trialDays}
                                onChange={(e) => setTrialDays(Number(e.target.value) || 14)}
                                className="w-24 px-3 py-2 rounded-lg border border-wood/20 text-sm"
                            />
                            <input
                                type="text"
                                required
                                minLength={3}
                                value={trialReason}
                                onChange={(e) => setTrialReason(e.target.value)}
                                placeholder="Reason (min 3 chars)"
                                className="flex-1 px-3 py-2 rounded-lg border border-wood/20 text-sm"
                            />
                        </div>
                        <button
                            type="submit"
                            disabled={busy || trialReason.trim().length < 3}
                            className="px-3 py-2 rounded-lg bg-wood text-cream text-xs font-bold disabled:opacity-50"
                        >
                            Extend Trial
                        </button>
                    </form>

                    <form
                        onSubmit={async (e) => {
                            e.preventDefault();
                            const ok = await runSubscriptionPatch({
                                action: 'change_plan',
                                planCode: selectedPlan,
                                reason: planReason.trim(),
                            });
                            if (ok) setPlanReason('');
                        }}
                        className="border border-wood/15 rounded-xl p-4 space-y-2.5"
                    >
                        <div className="text-xs font-bold text-dark">Change Plan</div>
                        <div className="flex gap-2">
                            <select
                                value={selectedPlan}
                                onChange={(e) => setSelectedPlan(e.target.value)}
                                className="w-40 px-3 py-2 rounded-lg border border-wood/20 text-sm bg-white"
                            >
                                {plans.map((p) => (
                                    <option key={p.code} value={p.code}>
                                        {p.name} (₹{p.priceInrMonthly})
                                    </option>
                                ))}
                            </select>
                            <input
                                type="text"
                                required
                                minLength={3}
                                value={planReason}
                                onChange={(e) => setPlanReason(e.target.value)}
                                placeholder="Reason (min 3 chars)"
                                className="flex-1 px-3 py-2 rounded-lg border border-wood/20 text-sm"
                            />
                        </div>
                        <button
                            type="submit"
                            disabled={busy || !selectedPlan || planReason.trim().length < 3}
                            className="px-3 py-2 rounded-lg bg-wood text-cream text-xs font-bold disabled:opacity-50"
                        >
                            Update Plan
                        </button>
                    </form>
                </div>

                <div className="pt-3 border-t border-wood/10">
                    {cafe.subscriptionStatus === 'suspended' ? (
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                                setSuspendAction('reactivate');
                                setSuspendReason('');
                            }}
                            className="px-4 py-2 rounded-xl bg-green-700 text-white text-xs font-bold hover:opacity-90 disabled:opacity-50"
                        >
                            Reactivate Cafe Service
                        </button>
                    ) : (
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                                setSuspendAction('suspend');
                                setSuspendReason('');
                            }}
                            className="px-4 py-2 rounded-xl bg-red-700 text-white text-xs font-bold hover:opacity-90 disabled:opacity-50"
                        >
                            Suspend Cafe Service (Read-Only)
                        </button>
                    )}
                </div>

                {suspendAction && (
                    <form
                        onSubmit={async (e) => {
                            e.preventDefault();
                            const ok = await runSubscriptionPatch({
                                action: suspendAction,
                                reason: suspendReason.trim(),
                            });
                            if (ok) {
                                setSuspendAction(null);
                                setSuspendReason('');
                            }
                        }}
                        className="rounded-xl border border-red-200 bg-red-50 p-4 space-y-3"
                    >
                        <div className="text-sm font-bold text-red-900">
                            {suspendAction === 'suspend'
                                ? `Confirm Suspension of ${cafe.name} (${cafe.slug})`
                                : `Confirm Reactivation of ${cafe.name} (${cafe.slug})`}
                        </div>
                        <p className="text-xs text-red-800">
                            {suspendAction === 'suspend'
                                ? 'Suspending blocks customer orders and admin writes cleanly while keeping all existing cafe data intact.'
                                : 'Reactivating restores normal ordering and dashboard writes.'}
                        </p>
                        <input
                            type="text"
                            required
                            minLength={3}
                            maxLength={200}
                            value={suspendReason}
                            onChange={(e) => setSuspendReason(e.target.value)}
                            placeholder="Mandatory audit reason (min 3 chars)"
                            className="w-full px-3 py-2 rounded-lg border border-red-300 bg-white text-sm"
                        />
                        <div className="flex gap-2">
                            <button
                                type="submit"
                                disabled={busy || suspendReason.trim().length < 3}
                                className="px-4 py-1.5 rounded-lg bg-red-700 text-white text-xs font-bold disabled:opacity-50"
                            >
                                Confirm {suspendAction === 'suspend' ? 'Suspend' : 'Reactivate'}
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setSuspendAction(null);
                                    setSuspendReason('');
                                }}
                                className="px-3 py-1.5 rounded-lg border border-red-300 text-xs font-semibold text-red-800"
                            >
                                Cancel
                            </button>
                        </div>
                    </form>
                )}
            </section>
        </div>
    );
}
