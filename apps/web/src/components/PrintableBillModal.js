'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X } from 'lucide-react';
import { API_URL } from '@/config';
import { getAuthHeaders } from '@/lib/cafeAuth';
import { formatBillIstDateTime, getBillPaymentSummary, roundMoneyText } from '@/lib/billFormatters';

const subscribeNoop = () => () => {};
const getIsBrowser = () => typeof document !== 'undefined';
const getIsServer = () => false;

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
    const [paperSize, setPaperSize] = useState('80mm'); // '80mm' | '58mm' | 'a4'
    const [logoFailed, setLogoFailed] = useState(false);
    const isBrowser = useSyncExternalStore(subscribeNoop, getIsBrowser, getIsServer);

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

    const is58mm = paperSize === '58mm';
    const isA4 = paperSize === 'a4';
    const sheetWidthClass = isA4
        ? 'max-w-[680px] p-5 sm:p-6 text-xs'
        : is58mm
            ? 'max-w-[230px] p-2.5 text-[10px]'
            : 'max-w-[304px] p-3.5 text-[11px]';

    const modalContent = (
        <div
            className="fixed inset-0 z-50 bg-dark/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 print:static print:inset-auto print:block print:bg-transparent print:backdrop-blur-none print:p-0"
            role="dialog"
            aria-modal="true"
            aria-label="Printable Bill"
        >
            <div className={`bg-white rounded-3xl shadow-2xl border border-wood/15 w-full ${isA4 ? 'max-w-lg' : 'max-w-sm'} overflow-hidden flex flex-col max-h-[92vh] print:max-h-none print:max-w-none print:shadow-none print:border-0 print:rounded-none print:overflow-visible`}>
                <div className="px-5 py-3.5 border-b border-wood/10 flex items-center justify-between gap-2 shrink-0 print:hidden">
                    <h2 className="text-sm font-bold text-dark">
                        {gst ? 'Tax Invoice' : 'Bill / Receipt'}
                    </h2>
                    <div className="flex items-center gap-2">
                        <div className="inline-flex rounded-lg border border-wood/20 p-0.5 text-[11px] bg-cream/40" role="group" aria-label="Paper width">
                            <button
                                type="button"
                                onClick={() => setPaperSize('58mm')}
                                className={`px-2 py-0.5 rounded-md font-semibold transition-colors ${is58mm ? 'bg-wood text-cream' : 'text-dark/70'}`}
                            >
                                58mm
                            </button>
                            <button
                                type="button"
                                onClick={() => setPaperSize('80mm')}
                                className={`px-2 py-0.5 rounded-md font-semibold transition-colors ${paperSize === '80mm' ? 'bg-wood text-cream' : 'text-dark/70'}`}
                            >
                                80mm
                            </button>
                            <button
                                type="button"
                                onClick={() => setPaperSize('a4')}
                                className={`px-2 py-0.5 rounded-md font-semibold transition-colors ${isA4 ? 'bg-wood text-cream' : 'text-dark/70'}`}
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
                        className={`space-y-2.5 font-mono text-dark bg-white mx-auto leading-snug ${sheetWidthClass}`}
                    >
                        <header className="text-center border-b border-dashed border-dark/40 pb-2 space-y-1">
                            {showLogo && (
                                <div className="flex justify-center pb-0.5 print:hidden">
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                        src={cafeLogoUrl}
                                        alt={`${displayCafe} logo`}
                                        onError={() => setLogoFailed(true)}
                                        className="w-10 h-10 rounded-lg object-cover border border-dark/10"
                                    />
                                </div>
                            )}
                            <p className={`font-extrabold tracking-tight uppercase break-words ${is58mm ? 'text-xs' : 'text-sm'}`}>
                                {displayCafe}
                            </p>
                            {cafeContact ? (
                                <p className="text-[10px] text-dark/80 break-words leading-tight">{cafeContact}</p>
                            ) : null}
                            {gst?.gstin ? (
                                <p className="text-[10px] font-semibold">GSTIN: {gst.gstin}</p>
                            ) : null}
                            <p className="text-[10px] font-bold uppercase tracking-widest pt-0.5">
                                {gst ? 'TAX INVOICE' : 'BILL / RECEIPT'}
                            </p>
                        </header>

                        <section aria-label="Invoice Metadata" className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] border-b border-dashed border-dark/40 pb-2">
                            {invoiceNumber ? (
                                <>
                                    <span className="text-dark/70">Invoice No</span>
                                    <span className="text-right font-bold break-all">{invoiceNumber}</span>
                                </>
                            ) : null}
                            <span className="text-dark/70">Date</span>
                            <span className="text-right">{formatBillIstDateTime(order.createdAt)}</span>
                            <span className="text-dark/70">Table</span>
                            <span className="text-right font-bold">{displayTable}</span>
                            <span className="text-dark/70">Payment</span>
                            <span className="text-right font-bold">
                                {paymentSummary.statusLabel} ({paymentSummary.methodLabel})
                            </span>
                        </section>

                        <table className={`w-full table-fixed border-collapse ${is58mm ? 'text-[9.5px]' : 'text-[10.5px]'}`}>
                            <thead>
                                <tr className="border-b border-dark/40 text-left">
                                    <th className={`py-1 pr-1 font-bold ${is58mm ? 'w-[42%]' : 'w-[46%]'}`}>Item</th>
                                    <th className={`py-1 px-0.5 text-right font-bold ${is58mm ? 'w-[14%]' : 'w-[12%]'}`}>Qty</th>
                                    <th className="py-1 px-0.5 text-right font-bold w-[20%]">Rate (₹)</th>
                                    <th className={`py-1 pl-0.5 text-right font-bold ${is58mm ? 'w-[24%]' : 'w-[22%]'}`}>Total (₹)</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-dark/15">
                                {items.map((item, idx) => {
                                    const qty = Number(item.quantity) || 0;
                                    const unitPrice = Number(item.price) || 0;
                                    const lineTotal = unitPrice * qty;
                                    return (
                                        <tr key={`${item.itemId || idx}-${idx}`} className="align-top">
                                            <td className="py-1 pr-1 break-words">
                                                <span className="font-semibold text-dark">{item.name}</span>
                                                {item.variant ? (
                                                    <span className="block text-[9px] text-dark/70">{item.variant}</span>
                                                ) : null}
                                                {item.notes ? (
                                                    <span className="block text-[9px] text-dark/60 italic">{item.notes}</span>
                                                ) : null}
                                            </td>
                                            <td className="py-1 px-0.5 text-right tabular-nums">{qty}</td>
                                            <td className="py-1 px-0.5 text-right tabular-nums">{roundMoneyText(unitPrice)}</td>
                                            <td className="py-1 pl-0.5 text-right tabular-nums font-semibold">{roundMoneyText(lineTotal)}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>

                        <section aria-label="Totals Breakdown" className="border-t border-dashed border-dark/40 pt-2">
                            <div className="w-full space-y-0.5 text-[10px]">
                                <div className="flex justify-between text-dark/80">
                                    <span>{gst ? 'Taxable Subtotal' : 'Subtotal'}</span>
                                    <span className="tabular-nums">₹{roundMoneyText(subtotalValue)}</span>
                                </div>
                                {gst && (
                                    <>
                                        <div className="flex justify-between text-dark/80">
                                            <span>CGST ({gst.cgstRate}%)</span>
                                            <span className="tabular-nums">₹{roundMoneyText(gst.cgstAmount)}</span>
                                        </div>
                                        <div className="flex justify-between text-dark/80">
                                            <span>SGST ({gst.sgstRate}%)</span>
                                            <span className="tabular-nums">₹{roundMoneyText(gst.sgstAmount)}</span>
                                        </div>
                                    </>
                                )}
                                {Math.abs(roundingDelta) >= 0.005 && (
                                    <div className="flex justify-between text-dark/75">
                                        <span>Rounding</span>
                                        <span className="tabular-nums">
                                            {roundingDelta > 0 ? '+' : ''}₹{roundMoneyText(roundingDelta)}
                                        </span>
                                    </div>
                                )}
                                <div className="flex justify-between text-xs font-extrabold pt-1 mt-0.5 border-t border-dark/40 text-dark">
                                    <span>TOTAL</span>
                                    <span className="tabular-nums">₹{roundMoneyText(order.totalAmount)}</span>
                                </div>
                            </div>
                        </section>

                        {gst && (
                            <footer className="text-center text-[9px] text-dark/70 pt-1.5 border-t border-dashed border-dark/30">
                                <p>Incl. {gst.rate}% GST ({gst.cgstRate}% CGST + {gst.sgstRate}% SGST)</p>
                            </footer>
                        )}
                    </div>
                </div>

                <div className="px-5 py-3.5 bg-cream/40 border-t border-wood/10 flex gap-2 shrink-0 print:hidden">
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

    if (isBrowser && typeof document !== 'undefined' && document.body) {
        return createPortal(<div id="printable-bill-portal">{modalContent}</div>, document.body);
    }

    return modalContent;
}
