'use client';

import { ChevronRight } from 'lucide-react';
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
                <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
                    <div className="bg-white w-full max-w-md rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl animate-in slide-in-from-bottom-full duration-300 max-h-[92vh] max-h-[92dvh] overflow-y-auto">
                        <div className="flex justify-between items-center mb-4">
                            <div>
                                <h2 className="text-2xl font-bold text-dark">Your Cart</h2>
                                <p className="text-xs text-wood font-medium">{tableLabel}</p>
                            </div>
                            <button type="button" aria-label="Close cart" onClick={onCloseCart} className="bg-gray-100 p-2 rounded-full text-dark">
                                <ChevronRight className="rotate-90" />
                            </button>
                        </div>

                        <div className="max-h-[30vh] overflow-y-auto mb-4 pr-2 space-y-3">
                            {cart.map((item) => (
                                <div key={item.itemId} className="py-3 border-b border-gray-100 last:border-0">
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

                        <div className="space-y-3 mb-4">
                            <input
                                type="text"
                                aria-label="Your name (optional)"
                                value={customerName}
                                onChange={(e) => onCustomerNameChange(e.target.value)}
                                placeholder="Your name (optional)"
                                className="w-full text-sm px-3 py-2 rounded-xl border border-wood/20 focus:border-wood focus:outline-none text-dark bg-cream/20"
                            />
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
                                        aria-pressed={paymentMethod === 'counter'}
                                        onClick={() => onPaymentMethodChange('counter')}
                                        className={`p-3 rounded-xl border text-left transition-all ${paymentMethod === 'counter'
                                            ? 'border-wood bg-cream/70 ring-2 ring-wood/20'
                                            : 'border-wood/15 bg-white hover:bg-cream/30'
                                            }`}
                                    >
                                        <p className="text-xs font-bold text-dark">Pay at counter / waiter</p>
                                        <p className="text-[11px] text-dark/55 mt-0.5">Cash or card with staff</p>
                                    </button>
                                    {tableInfo?.upiEnabled && (
                                        <button
                                            type="button"
                                            aria-pressed={paymentMethod === 'upi'}
                                            onClick={() => onPaymentMethodChange('upi')}
                                            className={`p-3 rounded-xl border text-left transition-all ${paymentMethod === 'upi'
                                                ? 'border-wood bg-cream/70 ring-2 ring-wood/20'
                                                : 'border-wood/15 bg-white hover:bg-cream/30'
                                                }`}
                                        >
                                            <p className="text-xs font-bold text-dark">Pay online (UPI)</p>
                                            <p className="text-[11px] text-dark/55 mt-0.5 truncate">
                                                {tableInfo?.upiId ? tableInfo.upiId : 'QR / UPI app + UTR'}
                                            </p>
                                        </button>
                                    )}
                                </div>
                            </div>

                            {tableInfo?.orderCodeRequired && paymentMethod === 'counter' && (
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

                        {orderError && (
                            <div className="mb-3 text-xs text-red-600 bg-red-50 px-3 py-2 rounded-lg">
                                {orderError}
                            </div>
                        )}

                        <button
                            type="button"
                            onClick={onPlaceOrder}
                            disabled={orderStatus === 'processing'}
                            className="w-full bg-wood text-cream py-4 rounded-xl font-bold text-lg hover:brightness-110 active:scale-[0.98] transition-all flex justify-center items-center gap-2 shadow-lg shadow-wood/20 disabled:opacity-70"
                        >
                            {orderStatus === 'processing'
                                ? 'Placing Order...'
                                : paymentMethod === 'upi' && tableInfo?.upiEnabled
                                    ? `Continue to UPI Pay • ₹${cartTotal}`
                                    : `Place Order • ₹${cartTotal}`}
                        </button>
                    </div>
                </div>
            )}
        </>
    );
}
