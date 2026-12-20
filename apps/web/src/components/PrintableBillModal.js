'use client';

import { useEffect, useState } from 'react';
import { Printer, X } from 'lucide-react';
import { API_URL } from '@/config';
import { getAuthHeaders } from '@/lib/cafeAuth';

function roundMoney(v) {
    return (Math.round((Number(v) || 0) * 100) / 100).toFixed(2);
}

function formatBillTime(iso) {
    if (!iso) return 'Just now';
    return new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        dateStyle: 'medium',
        timeStyle: 'short',
    }).format(new Date(iso));
}

export default function PrintableBillModal({ order, cafeName, tableNumber, orderToken = '', onInvoiceIssued, onClose }) {
    const orderId = order?.id || '';
    const existingInvoice = order?.gstInvoiceNumber || '';
    const gstEnabled = Boolean(order?.gstBreakdown?.enabled);
    const cafeId = order?.cafeId || '';
    const [fetchedInvoice, setFetchedInvoice] = useState({ orderId: '', invoiceNumber: '' });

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
                // Keep bill printable even if offline
            }
        };
        issueInvoice();
        return () => { active = false; };
    }, [cafeId, existingInvoice, gstEnabled, onInvoiceIssued, orderId, orderToken]);

    if (!order) return null;

    const gst = order.gstBreakdown?.enabled ? order.gstBreakdown : null;
    const invoiceNumber = existingInvoice || (fetchedInvoice.orderId === order.id ? fetchedInvoice.invoiceNumber : '');
    const items = Array.isArray(order.items) ? order.items : [];
    const displayCafe = cafeName || order.cafeId || 'Cafe Chaska';
    const displayTable = tableNumber || order.tableNumber || 'Table';

    return (
        <div
            className="fixed inset-0 z-50 bg-dark/60 backdrop-blur-sm flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Printable Bill"
        >
            <div className="bg-white rounded-3xl shadow-2xl border border-wood/15 w-full max-w-sm overflow-hidden">
                <div className="px-5 py-3.5 border-b border-wood/10 flex items-center justify-between print:hidden">
                    <h2 className="text-sm font-bold text-dark">
                        {gst ? 'Tax Invoice' : 'Order Receipt'}
                    </h2>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-1.5 rounded-full text-dark/60 hover:bg-cream transition-colors"
                        aria-label="Close bill"
                    >
                        <X size={18} />
                    </button>
                </div>

                <div id="printable-bill-sheet" className="p-6 space-y-4 font-mono text-xs text-dark bg-white">
                    <div className="text-center border-b border-dashed border-dark/25 pb-3 space-y-1">
                        <p className="text-base font-extrabold tracking-tight uppercase">{displayCafe}</p>
                        {gst?.gstin && (
                            <p className="text-[11px] font-semibold">GSTIN: {gst.gstin}</p>
                        )}
                        <p className="text-[11px] uppercase tracking-widest text-dark/70">
                            {gst ? 'Tax Invoice (GST Inclusive)' : 'Order Bill / Receipt'}
                        </p>
                    </div>

                    <div className="space-y-1 text-[11px] border-b border-dashed border-dark/25 pb-3">
                        {invoiceNumber && (
                            <div className="flex justify-between">
                                <span>Invoice #</span>
                                <span className="font-bold">{invoiceNumber}</span>
                            </div>
                        )}
                        <div className="flex justify-between">
                            <span>Order #</span>
                            <span className="font-bold">{order.id?.slice(0, 8).toUpperCase()}</span>
                        </div>
                        <div className="flex justify-between">
                            <span>Table</span>
                            <span className="font-bold">{displayTable}</span>
                        </div>
                        <div className="flex justify-between">
                            <span>Customer</span>
                            <span>{order.customerName || 'Guest'}</span>
                        </div>
                        <div className="flex justify-between">
                            <span>Date (IST)</span>
                            <span>{formatBillTime(order.createdAt)}</span>
                        </div>
                        <div className="flex justify-between">
                            <span>Payment</span>
                            <span className="uppercase">
                                {order.paymentMethod === 'upi' ? 'UPI' : 'Counter'} ({order.paymentStatus || 'pending'})
                            </span>
                        </div>
                    </div>

                    <table className="w-full text-[11px]">
                        <thead>
                            <tr className="border-b border-dark/20 text-left">
                                <th className="py-1 font-bold">Item</th>
                                <th className="py-1 text-right font-bold">Qty</th>
                                <th className="py-1 text-right font-bold">Amt</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-dark/10">
                            {items.map((item, idx) => (
                                <tr key={`${item.itemId || idx}-${idx}`}>
                                    <td className="py-1.5 pr-2">
                                        {item.name}
                                        {item.notes ? <span className="block text-[10px] text-dark/55">{item.notes}</span> : null}
                                    </td>
                                    <td className="py-1.5 text-right">{item.quantity}</td>
                                    <td className="py-1.5 text-right font-semibold">
                                        ₹{roundMoney(Number(item.price) * Number(item.quantity))}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>

                    <div className="border-t border-dashed border-dark/25 pt-3 space-y-1 text-[11px]">
                        {gst && (
                            <>
                                <div className="flex justify-between text-dark/75">
                                    <span>Taxable Value</span>
                                    <span>₹{roundMoney(gst.taxableAmount)}</span>
                                </div>
                                <div className="flex justify-between text-dark/75">
                                    <span>CGST ({gst.cgstRate}%)</span>
                                    <span>₹{roundMoney(gst.cgstAmount)}</span>
                                </div>
                                <div className="flex justify-between text-dark/75">
                                    <span>SGST ({gst.sgstRate}%)</span>
                                    <span>₹{roundMoney(gst.sgstAmount)}</span>
                                </div>
                            </>
                        )}
                        <div className="flex justify-between text-sm font-extrabold pt-1.5 border-t border-dark/20">
                            <span>GRAND TOTAL</span>
                            <span>₹{roundMoney(order.totalAmount)}</span>
                        </div>
                    </div>

                    <p className="text-center text-[10px] text-dark/60 pt-2 border-t border-dashed border-dark/20">
                        {gst
                            ? `Menu prices are inclusive of ${gst.rate}% GST. Thank you for dining with us!`
                            : 'Thank you for dining with us!'}
                    </p>
                </div>

                <div className="px-5 py-4 bg-cream/40 border-t border-wood/10 flex gap-2 print:hidden">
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
