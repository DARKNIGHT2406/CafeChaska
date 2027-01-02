'use client';

import { useCallback, useEffect, useState } from 'react';
import { API_URL } from '@/config';
import { formatInrFromPaise } from '@/lib/superadminAuditFormat';

function formatIstDateTime(val) {
    if (!val) return '—';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
}

export default function CafeReportsTab({ slug, onNotify }) {
    const [reportType, setReportType] = useState('orders');
    const [fromDate, setFromDate] = useState('');
    const [toDate, setToDate] = useState('');
    const [report, setReport] = useState(null);
    const [loading, setLoading] = useState(true);

    const buildReportUrl = useCallback(
        (format) => {
            const params = new URLSearchParams({
                reportType,
                format,
            });
            if (fromDate.trim()) params.set('from', fromDate.trim());
            if (toDate.trim()) params.set('to', toDate.trim());
            return `${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}/reports?${params.toString()}`;
        },
        [slug, reportType, fromDate, toDate]
    );

    const fetchPreview = useCallback(async () => {
        setLoading(true);
        onNotify({ error: '' });
        try {
            const res = await fetch(buildReportUrl('preview'), {
                credentials: 'include',
                cache: 'no-store',
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) {
                onNotify({ error: json.message || 'Failed to load cafe report' });
                return;
            }
            setReport(json);
        } catch {
            onNotify({ error: 'Network error loading cafe report' });
        } finally {
            setLoading(false);
        }
    }, [buildReportUrl, onNotify]);

    useEffect(() => {
        let active = true;
        const params = new URLSearchParams({ reportType: 'orders', format: 'preview' });
        fetch(`${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}/reports?${params.toString()}`, {
            credentials: 'include',
            cache: 'no-store',
        })
            .then(async (res) => ({ ok: res.ok, json: await res.json().catch(() => ({})) }))
            .then(({ ok, json }) => {
                if (!active) return;
                if (!ok) {
                    onNotify({ error: json.message || 'Failed to load cafe report' });
                    return;
                }
                setReport(json);
            })
            .catch(() => {
                if (active) onNotify({ error: 'Network error loading cafe report' });
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => {
            active = false;
        };
    }, [slug, onNotify]);

    const summary = report?.summary || {};
    const rows = Array.isArray(report?.rows) ? report.rows : [];
    const activeType = report?.reportType || reportType;

    return (
        <div className="space-y-6">
            <form
                onSubmit={(e) => {
                    e.preventDefault();
                    fetchPreview();
                }}
                className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm flex flex-wrap items-end gap-3"
            >
                <div className="min-w-[190px]">
                    <label htmlFor="report-type" className="block text-[11px] font-semibold text-dark/70 mb-1">
                        Report Dataset
                    </label>
                    <select
                        id="report-type"
                        value={reportType}
                        onChange={(e) => setReportType(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-wood/20 text-xs bg-white"
                    >
                        <option value="orders">Orders Ledger</option>
                        <option value="day_wise">Day-Wise Revenue &amp; GST (IST)</option>
                        <option value="item_wise">Item-Wise Sales (Paid Orders)</option>
                        <option value="gst">GST Daily Summary (IST)</option>
                        <option value="qr_utilization">QR Table Utilization</option>
                    </select>
                </div>
                <div>
                    <label htmlFor="report-from" className="block text-[11px] font-semibold text-dark/70 mb-1">
                        From Date (IST)
                    </label>
                    <input
                        id="report-from"
                        type="date"
                        value={fromDate}
                        onChange={(e) => setFromDate(e.target.value)}
                        className="px-3 py-2 rounded-lg border border-wood/20 text-xs"
                    />
                </div>
                <div>
                    <label htmlFor="report-to" className="block text-[11px] font-semibold text-dark/70 mb-1">
                        To Date (IST)
                    </label>
                    <input
                        id="report-to"
                        type="date"
                        value={toDate}
                        onChange={(e) => setToDate(e.target.value)}
                        className="px-3 py-2 rounded-lg border border-wood/20 text-xs"
                    />
                </div>
                <button
                    type="submit"
                    disabled={loading}
                    className="px-4 py-2 rounded-xl bg-wood text-cream text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                >
                    {loading ? 'Loading...' : 'Run Report'}
                </button>
                <div className="ml-auto flex gap-2">
                    <a
                        href={buildReportUrl('csv')}
                        download
                        className="px-3.5 py-2 rounded-xl border border-wood/25 bg-cream text-xs font-bold text-wood hover:bg-wood hover:text-cream transition-colors"
                    >
                        Download CSV
                    </a>
                    <a
                        href={buildReportUrl('json')}
                        download
                        className="px-3.5 py-2 rounded-xl border border-wood/25 bg-white text-xs font-bold text-dark hover:bg-cream transition-colors"
                    >
                        Download JSON
                    </a>
                </div>
            </form>

            {report?.pagination?.truncated && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
                    Showing the first {report.pagination.returned} rows (report limit reached). Narrow the From/To dates or request{' '}
                    <code>offset={report.pagination.nextOffset}</code> to retrieve remaining records.
                </div>
            )}

            {report && activeType === 'orders' && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">Orders in Range</p>
                        <p className="text-lg font-bold text-dark mt-1">{summary.totalOrders || 0}</p>
                        <p className="text-[10px] text-dark/55">Paid: {summary.paidOrders || 0}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">Paid Revenue</p>
                        <p className="text-lg font-bold text-wood mt-1">{formatInrFromPaise(summary.grossPaidRevenuePaise)}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">UPI / Counter Paid</p>
                        <p className="text-xs font-bold text-dark mt-1">
                            {formatInrFromPaise(summary.upiPaidRevenuePaise)} / {formatInrFromPaise(summary.counterPaidRevenuePaise)}
                        </p>
                    </div>
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">Total GST Included</p>
                        <p className="text-lg font-bold text-dark mt-1">{formatInrFromPaise(summary.totalGstPaise)}</p>
                    </div>
                </div>
            )}

            {report && activeType === 'gst' && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">GST Status / Rate</p>
                        <p className="text-sm font-bold text-dark mt-1">
                            {summary.gstEnabled ? `Enabled (${summary.gstRate}%)` : 'Disabled'}
                        </p>
                        <p className="text-[10px] font-mono text-dark/55">{summary.gstin || 'No GSTIN'}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">Taxable Value</p>
                        <p className="text-lg font-bold text-dark mt-1">{formatInrFromPaise(summary.totalTaxablePaise)}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">Total GST</p>
                        <p className="text-lg font-bold text-wood mt-1">{formatInrFromPaise(summary.totalGstPaise)}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">Gross Paid Total</p>
                        <p className="text-lg font-bold text-dark mt-1">{formatInrFromPaise(summary.totalGrossPaise)}</p>
                    </div>
                </div>
            )}

            {report && activeType === 'day_wise' && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">Active IST Days</p>
                        <p className="text-lg font-bold text-dark mt-1">{summary.daysCount || 0}</p>
                        <p className="text-[10px] text-dark/55">Paid orders: {summary.totalPaidOrders || 0}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">Paid Revenue</p>
                        <p className="text-lg font-bold text-wood mt-1">{formatInrFromPaise(summary.totalPaidRevenuePaise)}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">CGST / SGST Split</p>
                        <p className="text-xs font-bold text-dark mt-1">
                            {formatInrFromPaise(summary.totalCgstPaise)} / {formatInrFromPaise(summary.totalSgstPaise)}
                        </p>
                    </div>
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">Taxable Value</p>
                        <p className="text-lg font-bold text-dark mt-1">{formatInrFromPaise(summary.totalTaxablePaise)}</p>
                    </div>
                </div>
            )}

            {report && activeType === 'item_wise' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">Distinct Paid Items</p>
                        <p className="text-lg font-bold text-dark mt-1">{summary.distinctItems || 0}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">Total Quantity Sold</p>
                        <p className="text-lg font-bold text-dark mt-1">{summary.totalQtySold || 0}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">Gross Item Revenue</p>
                        <p className="text-lg font-bold text-wood mt-1">{formatInrFromPaise(summary.totalGrossRevenuePaise)}</p>
                    </div>
                </div>
            )}

            {report && activeType === 'qr_utilization' && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">QR Tables / Quota</p>
                        <p className="text-lg font-bold text-dark mt-1">
                            {summary.tableCount || 0} / {summary.effectiveQrLimit || 20}
                        </p>
                    </div>
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">Active Tables</p>
                        <p className="text-lg font-bold text-dark mt-1">{summary.activeTablesInRange || 0}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">Total QR Orders</p>
                        <p className="text-lg font-bold text-dark mt-1">{summary.totalOrdersInRange || 0}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm">
                        <p className="text-[11px] text-dark/60">QR Paid Revenue</p>
                        <p className="text-lg font-bold text-wood mt-1">{formatInrFromPaise(summary.totalPaidRevenuePaise)}</p>
                    </div>
                </div>
            )}

            <div className="bg-white rounded-2xl border border-wood/15 shadow-sm overflow-x-auto">
                {loading ? (
                    <div className="p-8 text-center text-xs text-dark/60">Generating report...</div>
                ) : rows.length === 0 ? (
                    <div className="p-8 text-center text-xs text-dark/60">No matching rows found for this report range.</div>
                ) : activeType === 'orders' ? (
                    <table className="w-full text-left text-xs border-collapse">
                        <thead>
                            <tr className="bg-cream/60 border-b border-wood/15 text-[11px] uppercase text-dark/65">
                                <th className="py-2.5 px-4 font-bold">Time (IST)</th>
                                <th className="py-2.5 px-4 font-bold">Order ID</th>
                                <th className="py-2.5 px-4 font-bold">Table</th>
                                <th className="py-2.5 px-4 font-bold">Status</th>
                                <th className="py-2.5 px-4 font-bold">Payment</th>
                                <th className="py-2.5 px-4 font-bold">Amount</th>
                                <th className="py-2.5 px-4 font-bold">GST</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-wood/10">
                            {rows.slice(0, 100).map((r) => (
                                <tr key={r.id}>
                                    <td className="py-2.5 px-4 whitespace-nowrap text-dark/70">{formatIstDateTime(r.createdAt)}</td>
                                    <td className="py-2.5 px-4 font-mono">{r.id.slice(0, 8)}...</td>
                                    <td className="py-2.5 px-4 font-mono">{r.tableRef || '—'}</td>
                                    <td className="py-2.5 px-4">{r.status}</td>
                                    <td className="py-2.5 px-4">
                                        {r.paymentMethod} ({r.paymentStatus})
                                    </td>
                                    <td className="py-2.5 px-4 font-semibold">{formatInrFromPaise(r.amountPaise)}</td>
                                    <td className="py-2.5 px-4 text-dark/70">{formatInrFromPaise(r.gstPaise)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                ) : activeType === 'day_wise' ? (
                    <table className="w-full text-left text-xs border-collapse">
                        <thead>
                            <tr className="bg-cream/60 border-b border-wood/15 text-[11px] uppercase text-dark/65">
                                <th className="py-2.5 px-4 font-bold">Date (IST)</th>
                                <th className="py-2.5 px-4 font-bold">Paid Orders</th>
                                <th className="py-2.5 px-4 font-bold">Taxable Value</th>
                                <th className="py-2.5 px-4 font-bold">CGST</th>
                                <th className="py-2.5 px-4 font-bold">SGST</th>
                                <th className="py-2.5 px-4 font-bold">Total GST</th>
                                <th className="py-2.5 px-4 font-bold">Paid Revenue</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-wood/10">
                            {rows.map((r) => (
                                <tr key={r.istDate}>
                                    <td className="py-2.5 px-4 font-mono">{r.istDate}</td>
                                    <td className="py-2.5 px-4">{r.orderCount}</td>
                                    <td className="py-2.5 px-4">{formatInrFromPaise(r.taxableValuePaise)}</td>
                                    <td className="py-2.5 px-4">{formatInrFromPaise(r.cgstPaise)}</td>
                                    <td className="py-2.5 px-4">{formatInrFromPaise(r.sgstPaise)}</td>
                                    <td className="py-2.5 px-4">{formatInrFromPaise(r.gstPaise)}</td>
                                    <td className="py-2.5 px-4 font-semibold">{formatInrFromPaise(r.paidRevenuePaise)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                ) : activeType === 'item_wise' ? (
                    <table className="w-full text-left text-xs border-collapse">
                        <thead>
                            <tr className="bg-cream/60 border-b border-wood/15 text-[11px] uppercase text-dark/65">
                                <th className="py-2.5 px-4 font-bold">Item Name</th>
                                <th className="py-2.5 px-4 font-bold">Variant</th>
                                <th className="py-2.5 px-4 font-bold">Paid Orders</th>
                                <th className="py-2.5 px-4 font-bold">Qty Sold</th>
                                <th className="py-2.5 px-4 font-bold">Gross Revenue</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-wood/10">
                            {rows.map((r, idx) => (
                                <tr key={`${r.itemName}-${r.variant}-${idx}`}>
                                    <td className="py-2.5 px-4 font-semibold">{r.itemName}</td>
                                    <td className="py-2.5 px-4 text-dark/65">{r.variant || '—'}</td>
                                    <td className="py-2.5 px-4">{r.orderCount}</td>
                                    <td className="py-2.5 px-4">{r.qtySold}</td>
                                    <td className="py-2.5 px-4 font-semibold">{formatInrFromPaise(r.grossRevenuePaise)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                ) : activeType === 'gst' ? (
                    <table className="w-full text-left text-xs border-collapse">
                        <thead>
                            <tr className="bg-cream/60 border-b border-wood/15 text-[11px] uppercase text-dark/65">
                                <th className="py-2.5 px-4 font-bold">Date (IST)</th>
                                <th className="py-2.5 px-4 font-bold">Paid Orders</th>
                                <th className="py-2.5 px-4 font-bold">Taxable Value</th>
                                <th className="py-2.5 px-4 font-bold">GST Amount</th>
                                <th className="py-2.5 px-4 font-bold">Gross Total</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-wood/10">
                            {rows.map((r) => (
                                <tr key={r.istDate}>
                                    <td className="py-2.5 px-4 font-mono">{r.istDate}</td>
                                    <td className="py-2.5 px-4">{r.paidOrders}</td>
                                    <td className="py-2.5 px-4">{formatInrFromPaise(r.taxableValuePaise)}</td>
                                    <td className="py-2.5 px-4">{formatInrFromPaise(r.gstPaise)}</td>
                                    <td className="py-2.5 px-4 font-semibold">{formatInrFromPaise(r.grossTotalPaise)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                ) : (
                    <table className="w-full text-left text-xs border-collapse">
                        <thead>
                            <tr className="bg-cream/60 border-b border-wood/15 text-[11px] uppercase text-dark/65">
                                <th className="py-2.5 px-4 font-bold">Table</th>
                                <th className="py-2.5 px-4 font-bold">Orders</th>
                                <th className="py-2.5 px-4 font-bold">Paid Orders</th>
                                <th className="py-2.5 px-4 font-bold">Paid Revenue</th>
                                <th className="py-2.5 px-4 font-bold">Last Order (IST)</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-wood/10">
                            {rows.map((r) => (
                                <tr key={r.tableId}>
                                    <td className="py-2.5 px-4 font-mono font-semibold">{r.tableNumber}</td>
                                    <td className="py-2.5 px-4">{r.totalOrders}</td>
                                    <td className="py-2.5 px-4">{r.paidOrders}</td>
                                    <td className="py-2.5 px-4 font-semibold">{formatInrFromPaise(r.paidRevenuePaise)}</td>
                                    <td className="py-2.5 px-4 text-dark/70">{formatIstDateTime(r.lastOrderAt)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </div>
        </div>
    );
}
