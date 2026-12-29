'use client';

import { useEffect, useState } from 'react';
import { API_URL } from '@/config';
import { formatInrFromPaise } from '@/lib/superadminAuditFormat';

function formatIstDateTime(val) {
    if (!val) return '—';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
}

export default function CafePaymentsTab({ slug, onNotify }) {
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        let active = true;
        fetch(`${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}/payments`, {
            credentials: 'include',
        })
            .then(async (res) => ({ ok: res.ok, json: await res.json().catch(() => ({})) }))
            .then(({ ok, json }) => {
                if (!active) return;
                if (!ok) {
                    onNotify({ error: json.message || 'Failed to load payment details' });
                    return;
                }
                setData(json);
            })
            .catch(() => {
                if (active) onNotify({ error: 'Network error loading payment details' });
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => {
            active = false;
        };
    }, [slug, onNotify]);

    if (loading) {
        return <div className="py-10 text-center text-sm text-dark/60">Loading payment ledger...</div>;
    }

    if (!data) {
        return (
            <div className="bg-white rounded-2xl border border-wood/15 p-6 text-sm text-dark/65 text-center">
                Payment summary is unavailable.
            </div>
        );
    }

    const sub = data.subscriptionBilling || {};
    const cfg = data.cafePaymentConfig || {};
    const summary = data.customerPaymentSummary || {};
    const billingEvents = Array.isArray(data.billingEvents) ? data.billingEvents : [];
    const recentPayments = Array.isArray(data.recentPayments) ? data.recentPayments : [];
    const upiSettingsAudit = Array.isArray(data.upiSettingsAudit) ? data.upiSettingsAudit : [];

    return (
        <div className="space-y-6">
            <section className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                    <p className="text-[11px] text-dark/60">Total Paid Revenue</p>
                    <p className="text-lg font-bold text-dark mt-1">{formatInrFromPaise(summary.totalPaidPaise)}</p>
                    <p className="text-[10px] text-dark/55 mt-0.5">{summary.paidOrders || 0} paid orders</p>
                </div>
                <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                    <p className="text-[11px] text-dark/60">UPI Paid Revenue</p>
                    <p className="text-lg font-bold text-wood mt-1">{formatInrFromPaise(summary.upiPaidPaise)}</p>
                    <p className="text-[10px] text-dark/55 mt-0.5">30d total: {formatInrFromPaise(summary.totalPaidPaise30d)}</p>
                </div>
                <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                    <p className="text-[11px] text-dark/60">Counter Paid Revenue</p>
                    <p className="text-lg font-bold text-dark mt-1">{formatInrFromPaise(summary.counterPaidPaise)}</p>
                    <p className="text-[10px] text-dark/55 mt-0.5">Claimed pending verify: {summary.claimedOrders || 0}</p>
                </div>
                <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                    <p className="text-[11px] text-dark/60">Pending / Failed</p>
                    <p className="text-lg font-bold text-amber-900 mt-1">
                        {summary.pendingOrders || 0} / {summary.failedOrders || 0}
                    </p>
                    <p className="text-[10px] text-dark/55 mt-0.5">Read-only customer payment ledger</p>
                </div>
            </section>

            <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-white rounded-2xl border border-wood/15 p-5 shadow-sm space-y-3">
                    <div className="flex items-center justify-between">
                        <h3 className="text-sm font-bold text-dark">SaaS Razorpay Subscription</h3>
                        <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                sub.razorpayConfigured
                                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                    : 'bg-amber-50 border-amber-200 text-amber-800'
                            }`}
                        >
                            {sub.razorpayConfigured ? 'Razorpay Keys Set' : 'Razorpay Not Configured'}
                        </span>
                    </div>
                    <dl className="grid grid-cols-2 gap-2 text-xs">
                        <div>
                            <dt className="text-dark/55">Plan / Status</dt>
                            <dd className="font-semibold text-dark">
                                {sub.planName} ({sub.status}) • ₹{sub.priceInrMonthly}/mo
                            </dd>
                        </div>
                        <div>
                            <dt className="text-dark/55">Last Webhook (IST)</dt>
                            <dd className="font-medium text-dark">{formatIstDateTime(sub.lastWebhookAt)}</dd>
                        </div>
                        <div>
                            <dt className="text-dark/55">Razorpay Subscription ID</dt>
                            <dd className="font-mono text-dark/80 break-all">{sub.razorpaySubscriptionId || '—'}</dd>
                        </div>
                        <div>
                            <dt className="text-dark/55">Razorpay Customer ID</dt>
                            <dd className="font-mono text-dark/80 break-all">{sub.razorpayCustomerId || '—'}</dd>
                        </div>
                    </dl>
                </div>

                <div className="bg-white rounded-2xl border border-wood/15 p-5 shadow-sm space-y-3">
                    <h3 className="text-sm font-bold text-dark">Cafe UPI &amp; GST Configuration</h3>
                    <dl className="grid grid-cols-2 gap-2 text-xs">
                        <div>
                            <dt className="text-dark/55">UPI Status</dt>
                            <dd className="font-semibold text-dark">{cfg.upiConfigured ? 'Configured' : 'Not configured'}</dd>
                        </div>
                        <div>
                            <dt className="text-dark/55">Merchant VPA / Name</dt>
                            <dd className="font-mono text-dark/85 break-all">
                                {cfg.upiId || '—'} {cfg.upiPayeeName ? `(${cfg.upiPayeeName})` : ''}
                            </dd>
                        </div>
                        <div>
                            <dt className="text-dark/55">GST Billing</dt>
                            <dd className="font-semibold text-dark">{cfg.gstEnabled ? `Enabled (${cfg.gstRate}%)` : 'Disabled'}</dd>
                        </div>
                        <div>
                            <dt className="text-dark/55">GSTIN</dt>
                            <dd className="font-mono text-dark/85">{cfg.gstin || '—'}</dd>
                        </div>
                    </dl>
                </div>
            </section>

            <section className="bg-white rounded-2xl border border-wood/15 shadow-sm overflow-hidden">
                <div className="px-5 py-3.5 border-b border-wood/15 bg-cream/40">
                    <h3 className="text-sm font-bold text-dark">SaaS Billing Webhook Events ({billingEvents.length})</h3>
                </div>
                {billingEvents.length === 0 ? (
                    <div className="p-6 text-xs text-dark/55 text-center">No Razorpay billing webhook events recorded for this cafe yet.</div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                            <thead>
                                <tr className="bg-cream/50 border-b border-wood/10 text-[11px] uppercase text-dark/65">
                                    <th className="py-2.5 px-4 font-bold">Processed (IST)</th>
                                    <th className="py-2.5 px-4 font-bold">Event Type</th>
                                    <th className="py-2.5 px-4 font-bold">Provider Event ID</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-wood/10">
                                {billingEvents.map((ev) => (
                                    <tr key={ev.id}>
                                        <td className="py-2.5 px-4 whitespace-nowrap text-dark/70">{formatIstDateTime(ev.processedAt)}</td>
                                        <td className="py-2.5 px-4 font-semibold text-dark">{ev.eventType}</td>
                                        <td className="py-2.5 px-4 font-mono text-dark/75">{ev.providerEventId}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>

            <section className="bg-white rounded-2xl border border-wood/15 shadow-sm overflow-hidden">
                <div className="px-5 py-3.5 border-b border-wood/15 bg-cream/40">
                    <h3 className="text-sm font-bold text-dark">Recent Customer Payments (Last 20 Orders)</h3>
                </div>
                {recentPayments.length === 0 ? (
                    <div className="p-6 text-xs text-dark/55 text-center">No customer orders yet.</div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                            <thead>
                                <tr className="bg-cream/50 border-b border-wood/10 text-[11px] uppercase text-dark/65">
                                    <th className="py-2.5 px-4 font-bold">Time (IST)</th>
                                    <th className="py-2.5 px-4 font-bold">Table</th>
                                    <th className="py-2.5 px-4 font-bold">Method</th>
                                    <th className="py-2.5 px-4 font-bold">Status</th>
                                    <th className="py-2.5 px-4 font-bold">Amount</th>
                                    <th className="py-2.5 px-4 font-bold">UTR / Reference</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-wood/10">
                                {recentPayments.map((o) => (
                                    <tr key={o.id}>
                                        <td className="py-2.5 px-4 whitespace-nowrap text-dark/70">{formatIstDateTime(o.createdAt)}</td>
                                        <td className="py-2.5 px-4 font-mono">{o.tableNumber || '—'}</td>
                                        <td className="py-2.5 px-4 uppercase font-semibold">{o.paymentMethod}</td>
                                        <td className="py-2.5 px-4">
                                            <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-cream border border-wood/15">
                                                {o.paymentStatus}
                                            </span>
                                        </td>
                                        <td className="py-2.5 px-4 font-semibold">{formatInrFromPaise(o.amountPaise)}</td>
                                        <td className="py-2.5 px-4 font-mono text-dark/70">
                                            {o.paymentUtr || o.paymentReference || '—'}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>

            {upiSettingsAudit.length > 0 && (
                <section className="bg-white rounded-2xl border border-wood/15 shadow-sm overflow-hidden">
                    <div className="px-5 py-3.5 border-b border-wood/15 bg-cream/40">
                        <h3 className="text-sm font-bold text-dark">UPI Settings Change History</h3>
                    </div>
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                            <thead>
                                <tr className="bg-cream/50 border-b border-wood/10 text-[11px] uppercase text-dark/65">
                                    <th className="py-2.5 px-4 font-bold">Time (IST)</th>
                                    <th className="py-2.5 px-4 font-bold">Change</th>
                                    <th className="py-2.5 px-4 font-bold">Outcome</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-wood/10">
                                {upiSettingsAudit.map((u) => (
                                    <tr key={u.id}>
                                        <td className="py-2.5 px-4 whitespace-nowrap text-dark/70">{formatIstDateTime(u.createdAt)}</td>
                                        <td className="py-2.5 px-4 font-mono">
                                            {u.oldUpiId || 'none'} &rarr; {u.newUpiId || 'cleared'} ({u.newPayeeName || '—'})
                                        </td>
                                        <td className="py-2.5 px-4">
                                            {u.success ? 'Saved' : `Rejected: ${u.reason}`}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}
        </div>
    );
}
