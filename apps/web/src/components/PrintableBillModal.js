'use client';

import { useEffect, useState } from 'react';
import { Printer, X } from 'lucide-react';
import { API_URL } from '@/config';
import { getAuthHeaders } from '@/lib/cafeAuth';
import { formatBillIstDateTime, getBillPaymentSummary, roundMoneyText } from '@/lib/billFormatters';

export default function PrintableBillModal({
    order,
    cafeName,
    cafeLogoUrl = null,
    cafeContact = '',
    tableNumber,
    orderToken = '',
    onInvoiceIssued,
    onClose,
}) {
    const orderId = order?.id || '';
    const existingInvoice = order?.gstInvoiceNumber || '';
    const gstEnabled = Boolean(order?.gstBreakdown?.enabled);
    const cafeId = order?.cafeId || '';
    const [fetchedInvoice, setFetchedInvoice] = useState({ orderId: '', invoiceNumber: '' });
    const [paperSize, setPaperSize] = useState('thermal'); // 'thermal' (80mm) | 'a4'
    const [logoFailed, setLogoFailed] = useState(false);

    useEffect(() => {
        if (!orderId || !gstEnabled || existingInvoice) {
            return;
        }
        let active = true;
        const issueInvoice = async () => {
            try {
                const res = orderToken
                    ? await fetch(`${API_URL}/api/orders/public/${orderId}/invoice`, {
                          method: 'POST',
                          headers: {
                              'Content-Type': 'application/json',
                              'x-order-token': orderToken,
                          },
                          body: JSON.stringify({}),
                      })
                    : await fetch(`${API_URL}/api/orders/${cafeId}/${orderId}/invoice`, {
                          method: 'POST',
                          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                          credentials: 'include',
                          body: JSON.stringify({}),
                      });
                if (!res.ok || !active) return;
                const data = await res.json().catch(() => ({}));
                if (active && data?.gstInvoiceNumber) {
                    setFetchedInvoice({ orderId, invoiceNumber: data.gstInvoiceNumber });
                    if (typeof onInvoiceIssued === 'function') {
                        onInvoiceIssued(orderId, data.gstInvoiceNumber);
                    }
                }
            } catch {
                // Keep bill printable even if invoice API is temporarily unreachable
            }
        };
        issueInvoice();
        return () => { active = false; };
    }, [cafeId, existingInvoice, gstEnabled, onInvoiceIssued, orderId, orderToken]);

    if (!order) return null;

    const gst = order.gstBreakdown?.enabled ? order.gstBreakdown : null;
    const invoiceNumber = existingInvoice || (fetchedInvoice.orderId === order.id ? fetchedInvoice.invoiceNumber : '');
    const items = Array.isArray(order.items) ? order.items : [];
    const displayCafe = String(cafeName || order.cafeId || 'Restaurant').trim();
    const displayTable = tableNumber || order.tableNumber || 'Table';
    const paymentSummary = getBillPaymentSummary(order);
    const itemsSubtotal = items.reduce(
        (sum, item) => sum + (Math.round((Number(item.price) || 0) * (Number(item.quantity) || 0) * 100) / 100),
        0
    );
    const subtotalValue = gst ? Number(gst.taxableAmount) : itemsSubtotal;
    const roundingDelta = gst
        ? Math.round((Number(order.totalAmount) - (Number(gst.taxableAmount) + Number(gst.cgstAmount) + Number(gst.sgstAmount))) * 100) / 100
        : Math.round((Number(order.totalAmount) - itemsSubtotal) * 100) / 100;
    const showLogo = Boolean(cafeLogoUrl && !logoFailed);

    return (
        <div
            className="fixed inset-0 z-50 bg-dark/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 print:static print:inset-auto print:block print:bg-transparent print:backdrop-blur-none print:p-0"
            role="dialog"
            aria-modal="true"
            aria-label="Printable Bill"
        >
            <div className={`bg-white rounded-3xl shadow-2xl border border-wood/15 w-full ${paperSize === 'a4' ? 'max-w-lg' : 'max-w-sm'} overflow-hidden flex flex-col max-h-[92vh] print:max-h-none print:max-w-none print:shadow-none print:border-0 print:rounded-none print:overflow-visible`}>
                <div className="px-5 py-3.5 border-b border-wood/10 flex items-center justify-between gap-2 shrink-0 print:hidden">
                    <h2 className="text-sm font-bold text-dark">
                        {gst ? 'Tax Invoice' : 'Bill / Receipt'}
                    </h2>
                    <div className="flex items-center gap-2">
                        <div className="inline-flex rounded-lg border border-wood/20 p-0.5 text-[11px] bg-cream/40">
                            <button
                                type="button"
                                onClick={() => setPaperSize('thermal')}
                                className={`px-2 py-0.5 rounded-md font-semibold transition-colors ${paperSize === 'thermal' ? 'bg-wood text-cream' : 'text-dark/70'}`}
                            >
                                80mm
                            </button>
                            <button
                                type="button"
                                onClick={() => setPaperSize('a4')}
                                className={`px-2 py-0.5 rounded-md font-semibold transition-colors ${paperSize === 'a4' ? 'bg-wood text-cream' : 'text-dark/70'}`}
                            >
                                A4
                            </button>
                        </div>
                        <button
                            type="button"
                            onClick={onClose}
                            className="p-1.5 rounded-full text-dark/60 hover:bg-cream transition-colors"
                            aria-label="Close bill"
                        >
                            <X size={18} />
                        </button>
                    </div>
                </div>

                <div className="overflow-y-auto print:overflow-visible">
                    <div
                        id="printable-bill-sheet"
                        data-paper-size={paperSize}
                        className={`p-5 sm:p-6 space-y-4 font-mono text-xs text-dark bg-white mx-auto ${paperSize === 'a4' ? 'max-w-[680px]' : 'max-w-[360px]'}`}
                    >
                        <header className="text-center border-b border-dashed border-dark/30 pb-3.5 space-y-1.5">
                            {showLogo && (
                                <div className="flex justify-center pb-1">
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                        src={cafeLogoUrl}
                                        alt={`${displayCafe} logo`}
                                        onError={() => setLogoFailed(true)}
                                        className="w-12 h-12 rounded-xl object-cover border border-dark/10"
                                    />
                                </div>
                            )}
                            <p className="text-base font-extrabold tracking-tight uppercase break-words">{displayCafe}</p>
                            {cafeContact ? (
                                <p className="text-[10px] text-dark/70 break-words">{cafeContact}</p>
                            ) : null}
                            {gst?.gstin ? (
                                <p className="text-[11px] font-semibold">GSTIN: {gst.gstin}</p>
                            ) : null}
                            <p className="inline-block text-[11px] font-bold uppercase tracking-widest border border-dark/30 px-2.5 py-0.5 rounded">
                                {gst ? 'TAX INVOICE' : 'BILL / RECEIPT'}
                            </p>
                        </header>

                        <section aria-label="Invoice Metadata" className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] border-b border-dashed border-dark/30 pb-3">
                            {invoiceNumber ? (
                                <>
                                    <span className="text-dark/70">Invoice No</span>
                                    <span className="text-right font-bold">{invoiceNumber}</span>
                                </>
                            ) : null}
                            <span className="text-dark/70">Order ID</span>
                            <span className="text-right font-bold">#{order.id?.slice(0, 8).toUpperCase()}</span>
                            {order.paymentReference ? (
                                <>
                                    <span className="text-dark/70">Order Ref</span>
                                    <span className="text-right font-semibold">{order.paymentReference}</span>
                                </>
                            ) : null}
                            <span className="text-dark/70">Table</span>
                            <span className="text-right font-bold">{displayTable}</span>
                            <span className="text-dark/70">Customer</span>
                            <span className="text-right truncate">{order.customerName || 'Guest'}</span>
                            <span className="text-dark/70">Date &amp; Time</span>
                            <span className="text-right">{formatBillIstDateTime(order.createdAt)}</span>
                            <span className="text-dark/70">Payment</span>
                            <span className="text-right font-bold">
                                {paymentSummary.statusLabel} ({paymentSummary.methodLabel})
                            </span>
                        </section>

                        <table className="w-full text-[11px] table-fixed border-collapse">
                            <thead>
                                <tr className="border-b border-dark/30 text-left">
                                    <th className="py-1.5 pr-2 font-bold w-[46%]">Item</th>
                                    <th className="py-1.5 px-1 text-right font-bold w-[12%]">Qty</th>
                                    <th className="py-1.5 px-1 text-right font-bold w-[20%]">Rate (₹)</th>
                                    <th className="py-1.5 pl-1 text-right font-bold w-[22%]">Total (₹)</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-dark/10">
                                {items.map((item, idx) => {
                                    const qty = Number(item.quantity) || 0;
                                    const unitPrice = Number(item.price) || 0;
                                    const lineTotal = unitPrice * qty;
                                    return (
                                        <tr key={`${item.itemId || idx}-${idx}`} className="align-top">
                                            <td className="py-1.5 pr-2 break-words">
                                                <span className="font-semibold text-dark">{item.name}</span>
                                                {item.variant ? (
                                                    <span className="block text-[10px] text-dark/65">{item.variant}</span>
                                                ) : null}
                                                {item.notes ? (
                                                    <span className="block text-[10px] text-dark/55 italic">{item.notes}</span>
                                                ) : null}
                                            </td>
                                            <td className="py-1.5 px-1 text-right tabular-nums">{qty}</td>
                                            <td className="py-1.5 px-1 text-right tabular-nums">{roundMoneyText(unitPrice)}</td>
                                            <td className="py-1.5 pl-1 text-right tabular-nums font-semibold">{roundMoneyText(lineTotal)}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>

                        <section aria-label="Totals Breakdown" className="border-t border-dashed border-dark/30 pt-3 flex justify-end">
                            <div className="w-full max-w-[240px] space-y-1 text-[11px]">
                                <div className="flex justify-between text-dark/80">
                                    <span>{gst ? 'Taxable Subtotal' : 'Subtotal'}</span>
                                    <span className="tabular-nums">₹{roundMoneyText(subtotalValue)}</span>
                                </div>
                                {gst && (
                                    <>
                                        <div className="flex justify-between text-dark/75">
                                            <span>CGST ({gst.cgstRate}%)</span>
                                            <span className="tabular-nums">₹{roundMoneyText(gst.cgstAmount)}</span>
                                        </div>
                                        <div className="flex justify-between text-dark/75">
                                            <span>SGST ({gst.sgstRate}%)</span>
                                            <span className="tabular-nums">₹{roundMoneyText(gst.sgstAmount)}</span>
                                        </div>
                                    </>
                                )}
                                {Math.abs(roundingDelta) >= 0.005 && (
                                    <div className="flex justify-between text-dark/70">
                                        <span>Rounding</span>
                                        <span className="tabular-nums">
                                            {roundingDelta > 0 ? '+' : ''}₹{roundMoneyText(roundingDelta)}
                                        </span>
                                    </div>
                                )}
                                <div className="flex justify-between text-sm font-extrabold pt-1.5 border-t border-dark/30 text-dark">
                                    <span>GRAND TOTAL</span>
                                    <span className="tabular-nums">₹{roundMoneyText(order.totalAmount)}</span>
                                </div>
                            </div>
                        </section>

                        <footer className="text-center text-[10px] text-dark/65 pt-2.5 border-t border-dashed border-dark/25 space-y-1">
                            {gst && (
                                <p>Prices are inclusive of {gst.rate}% GST ({gst.cgstRate}% CGST + {gst.sgstRate}% SGST).</p>
                            )}
                            <p className="font-semibold text-dark/80">Thank you for dining with us! Please visit again.</p>
                        </footer>
                    </div>
                </div>

                <div className="px-5 py-4 bg-cream/40 border-t border-wood/10 flex gap-2 shrink-0 print:hidden">
                    <button
                        type="button"
                        onClick={() => window.print()}
                        className="flex-1 inline-flex items-center justify-center gap-2 bg-wood text-cream py-2.5 px-4 rounded-xl font-bold text-xs hover:opacity-90 transition-opacity"
                    >
                        <Printer size={15} />
                        Print / Save PDF
                    </button>
                    <button
                        type="button"
                        onClick={onClose}
                        className="px-4 py-2.5 rounded-xl border border-wood/20 text-xs font-semibold text-dark/70 hover:bg-white transition-colors"
                    >
                        Close
                    </button>
                </div>
            </div>
        </div>
    );
}
