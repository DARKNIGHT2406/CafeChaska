'use client';

import Link from 'next/link';
import { Check, ChevronRight } from 'lucide-react';
import { roundMoney } from '@/hooks/useTableScanOrders';
import { formatTableLabel } from '@/lib/tableOrderStorage';

export default function CartDrawerModal({
    cart,
    cartCount,
    cartTotal,
    displayTable,
    isCartOpen,
    onOpenCart,
    onCloseCart,
    onUpdateQuantity,
    onItemNote,
    customerName,
    onCustomerNameChange,
    orderNotes,
    onOrderNotesChange,
    tableInfo,
    paymentMethod,
    onPaymentMethodChange,
    orderCode,
    onOrderCodeChange,
    orderError,
    orderStatus,
    onPlaceOrder,
}) {
    const tableLabel = formatTableLabel(displayTable);
    const isUpiSelected = Boolean(tableInfo?.upiEnabled && paymentMethod === 'upi');
    const isCounterSelected = !isUpiSelected;

    return (
        <>
            {cart.length > 0 && (
                <div className="fixed bottom-4 left-4 right-4 z-40">
                    <div className="bg-wood text-cream rounded-xl p-4 shadow-xl shadow-wood/30 flex justify-between items-center animate-in slide-in-from-bottom-10 fade-in duration-300">
                        <div className="flex flex-col">
                            <span className="text-xs font-medium text-cream/70 uppercase tracking-wider">{cartCount} Item{cartCount === 1 ? '' : 's'} • {tableLabel}</span>
                            <span className="font-bold text-lg">₹{cartTotal}</span>
                        </div>
                        <button
                            type="button"
                            onClick={onOpenCart}
                            className="bg-white text-wood px-6 py-2 rounded-lg font-bold text-sm flex items-center gap-2 hover:bg-cream transition-colors"
                        >
                            View Cart <ChevronRight size={16} />
                        </button>
                    </div>
                </div>
            )}

            {isCartOpen && (
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-label="Your Cart"
                    onClick={onCloseCart}
                    onKeyDown={(e) => {
                        if (e.key === 'Escape') onCloseCart();
                    }}
                    className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
                >
                    <div
                        onClick={(e) => e.stopPropagation()}
                        className="bg-white w-full max-w-md rounded-t-3xl sm:rounded-3xl p-5 sm:p-6 shadow-2xl animate-in slide-in-from-bottom-full duration-300 max-h-[92vh] max-h-[92dvh] flex flex-col overflow-hidden"
                    >
                        <div className="flex justify-between items-center mb-3 shrink-0">
                            <div>
                                <h2 className="text-2xl font-bold text-dark">Your Cart</h2>
                                <p className="text-xs text-wood font-medium">{tableLabel}</p>
                            </div>
                            <button type="button" aria-label="Close cart" onClick={onCloseCart} className="bg-gray-100 p-2 rounded-full text-dark">
                                <ChevronRight className="rotate-90" />
                            </button>
                        </div>

                        <div className="flex-1 overflow-y-auto pr-1 space-y-4">
                            <div className="space-y-3">
                                {cart.map((item) => (
                                    <div key={item.itemId} className="py-2.5 border-b border-gray-100 last:border-0">
                                        <div className="flex justify-between items-center">
                                            <div>
                                                <p className="font-bold text-dark">{item.name}</p>
                                                <p className="text-sm text-gray-500">₹{roundMoney(item.price * item.quantity)}</p>
                                            </div>
                                            <div className="flex items-center gap-3 bg-cream rounded-lg px-2 py-1">
                                                <button type="button" aria-label={`Decrease quantity of ${item.name}`} onClick={() => onUpdateQuantity(item.itemId, -1)} className="text-wood px-2 py-1 font-bold">-</button>
                                                <span className="text-sm font-bold w-4 text-center">{item.quantity}</span>
                                                <button type="button" aria-label={`Increase quantity of ${item.name}`} onClick={() => onUpdateQuantity(item.itemId, 1)} className="text-wood px-2 py-1 font-bold">+</button>
                                            </div>
                                        </div>
                                        <input
                                            type="text"
                                            aria-label={`Special note for ${item.name}`}
                                            value={item.notes || ''}
                                            onChange={(e) => onItemNote(item.itemId, e.target.value)}
                                            placeholder="Item note (e.g., extra hot, no ice)..."
                                            className="mt-2 w-full text-xs px-3 py-1.5 rounded-lg bg-gray-50 border border-gray-200 focus:border-wood focus:outline-none text-dark"
                                        />
                                    </div>
                                ))}
                            </div>

                            <div className="space-y-3">
                                <input
                                    type="text"
                                    aria-label="Your name (optional)"
                                    value={customerName}
                                    onChange={(e) => onCustomerNameChange(e.target.value)}
                                    placeholder="Your name (optional)"
                                    className="w-full text-sm px-3 py-2 rounded-xl border border-wood/20 focus:border-wood focus:outline-none text-dark bg-cream/20"
                                />
                                <p className="text-[11px] text-dark/55 px-1">
                                    Your name and order are shared with this cafe. See{' '}
                                    <Link href="/privacy" className="text-wood font-semibold hover:underline">
                                        Privacy Policy
                                    </Link>
                                    .
                                </p>
                                <textarea
                                    rows={2}
                                    aria-label="Special kitchen instructions for this order"
                                    value={orderNotes}
                                    onChange={(e) => onOrderNotesChange(e.target.value)}
                                    placeholder="Special kitchen instructions for this order (optional)..."
                                    className="w-full text-sm px-3 py-2 rounded-xl border border-wood/20 focus:border-wood focus:outline-none text-dark bg-cream/20 resize-none"
                                />

                                <div className="pt-1">
                                    <p className="text-xs font-bold text-dark/75 mb-2 uppercase tracking-wide">Payment Method</p>
                                    <div className={`grid gap-2 ${tableInfo?.upiEnabled ? 'grid-cols-2' : 'grid-cols-1'}`}>
                                        <button
                                            type="button"
                                            aria-pressed={isCounterSelected}
                                            onClick={() => onPaymentMethodChange('counter')}
                                            className={`p-3 rounded-xl border text-left transition-all relative ${isCounterSelected
                                                ? 'border-wood bg-cream/80 ring-2 ring-wood/25'
                                                : 'border-wood/15 bg-white hover:bg-cream/30'
                                                }`}
                                        >
                                            <div className="flex items-start justify-between gap-1.5">
                                                <p className="text-xs font-bold text-dark">Pay at counter / waiter</p>
                                                <span className={`w-4 h-4 rounded-full flex items-center justify-center shrink-0 border ${isCounterSelected ? 'bg-wood border-wood text-cream' : 'border-wood/30 bg-white'}`}>
                                                    {isCounterSelected && <Check size={10} strokeWidth={3} />}
                                                </span>
                                            </div>
                                            <p className="text-[11px] text-dark/55 mt-0.5">Cash or card with staff</p>
                                        </button>
                                        {tableInfo?.upiEnabled && (
                                            <button
                                                type="button"
                                                aria-pressed={isUpiSelected}
                                                onClick={() => onPaymentMethodChange('upi')}
                                                className={`p-3 rounded-xl border text-left transition-all relative ${isUpiSelected
                                                    ? 'border-wood bg-cream/80 ring-2 ring-wood/25'
                                                    : 'border-wood/15 bg-white hover:bg-cream/30'
                                                    }`}
                                            >
                                                <div className="flex items-start justify-between gap-1.5">
                                                    <p className="text-xs font-bold text-dark">Pay online (UPI)</p>
                                                    <span className={`w-4 h-4 rounded-full flex items-center justify-center shrink-0 border ${isUpiSelected ? 'bg-wood border-wood text-cream' : 'border-wood/30 bg-white'}`}>
                                                        {isUpiSelected && <Check size={10} strokeWidth={3} />}
                                                    </span>
                                                </div>
                                                <p className="text-[11px] text-dark/55 mt-0.5 truncate">
                                                    {tableInfo?.upiId ? tableInfo.upiId : 'QR / UPI app + UTR'}
                                                </p>
                                            </button>
                                        )}
                                    </div>
                                    <p className="text-[11px] text-wood font-medium mt-1.5">
                                        {isUpiSelected
                                            ? 'UPI selected — tap "Continue to UPI Pay" below to open QR / UPI app.'
                                            : 'Pay at counter selected — tap "Place Order" below to send your order.'}
                                    </p>
                                </div>

                                {tableInfo?.orderCodeRequired && isCounterSelected && (
                                    <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-3 space-y-1.5">
                                        <label htmlFor="daily-order-code" className="block text-xs font-bold text-amber-900">
                                            Today&apos;s 4-Digit Cafe Order Code
                                        </label>
                                        <input
                                            id="daily-order-code"
                                            type="text"
                                            inputMode="numeric"
                                            maxLength={4}
                                            value={orderCode}
                                            onChange={(e) => onOrderCodeChange(e.target.value.replace(/\D/g, '').slice(0, 4))}
                                            placeholder="Enter 4-digit code shown inside the cafe"
                                            className="w-full px-3 py-2 rounded-lg border border-amber-300 bg-white text-dark font-mono text-sm tracking-widest focus:border-wood focus:outline-none"
                                        />
                                        <p className="text-[11px] text-amber-900/80">
                                            Required for Pay-at-Counter orders. Ask your waiter or check the counter board.
                                        </p>
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="pt-3 mt-3 border-t border-wood/10 bg-white shrink-0">
                            {orderError && (
                                <div className="mb-3 text-xs text-red-600 bg-red-50 px-3 py-2 rounded-lg">
                                    {orderError}
                                </div>
                            )}

                            <button
                                type="button"
                                onClick={onPlaceOrder}
                                disabled={orderStatus === 'processing' || cart.length === 0}
                                className="w-full bg-wood text-cream py-3.5 sm:py-4 rounded-xl font-bold text-base sm:text-lg hover:brightness-110 active:scale-[0.98] transition-all flex justify-center items-center gap-2 shadow-lg shadow-wood/20 disabled:opacity-70"
                            >
                                {orderStatus === 'processing'
                                    ? 'Placing Order...'
                                    : isUpiSelected
                                        ? `Continue to UPI Pay • ₹${cartTotal}`
                                        : `Place Order (Pay at Counter) • ₹${cartTotal}`}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}
