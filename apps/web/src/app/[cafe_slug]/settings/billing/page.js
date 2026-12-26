'use client';

import { use, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import BillingStatusBanner from '@/components/dashboard/BillingStatusBanner';
import SettingsNavTabs from '@/components/settings/SettingsNavTabs';
import { API_URL } from '@/config';
import { useCafe } from '@/context/CafeContext';
import { getAuthHeaders } from '@/lib/cafeAuth';
import { CreditCard, Download, ExternalLink, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';

function formatDate(value) {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        timeZone: 'Asia/Kolkata',
    });
}

function statusBadgeClass(status) {
    switch (status) {
        case 'active':
            return 'bg-green-100 text-green-800 border-green-200';
        case 'trialing':
            return 'bg-blue-100 text-blue-800 border-blue-200';
        case 'past_due':
            return 'bg-amber-100 text-amber-800 border-amber-200';
        case 'suspended':
            return 'bg-red-100 text-red-800 border-red-200';
        case 'canceled':
            return 'bg-gray-100 text-gray-700 border-gray-200';
        default:
            return 'bg-cream text-wood border-wood/20';
    }
}

export default function BillingSettingsPage({ params }) {
    const { cafe_slug } = use(params);
    const { billingEnabled: ctxBillingEnabled, entitlement: ctxEntitlement, isOwner, refreshCafe } = useCafe();
    const [loading, setLoading] = useState(true);
    const [statusData, setStatusData] = useState(null);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [pendingCheckout, setPendingCheckout] = useState(null);
    const [busyPlan, setBusyPlan] = useState('');
    const [canceling, setCanceling] = useState(false);

    const loadBilling = useCallback(async ({ showSpinner = true } = {}) => {
        if (showSpinner) setLoading(true);
        setError('');
        try {
            const res = await fetch(`${API_URL}/api/billing/status`, {
                headers: getAuthHeaders(),
                credentials: 'include',
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Failed to load billing status');
                return;
            }
            setStatusData(data);
        } catch {
            setError('Failed to connect to billing service');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        let active = true;
        const init = async () => {
            try {
                const res = await fetch(`${API_URL}/api/billing/status`, {
                    headers: getAuthHeaders(),
                    credentials: 'include',
                });
                const data = await res.json().catch(() => ({}));
                if (!active) return;
                if (!res.ok) {
                    setError(data.message || 'Failed to load billing status');
                    return;
                }
                setStatusData(data);
            } catch {
                if (active) setError('Failed to connect to billing service');
            } finally {
                if (active) setLoading(false);
            }
        };
        init();
        return () => { active = false; };
    }, []);

    const handleSubscribe = async (planCode) => {
        setBusyPlan(planCode);
        setError('');
        setMessage('');
        setPendingCheckout(null);
        try {
            const res = await fetch(`${API_URL}/api/billing/subscribe`, {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ planCode }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Unable to start subscription checkout');
                return;
            }
            let opened = null;
            if (data.checkoutUrl && typeof window !== 'undefined') {
                opened = window.open(data.checkoutUrl, '_blank', 'noopener,noreferrer');
                setPendingCheckout({
                    checkoutUrl: data.checkoutUrl,
                    planCode,
                    subscriptionId: data.subscriptionId || '',
                    popupBlocked: !opened,
                });
            }
            setMessage(
                data.checkoutUrl
                    ? opened
                        ? 'Razorpay checkout opened in a new tab. Complete payment there — your subscription activates automatically.'
                        : 'Checkout link created! Your browser blocked the popup tab, so click "Open Razorpay Checkout" below.'
                    : 'Subscription created without a hosted checkout URL. Refresh status or contact support.'
            );
            await Promise.all([loadBilling(), refreshCafe()]);
        } catch {
            setError('Failed to initiate subscription checkout');
        } finally {
            setBusyPlan('');
        }
    };

    const handleCancelAtPeriodEnd = async () => {
        setCanceling(true);
        setError('');
        setMessage('');
        try {
            const res = await fetch(`${API_URL}/api/billing/cancel`, {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({}),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Unable to cancel subscription');
                return;
            }
            setMessage(data.message || 'Subscription will cancel at the end of the current billing period.');
            await Promise.all([loadBilling(), refreshCafe()]);
        } catch {
            setError('Failed to cancel subscription');
        } finally {
            setCanceling(false);
        }
    };

    const billingEnabled = statusData?.billingEnabled ?? ctxBillingEnabled;
    const entitlement = statusData?.entitlement ?? ctxEntitlement;
    const subscription = statusData?.subscription || null;
    const plans = Array.isArray(statusData?.plans) ? statusData.plans : [];

    return (
        <div className="max-w-3xl mx-auto space-y-6">
            <header>
                <h1 className="text-3xl md:text-4xl font-bold text-wood">Settings</h1>
                <p className="text-dark/60 mt-1">
                    Manage your CafeChaska SaaS plan, renewal status, and full cafe data export.
                </p>
            </header>

            <SettingsNavTabs cafeSlug={cafe_slug} activeTab="billing" billingEnabled={billingEnabled} />

            <BillingStatusBanner
                cafeSlug={cafe_slug}
                entitlement={entitlement}
                billingEnabled={billingEnabled}
                isOwner={isOwner}
            />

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

            {pendingCheckout?.checkoutUrl && (
                <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="text-sm text-amber-950">
                        <p className="font-bold">Razorpay Checkout Ready ({pendingCheckout.planCode})</p>
                        <p className="text-xs text-amber-900/80">
                            {pendingCheckout.popupBlocked
                                ? 'Popup was blocked by your browser — use one of the buttons to complete payment.'
                                : 'If you closed the checkout tab, reopen it below.'}
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <a
                            href={pendingCheckout.checkoutUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-wood text-cream text-xs font-bold hover:opacity-90"
                        >
                            Open Razorpay Checkout <ExternalLink size={13} />
                        </a>
                        <a
                            href={pendingCheckout.checkoutUrl}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-wood/25 bg-white text-wood text-xs font-semibold hover:bg-cream"
                        >
                            Open in Current Tab
                        </a>
                    </div>
                </div>
            )}

            {loading ? (
                <div className="bg-white rounded-2xl border border-wood/10 p-6 animate-pulse space-y-3">
                    <div className="h-5 w-44 bg-cream rounded" />
                    <div className="h-4 w-72 bg-cream rounded" />
                </div>
            ) : !billingEnabled ? (
                <section className="bg-white rounded-2xl border border-wood/10 p-6 shadow-sm space-y-3">
                    <div className="flex items-center gap-2 text-wood font-bold text-lg">
                        <ShieldCheck size={20} />
                        <h2>Billing Not Enabled</h2>
                    </div>
                    <p className="text-sm text-dark/70">
                        Subscription billing is currently turned off on this environment (`BILLING_ENABLED=false`). All cafe features operate normally without billing gates.
                    </p>
                    <Link
                        href={`/${cafe_slug}/settings`}
                        className="inline-block text-xs font-bold text-wood hover:underline"
                    >
                        Back to General Settings
                    </Link>
                </section>
            ) : (
                <>
                    <section className="bg-white rounded-2xl border border-wood/10 p-6 shadow-sm space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div>
                                <p className="text-xs font-bold uppercase tracking-wider text-dark/50">Current Plan</p>
                                <h2 className="text-2xl font-bold text-dark mt-0.5">
                                    {plans.find((p) => p.code === subscription?.planCode)?.name ||
                                        (subscription?.planCode === 'legacy' || entitlement?.grandfathered
                                            ? 'Legacy Plan'
                                            : subscription?.planCode || 'Legacy Plan')}
                                </h2>
                            </div>
                            <span
                                className={`px-3 py-1 rounded-full text-xs font-bold uppercase border ${statusBadgeClass(
                                    entitlement?.effectiveStatus || subscription?.status
                                )}`}
                            >
                                {entitlement?.effectiveStatus || subscription?.status || 'active'}
                            </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-wood/10 text-sm">
                            <div>
                                <p className="text-xs text-dark/50">Trial Ends</p>
                                <p className="font-semibold text-dark">{formatDate(subscription?.trialEndsAt)}</p>
                            </div>
                            <div>
                                <p className="text-xs text-dark/50">Current Period End / Renewal</p>
                                <p className="font-semibold text-dark">{formatDate(subscription?.currentPeriodEnd)}</p>
                            </div>
                            <div>
                                <p className="text-xs text-dark/50">Grace Ends</p>
                                <p className="font-semibold text-dark">{formatDate(subscription?.graceEndsAt)}</p>
                            </div>
                        </div>

                        <p className="text-xs text-dark/55">
                            CafeChaska SaaS billing is handled via Razorpay independently from your cafe&apos;s customer UPI payment QR.
                        </p>

                        <div className="flex flex-wrap items-center gap-3 pt-2">
                            <button
                                type="button"
                                onClick={loadBilling}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-wood/20 text-xs font-semibold text-wood hover:bg-cream/60"
                            >
                                <RefreshCw size={14} /> Refresh Status
                            </button>

                            <a
                                href={`${API_URL}/api/cafe/export`}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-wood/20 text-xs font-semibold text-dark hover:bg-cream/60"
                            >
                                <Download size={14} /> Export Cafe Data (JSON)
                            </a>

                            {subscription?.hasRazorpaySubscription &&
                                !subscription?.cancelAtPeriodEnd &&
                                !entitlement?.grandfathered &&
                                subscription?.planCode !== 'legacy' && (
                                    <button
                                        type="button"
                                        disabled={canceling}
                                        onClick={handleCancelAtPeriodEnd}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-red-200 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
                                    >
                                        <XCircle size={14} />
                                        {canceling ? 'Scheduling...' : 'Cancel at Period End'}
                                    </button>
                                )}
                        </div>
                    </section>

                    <section className="bg-white rounded-2xl border border-wood/10 p-6 shadow-sm space-y-4">
                        <div className="flex items-center gap-2">
                            <CreditCard size={18} className="text-wood" />
                            <h2 className="text-lg font-bold text-dark">Available Plans</h2>
                        </div>

                        {plans.length > 0 && statusData?.razorpayConfigured === false && (
                            <div className="bg-amber-50 border border-amber-200 text-amber-900 px-4 py-3 rounded-xl text-xs">
                                Online Razorpay checkout is pending server configuration (<code>RAZORPAY_KEY_ID</code> / <code>RAZORPAY_KEY_SECRET</code>). Contact support or add Razorpay keys to activate self-serve plan checkout.
                            </div>
                        )}
                        {entitlement?.grandfathered || subscription?.planCode === 'legacy' ? (
                            <p className="text-sm text-dark/70">
                                Your cafe is on the grandfathered <strong>Legacy Plan</strong> and will never be locked out. Contact support if you ever wish to switch plans.
                            </p>
                        ) : plans.length === 0 ? (
                            <p className="text-sm text-dark/60">No paid plans configured yet.</p>
                        ) : (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                {plans
                                    .filter((p) => p.code !== 'legacy')
                                    .map((plan) => {
                                        const isCurrent =
                                            subscription?.planCode === plan.code &&
                                            entitlement?.effectiveStatus === 'active';
                                        const limits = plan.limits || {};
                                        const maxTables = limits.tables ?? limits.maxTables;
                                        const maxTeam = limits.team ?? limits.maxMenuItems;
                                        return (
                                            <div
                                                key={plan.code}
                                                className="border border-wood/15 rounded-2xl p-5 flex flex-col justify-between bg-cream/25"
                                            >
                                                <div>
                                                    <div className="flex items-center justify-between gap-2">
                                                        <h3 className="font-bold text-dark text-base">{plan.name}</h3>
                                                        <span className="text-sm font-extrabold text-wood">
                                                            ₹{plan.priceInrMonthly}/mo
                                                        </span>
                                                    </div>
                                                    <p className="text-xs text-dark/60 mt-2">
                                                        {maxTables ? `Up to ${maxTables} tables` : 'Unlimited tables'} •{' '}
                                                        {limits.team
                                                            ? `Up to ${limits.team} team members`
                                                            : maxTeam
                                                                ? `Up to ${maxTeam} menu items`
                                                                : 'Unlimited menu items'}
                                                    </p>
                                                </div>

                                                <button
                                                    type="button"
                                                    disabled={isCurrent || busyPlan === plan.code || statusData?.razorpayConfigured === false || plan.hasRazorpayPlan === false}
                                                    onClick={() => handleSubscribe(plan.code)}
                                                    className="mt-4 w-full inline-flex items-center justify-center gap-1.5 bg-wood text-cream py-2.5 px-4 rounded-xl text-xs font-bold hover:opacity-90 disabled:opacity-50"
                                                >
                                                    {isCurrent
                                                        ? 'Current Active Plan'
                                                        : statusData?.razorpayConfigured === false
                                                            ? 'Gateway Not Configured'
                                                            : plan.hasRazorpayPlan === false
                                                                ? 'Plan ID Not Configured'
                                                                : busyPlan === plan.code
                                                                    ? 'Opening Checkout...'
                                                                    : 'Choose Plan'}
                                                    {!isCurrent && statusData?.razorpayConfigured !== false && plan.hasRazorpayPlan !== false && <ExternalLink size={13} />}
                                                </button>
                                            </div>
                                        );
                                    })}
                            </div>
                        )}
                    </section>
                </>
            )}
        </div>
    );
}
