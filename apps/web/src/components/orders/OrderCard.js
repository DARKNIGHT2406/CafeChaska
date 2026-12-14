'use client';

import { Bell, CheckCircle2, Clock, Flame, Printer, QrCode, ShieldAlert, XCircle } from 'lucide-react';
import { formatElapsedTime, isConfirmedKitchen, isUnconfirmedCounter, isUnpaidOnlineUpi } from '@/lib/orderUiHelpers';

export default function OrderCard({ order, nowMs, isUpdating, onUpdateOrder, onOpenBill }) {
    const isAwaitingPayment = isUnpaidOnlineUpi(order);
    const isCounterUnconfirmed = isUnconfirmedCounter(order);
    const isKitchenPending = isConfirmedKitchen(order);
    const isPreparing = order.status === 'preparing' && !isAwaitingPayment;
    const isReady = order.status === 'ready' && !isAwaitingPayment;
    const isUpi = order.paymentMethod === 'upi';

    const paymentBadgeClass =
        order.paymentStatus === 'paid'
            ? 'bg-green-100 text-green-700'
            : order.paymentStatus === 'claimed'
                ? 'bg-amber-100 text-amber-800 border border-amber-300'
                : order.paymentStatus === 'rejected' || order.paymentStatus === 'expired' || order.paymentStatus === 'failed'
                    ? 'bg-red-100 text-red-700'
                    : 'bg-gray-100 text-gray-700';

    return (
        <div
            className={`bg-white rounded-2xl p-5 shadow-sm border transition-all flex flex-col justify-between ${isCounterUnconfirmed || isKitchenPending || (isAwaitingPayment && order.paymentStatus === 'claimed')
                ? 'border-amber-400 ring-2 ring-amber-200/70'
                : 'border-wood/10'
                }`}
        >
            <div>
                <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-wood/10">
                    <div className="flex items-center gap-3">
                        <span className={`px-3.5 py-1.5 rounded-xl font-extrabold text-sm tracking-wide ${isCounterUnconfirmed || isKitchenPending
                            ? 'bg-amber-500 text-white'
                            : 'bg-wood text-cream'
                            }`}>
                            Table {order.tableNumber || order.tableId?.slice(0, 4)}
                        </span>
                        <div>
                            <p className="text-xs font-mono text-dark/60">
                                Order #{order.id?.slice(0, 8).toUpperCase()}
                            </p>
                            <p className="text-xs text-dark/50">
                                Guest: <span className="font-medium text-dark/80">{order.customerName || 'Guest'}</span>
                            </p>
                        </div>
                    </div>

                    <div className="text-right">
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-dark/60 bg-cream px-2.5 py-1 rounded-full">
                            <Clock size={12} />
                            {formatElapsedTime(order.createdAt, nowMs)}
                        </span>
                        <div className="mt-1">
                            <span className="text-[11px] uppercase tracking-wider font-bold text-wood/70">
                                {order.status}
                            </span>
                        </div>
                    </div>
                </div>

                <div className="py-4 space-y-2.5">
                    {(order.items || []).map((item, idx) => (
                        <div key={`${item.itemId}-${idx}`} className="flex justify-between items-start gap-3 text-sm">
                            <div className="min-w-0">
                                <p className="font-semibold text-dark">
                                    <span className="text-wood font-bold mr-1.5">{item.quantity}×</span>
                                    {item.name}
                                </p>
                                {item.notes && (
                                    <p className="text-xs text-amber-700 bg-amber-50 px-2 py-0.5 rounded mt-1 inline-block">
                                        Note: {item.notes}
                                    </p>
                                )}
                            </div>
                            <span className="font-medium text-dark/80 shrink-0">
                                ₹{Math.round((Number(item.price) * Number(item.quantity)) * 100) / 100}
                            </span>
                        </div>
                    ))}

                    {order.notes && (
                        <div className="mt-3 p-2.5 rounded-xl bg-cream/60 border border-wood/15 text-xs text-dark/80">
                            <span className="font-bold text-wood">Kitchen Note:</span> {order.notes}
                        </div>
                    )}
                </div>
            </div>

            <div className="pt-4 border-t border-wood/10 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <span className="text-xs text-dark/50 block">Total Amount</span>
                        <span className="text-xl font-extrabold text-wood">₹{order.totalAmount}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            onClick={() => onOpenBill(order)}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-wood hover:bg-cream border border-wood/20 px-2.5 py-1 rounded-lg transition-colors"
                        >
                            <Printer size={13} />
                            Bill
                        </button>
                        <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold uppercase tracking-wide ${isUpi ? 'bg-indigo-50 text-indigo-700 border border-indigo-200' : 'bg-cream text-wood border border-wood/15'}`}>
                            {isUpi ? 'UPI Online' : 'Counter / Waiter'}
                        </span>
                        <span className={`px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wide ${paymentBadgeClass}`}>
                            Payment: {order.paymentStatus || 'pending'}
                        </span>
                        {!isUpi && order.paymentStatus !== 'paid' && order.status !== 'cancelled' && (
                            <button
                                type="button"
                                disabled={isUpdating}
                                onClick={() => onUpdateOrder(order.id, { paymentStatus: 'paid' })}
                                className="text-xs font-semibold text-green-700 hover:bg-green-50 border border-green-200 px-2.5 py-1 rounded-lg transition-colors disabled:opacity-50"
                            >
                                Mark Paid
                            </button>
                        )}
                    </div>
                </div>

                {isUpi && (
                    <div className="p-3 rounded-xl bg-indigo-50/60 border border-indigo-200 text-xs space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-dark/80">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-900">
                                <QrCode size={14} />
                                Ref: <span className="font-mono">{order.paymentReference || 'N/A'}</span>
                            </span>
                            <span>
                                UTR:{' '}
                                {order.paymentUtr ? (
                                    <span className="inline-flex flex-wrap items-center gap-1.5">
                                        <span className="font-mono font-bold text-dark bg-white px-2 py-0.5 rounded border border-indigo-200">
                                            {order.paymentUtr}
                                        </span>
                                        {order.expiresAt &&
                                            order.paymentClaimedAt &&
                                            new Date(order.paymentClaimedAt).getTime() > new Date(order.expiresAt).getTime() && (
                                                <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 font-semibold text-[10px] uppercase">
                                                    Late UTR
                                                </span>
                                            )}
                                    </span>
                                ) : (
                                    <span className="text-dark/50 italic">Not submitted yet</span>
                                )}
                            </span>
                        </div>
                        {isAwaitingPayment && (
                            <div className="flex items-start gap-2 text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-2">
                                <ShieldAlert size={15} className="shrink-0 mt-0.5 text-amber-600" />
                                <span>
                                    <strong>Self-reported UTR:</strong> verify <strong>₹{order.totalAmount}</strong> in your bank or UPI merchant app before approving — never trust customer screenshots alone.
                                </span>
                            </div>
                        )}
                    </div>
                )}

                {isAwaitingPayment && (
                    <div className="flex flex-wrap gap-2">
                        <button
                            type="button"
                            disabled={isUpdating}
                            onClick={() => onUpdateOrder(order.id, { action: 'approve_payment' })}
                            className="flex-1 inline-flex items-center justify-center gap-2 bg-green-600 text-white py-2.5 px-4 rounded-xl font-semibold text-sm hover:bg-green-700 transition-colors disabled:opacity-60"
                        >
                            <CheckCircle2 size={16} />
                            Payment received
                        </button>
                        <button
                            type="button"
                            disabled={isUpdating}
                            onClick={() => onUpdateOrder(order.id, { action: 'reject_payment' })}
                            className="inline-flex items-center justify-center gap-1.5 text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 py-2.5 px-4 rounded-xl font-semibold text-sm transition-colors disabled:opacity-60"
                        >
                            <XCircle size={16} />
                            Reject
                        </button>
                    </div>
                )}

                <div className="flex flex-wrap gap-2">
                    {isCounterUnconfirmed && (
                        <>
                            <button
                                type="button"
                                disabled={isUpdating}
                                onClick={() => onUpdateOrder(order.id, { status: 'confirmed' })}
                                className="flex-1 inline-flex items-center justify-center gap-2 bg-wood text-cream py-2.5 px-4 rounded-xl font-semibold text-sm hover:opacity-90 transition-opacity disabled:opacity-60"
                            >
                                <CheckCircle2 size={16} />
                                Confirm for Kitchen
                            </button>
                            <button
                                type="button"
                                disabled={isUpdating}
                                onClick={() => onUpdateOrder(order.id, { status: 'preparing' })}
                                className="inline-flex items-center justify-center gap-2 bg-amber-600 text-white py-2.5 px-4 rounded-xl font-semibold text-sm hover:bg-amber-700 transition-colors disabled:opacity-60"
                            >
                                <Flame size={16} />
                                Start Preparing
                            </button>
                            <button
                                type="button"
                                disabled={isUpdating}
                                onClick={() => onUpdateOrder(order.id, { status: 'cancelled' })}
                                className="inline-flex items-center justify-center gap-1.5 text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 py-2.5 px-4 rounded-xl font-semibold text-sm transition-colors disabled:opacity-60"
                            >
                                <XCircle size={16} />
                                Cancel
                            </button>
                        </>
                    )}

                    {isKitchenPending && (
                        <>
                            <button
                                type="button"
                                disabled={isUpdating}
                                onClick={() => onUpdateOrder(order.id, { status: 'preparing' })}
                                className="flex-1 inline-flex items-center justify-center gap-2 bg-wood text-cream py-2.5 px-4 rounded-xl font-semibold text-sm hover:opacity-90 transition-opacity disabled:opacity-60"
                            >
                                <Flame size={16} />
                                Accept & Prepare
                            </button>
                            <button
                                type="button"
                                disabled={isUpdating}
                                onClick={() => onUpdateOrder(order.id, { status: 'cancelled' })}
                                className="inline-flex items-center justify-center gap-1.5 text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 py-2.5 px-4 rounded-xl font-semibold text-sm transition-colors disabled:opacity-60"
                            >
                                <XCircle size={16} />
                                Cancel
                            </button>
                        </>
                    )}

                    {isPreparing && (
                        <>
                            <button
                                type="button"
                                disabled={isUpdating}
                                onClick={() => onUpdateOrder(order.id, { status: 'ready' })}
                                className="flex-1 inline-flex items-center justify-center gap-2 bg-amber-600 text-white py-2.5 px-4 rounded-xl font-semibold text-sm hover:bg-amber-700 transition-colors disabled:opacity-60"
                            >
                                <Bell size={16} />
                                Mark Ready
                            </button>
                            <button
                                type="button"
                                disabled={isUpdating}
                                onClick={() => onUpdateOrder(order.id, { status: 'cancelled' })}
                                className="inline-flex items-center justify-center gap-1.5 text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 py-2.5 px-4 rounded-xl font-semibold text-sm transition-colors disabled:opacity-60"
                            >
                                <XCircle size={16} />
                                Cancel
                            </button>
                        </>
                    )}

                    {isReady && (
                        <button
                            type="button"
                            disabled={isUpdating}
                            onClick={() =>
                                onUpdateOrder(
                                    order.id,
                                    order.paymentStatus === 'paid'
                                        ? { status: 'completed' }
                                        : { status: 'completed', paymentStatus: 'paid' }
                                )
                            }
                            className="flex-1 inline-flex items-center justify-center gap-2 bg-green-600 text-white py-2.5 px-4 rounded-xl font-semibold text-sm hover:bg-green-700 transition-colors disabled:opacity-60"
                        >
                            <CheckCircle2 size={16} />
                            Complete Order
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}
