'use client';

import { useState, useSyncExternalStore } from 'react';
import Image from 'next/image';
import {
    CheckCircle2,
    Clock,
    Copy,
    Download,
    ExternalLink,
    Printer,
    RefreshCw,
    ShieldAlert,
    Smartphone,
    Store,
} from 'lucide-react';
import CafeBrandLogo from '@/components/CafeBrandLogo';
import PrintableBillModal from '@/components/PrintableBillModal';
import { roundMoney } from '@/hooks/useTableScanOrders';
import { ORDER_STEPS, formatTableLabel, getOrderStatusLabel } from '@/lib/tableOrderStorage';
import { buildUpiAppUris, detectClientDevicePlatform, LATE_UTR_GRACE_MINUTES, LATE_UTR_GRACE_MS } from '@/lib/upi';

const subscribeClientPlatform = () => () => {};
const getClientPlatformSnapshot = () =>
    typeof navigator === 'undefined'
        ? 'android'
        : detectClientDevicePlatform(navigator.userAgent, navigator.maxTouchPoints);
const getServerPlatformSnapshot = () => 'android';

export default function OrderStatusView({
    tableInfo,
    displayCafeName,
    displayTable,
    placedOrder,
    trackedOrders,
    upiPayload,
    utrInput,
    onUtrChange,
    utrSubmitting,
    utrError,
    onSubmitUtr,
    copiedUpi,
    onCopyUpi,
    refreshingOrder,
    onManualRefresh,
    nowMs,
    onSelectOrder,
    onReturnToMenu,
    onDismissOrder,
}) {
    const [showBillModal, setShowBillModal] = useState(false);
    const platform = useSyncExternalStore(
        subscribeClientPlatform,
        getClientPlatformSnapshot,
        getServerPlatformSnapshot
    );
    const [copiedAmount, setCopiedAmount] = useState(false);

    const handleCopyAmount = async () => {
        if (!upiPayload?.amount) return;
        const formatted = Number(upiPayload.amount).toFixed(2);
        try {
            if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(formatted);
            } else if (typeof document !== 'undefined') {
                const ta = document.createElement('textarea');
                ta.value = formatted;
                ta.setAttribute('readonly', '');
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                document.execCommand('copy');
                document.body.removeChild(ta);
            }
            setCopiedAmount(true);
            setTimeout(() => setCopiedAmount(false), 2000);
        } catch {
            // Clipboard access may be blocked in unprivileged frames
        }
    };

    const upiAppUris = upiPayload ? buildUpiAppUris(upiPayload.upiUri) : null;

    const isUpi = placedOrder.paymentMethod === 'upi';
    const pStatus = placedOrder.paymentStatus || 'pending';
    const expiresAtMs = placedOrder.expiresAt ? new Date(placedOrder.expiresAt).getTime() : null;
    const remainingSec = expiresAtMs ? Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000)) : null;
    const timerMins = remainingSec !== null ? String(Math.floor(remainingSec / 60)).padStart(2, '0') : null;
    const timerSecs = remainingSec !== null ? String(remainingSec % 60).padStart(2, '0') : null;
    const graceDeadlineMs = expiresAtMs ? expiresAtMs + LATE_UTR_GRACE_MS : null;
    const graceRemainingSec = graceDeadlineMs ? Math.max(0, Math.floor((graceDeadlineMs - nowMs) / 1000)) : null;
    const graceMins = graceRemainingSec !== null ? String(Math.floor(graceRemainingSec / 60)).padStart(2, '0') : null;
    const graceSecs = graceRemainingSec !== null ? String(graceRemainingSec % 60).padStart(2, '0') : null;
    const isRejectedOrCancelled = pStatus === 'rejected' || (placedOrder.status === 'cancelled' && pStatus !== 'expired');
    const isExpired = isUpi && !isRejectedOrCancelled && (pStatus === 'expired' || (pStatus === 'pending' && remainingSec === 0));
    const isLateWindowClosed = isExpired && (graceRemainingSec === null || graceRemainingSec === 0);
    const isPaid = pStatus === 'paid';
    const isClaimed = isUpi && pStatus === 'claimed' && !isRejectedOrCancelled;

    const handleDownloadQr = () => {
        if (!upiPayload?.qrCodeData || typeof document === 'undefined') return;
        const filename = `upi-pay-${placedOrder.paymentReference || placedOrder.id.slice(0, 8)}.png`;
        try {
            const parts = String(upiPayload.qrCodeData).split(',');
            if (parts.length === 2 && parts[0].includes(';base64')) {
                const binary = atob(parts[1]);
                const bytes = new Uint8Array(binary.length);
                for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                const blob = new Blob([bytes], { type: 'image/png' });
                const objectUrl = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = objectUrl;
                link.download = filename;
                document.body.appendChild(link);
                link.click();
                document.body.removeChild(link);
                setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
                return;
            }
        } catch {
            // Fall through to direct link download
        }
        const fallback = document.createElement('a');
        fallback.href = upiPayload.qrCodeData;
        fallback.download = filename;
        document.body.appendChild(fallback);
        fallback.click();
        document.body.removeChild(fallback);
    };
    const isAwaitingPay = isUpi && pStatus === 'pending' && !isRejectedOrCancelled && !isExpired;
    const allowUtrEntry = isAwaitingPay || (isExpired && !isLateWindowClosed);
    const tableLabel = formatTableLabel(displayTable);

    return (
        <div className="flex flex-col items-center justify-center min-h-screen bg-cream px-4 py-8 text-center animate-in fade-in zoom-in duration-300">
            <div className="bg-white p-6 rounded-3xl shadow-md border border-wood/10 w-full max-w-sm space-y-5">
                <div className="flex items-center justify-center gap-2.5 pb-3 border-b border-wood/10">
                    <CafeBrandLogo
                        logoUrl={tableInfo?.cafeLogoUrl}
                        cafeName={displayCafeName}
                        sizeClass="w-8 h-8"
                        textClass="text-xs"
                        shapeClass="rounded-lg"
                    />
                    <div className="text-left min-w-0">
                        <p className="text-sm font-bold text-dark truncate leading-tight">{displayCafeName}</p>
                        <p className="text-[10px] uppercase tracking-widest text-wood font-medium">{tableLabel}</p>
                    </div>
                </div>

                {trackedOrders.length > 1 && (
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-hide">
                        {trackedOrders.map((entry) => {
                            const isActive = entry.orderId === placedOrder.id;
                            return (
                                <button
                                    key={entry.orderId}
                                    type="button"
                                    onClick={() => onSelectOrder(entry.orderId, entry.paymentToken)}
                                    className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors ${
                                        isActive
                                            ? 'bg-wood text-cream border-wood'
                                            : 'bg-cream/60 text-dark/75 border-wood/15 hover:bg-cream'
                                    }`}
                                >
                                    #{entry.orderId.slice(0, 6).toUpperCase()}
                                    {entry.totalAmount ? ` • ₹${entry.totalAmount}` : ''}
                                </button>
                            );
                        })}
                    </div>
                )}

                {!isUpi && !isRejectedOrCancelled && (
                    <>
                        <div className="w-16 h-16 mx-auto rounded-full bg-cream flex items-center justify-center text-wood">
                            <Store size={32} />
                        </div>
                        <div>
                            <h1 className="text-2xl font-bold text-dark">
                                {placedOrder.status === 'completed'
                                    ? 'Order completed'
                                    : placedOrder.status === 'ready'
                                        ? 'Order is ready!'
                                        : placedOrder.status === 'preparing'
                                            ? 'Kitchen is preparing your order'
                                            : placedOrder.status === 'confirmed'
                                                ? 'Order confirmed'
                                                : 'Order received, please pay at counter'}
                            </h1>
                            <p className="text-sm text-dark/60 mt-1">
                                {placedOrder.status === 'pending'
                                    ? `Your order has been received. Please settle ₹${placedOrder.totalAmount} with your waiter or at the counter.`
                                    : `Live status: ${getOrderStatusLabel(placedOrder.status)} • ₹${placedOrder.totalAmount}.`}
                            </p>
                        </div>
                    </>
                )}

                {isAwaitingPay && (
                    <>
                        <div className="w-14 h-14 mx-auto rounded-full bg-indigo-50 flex items-center justify-center text-indigo-600">
                            <Smartphone size={28} />
                        </div>
                        <div>
                            <h1 className="text-2xl font-bold text-dark">Pay via UPI</h1>
                            <p className="text-xs text-dark/60 mt-1">
                                Pay ₹{placedOrder.totalAmount} and enter your 12-digit UTR below so staff can confirm your order.
                            </p>
                        </div>

                        {remainingSec !== null && (
                            <div className="bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2.5 text-left space-y-1">
                                <div className="flex items-center justify-between text-xs font-bold text-amber-900">
                                    <span className="inline-flex items-center gap-1.5">
                                        <Clock size={14} className="text-amber-600" />
                                        Payment timer
                                    </span>
                                    <span className="font-mono text-sm bg-white px-2 py-0.5 rounded border border-amber-300">
                                        {timerMins}:{timerSecs}
                                    </span>
                                </div>
                                <p className="text-[11px] text-amber-900/85 leading-snug">
                                    Submit your 12-digit UTR before time runs out (late UTR submissions stay open for {LATE_UTR_GRACE_MINUTES} minutes after expiry).
                                </p>
                            </div>
                        )}

                        {upiPayload ? (
                            <div className="bg-cream/60 border border-wood/15 rounded-2xl p-4 space-y-3">
                                <Image
                                    src={upiPayload.qrCodeData}
                                    alt="UPI Payment QR Code"
                                    width={192}
                                    height={192}
                                    unoptimized
                                    className="w-48 h-48 mx-auto rounded-xl bg-white p-2 border border-wood/10"
                                />
                                <div className="text-xs space-y-1 text-dark/75">
                                    <p className="font-bold text-base text-wood">Amount: ₹{upiPayload.amount}</p>
                                    <p>Payee: <span className="font-semibold text-dark">{upiPayload.payeeName}</span></p>
                                    <p className="font-mono break-all text-dark">{upiPayload.upiId}</p>
                                    <p className="text-[11px] text-dark/50">Ref: {upiPayload.reference}</p>
                                </div>

                                <div className="grid grid-cols-1 gap-2 pt-1">
                                    {platform === 'ios' && upiAppUris && (
                                        <div className="space-y-2">
                                            <div className="grid grid-cols-3 gap-1.5">
                                                {upiAppUris.gpayUri && (
                                                    <a
                                                        href={upiAppUris.gpayUri}
                                                        className="inline-flex items-center justify-center gap-1 bg-wood text-cream py-2.5 px-2 rounded-xl font-bold text-xs hover:opacity-90 transition-opacity"
                                                    >
                                                        <ExternalLink size={12} />
                                                        GPay
                                                    </a>
                                                )}
                                                {upiAppUris.phonepeUri && (
                                                    <a
                                                        href={upiAppUris.phonepeUri}
                                                        className="inline-flex items-center justify-center gap-1 bg-wood text-cream py-2.5 px-2 rounded-xl font-bold text-xs hover:opacity-90 transition-opacity"
                                                    >
                                                        <ExternalLink size={12} />
                                                        PhonePe
                                                    </a>
                                                )}
                                                {upiAppUris.paytmUri && (
                                                    <a
                                                        href={upiAppUris.paytmUri}
                                                        className="inline-flex items-center justify-center gap-1 bg-wood text-cream py-2.5 px-2 rounded-xl font-bold text-xs hover:opacity-90 transition-opacity"
                                                    >
                                                        <ExternalLink size={12} />
                                                        Paytm
                                                    </a>
                                                )}
                                            </div>
                                            <p className="text-[11px] text-dark/65 leading-snug">
                                                On iPhone, if an app button does not open, tap <strong>Download QR</strong> and scan from Photos inside your UPI app, or <strong>Copy UPI ID</strong>.
                                            </p>
                                        </div>
                                    )}

                                    {platform === 'android' && (
                                        <a
                                            href={upiPayload.upiUri}
                                            className="w-full inline-flex items-center justify-center gap-2 bg-wood text-cream py-2.5 px-4 rounded-xl font-bold text-sm hover:opacity-90 transition-opacity"
                                        >
                                            <ExternalLink size={16} />
                                            Open UPI app
                                        </a>
                                    )}

                                    {platform === 'desktop' && (
                                        <div className="bg-white/90 border border-wood/15 rounded-xl px-3 py-2 text-[11px] text-dark/75">
                                            Scan the QR above with GPay, PhonePe, or Paytm on your phone (desktop browsers cannot open <span className="font-mono">upi://</span> links directly).
                                        </div>
                                    )}

                                    <div className="grid grid-cols-3 gap-1.5">
                                        <button
                                            type="button"
                                            onClick={handleDownloadQr}
                                            className="inline-flex items-center justify-center gap-1 bg-white text-wood border border-wood/20 py-2 px-2 rounded-xl font-semibold text-[11px] hover:bg-cream transition-colors"
                                        >
                                            <Download size={13} />
                                            Save QR
                                        </button>
                                        <button
                                            type="button"
                                            onClick={onCopyUpi}
                                            className="inline-flex items-center justify-center gap-1 bg-white text-wood border border-wood/20 py-2 px-2 rounded-xl font-semibold text-[11px] hover:bg-cream transition-colors"
                                        >
                                            <Copy size={13} />
                                            {copiedUpi ? 'Copied!' : 'Copy UPI'}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={handleCopyAmount}
                                            className="inline-flex items-center justify-center gap-1 bg-white text-wood border border-wood/20 py-2 px-2 rounded-xl font-semibold text-[11px] hover:bg-cream transition-colors"
                                        >
                                            <Copy size={13} />
                                            {copiedAmount ? 'Copied!' : `₹${upiPayload.amount}`}
                                        </button>
                                    </div>
                                    <p className="text-[10px] text-dark/55 leading-snug">
                                        Note: For amounts above ₹2,000 or if gallery/link limits appear, pay via <strong>Copy UPI</strong> inside your UPI app and enter the 12-digit UTR below.
                                    </p>
                                </div>
                            </div>
                        ) : (
                            <p className="text-xs text-red-600 bg-red-50 p-3 rounded-xl">
                                UPI payment details are temporarily unavailable. Please check with cafe staff.
                            </p>
                        )}
                    </>
                )}

                {isExpired && (
                    <>
                        <div className="w-14 h-14 mx-auto rounded-full bg-amber-50 flex items-center justify-center text-amber-600">
                            <ShieldAlert size={28} />
                        </div>
                        <div>
                            <h1 className="text-2xl font-bold text-dark">Payment window expired</h1>
                            <p className="text-xs text-dark/70 mt-1">
                                {isLateWindowClosed
                                    ? `The ${LATE_UTR_GRACE_MINUTES}-minute late UTR window has also closed.`
                                    : 'Time ran out before we received your UTR.'}
                            </p>
                        </div>
                        {isLateWindowClosed ? (
                            <div className="bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5 text-left text-xs text-red-900 space-y-1">
                                <p className="font-bold">Already sent ₹{placedOrder.totalAmount}?</p>
                                <p>
                                    Online UTR submission is closed now. Please contact cafe staff directly with your bank/UPI transaction reference, or start a new order if you have not paid.
                                </p>
                            </div>
                        ) : (
                            <div className="bg-amber-50 border border-amber-300 rounded-xl px-3.5 py-2.5 text-left text-xs text-amber-900 space-y-1.5">
                                <div className="flex items-center justify-between font-bold">
                                    <span>Already sent ₹{placedOrder.totalAmount}?</span>
                                    {graceRemainingSec !== null && (
                                        <span className="font-mono bg-white px-2 py-0.5 rounded border border-amber-300">
                                            {graceMins}:{graceSecs}
                                        </span>
                                    )}
                                </div>
                                <p>
                                    You can still submit a late 12-digit UTR within {LATE_UTR_GRACE_MINUTES} minutes of expiry so staff can verify it. If you have not paid yet, start a new order instead.
                                </p>
                            </div>
                        )}
                    </>
                )}

                {allowUtrEntry && (
                    <form onSubmit={onSubmitUtr} className="space-y-2.5 text-left pt-1">
                        <label htmlFor="utr-input" className="block text-xs font-bold text-dark/80">
                            {isExpired
                                ? 'Paid already? Enter late 12-digit UTR for verification'
                                : 'Already paid? Enter 12-digit UTR / Ref Number'}
                        </label>
                        <input
                            id="utr-input"
                            type="text"
                            inputMode="numeric"
                            maxLength={12}
                            value={utrInput}
                            disabled={utrSubmitting}
                            onChange={(e) => onUtrChange(e.target.value.replace(/\D/g, '').slice(0, 12))}
                            placeholder="e.g. 412345678901"
                            className="w-full px-3.5 py-2.5 rounded-xl border border-wood/25 focus:border-wood focus:outline-none text-dark font-mono text-sm bg-cream/20"
                            required
                        />
                        {utrError && (
                            <p className="text-xs text-red-600 bg-red-50 px-3 py-2 rounded-lg">{utrError}</p>
                        )}
                        <button
                            type="submit"
                            disabled={utrSubmitting || utrInput.length !== 12}
                            className="w-full bg-dark text-white py-3 rounded-xl font-bold text-sm hover:bg-wood transition-colors disabled:opacity-50"
                        >
                            {utrSubmitting
                                ? 'Submitting UTR...'
                                : isExpired
                                    ? 'Submit Late UTR'
                                    : 'I have paid • Submit UTR'}
                        </button>
                    </form>
                )}

                {isClaimed && (
                    <>
                        <div className="w-16 h-16 mx-auto rounded-full bg-amber-50 flex items-center justify-center text-amber-600">
                            <Clock size={32} />
                        </div>
                        <div>
                            <h1 className="text-2xl font-bold text-dark">Waiting for payment verification</h1>
                            <p className="text-sm text-dark/65 mt-1">
                                UTR <span className="font-mono font-bold text-dark">{placedOrder.paymentUtr}</span> submitted for ₹{placedOrder.totalAmount}. Staff are confirming receipt — do not leave or place a duplicate order.
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={onManualRefresh}
                            disabled={refreshingOrder}
                            className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-wood bg-cream px-4 py-2 rounded-xl border border-wood/15 hover:bg-cream/80 disabled:opacity-60"
                        >
                            <RefreshCw size={14} className={refreshingOrder ? 'animate-spin' : ''} />
                            {refreshingOrder ? 'Checking...' : 'Check verification status'}
                        </button>
                    </>
                )}

                {isUpi && isPaid && (
                    <>
                        <div className="w-16 h-16 mx-auto rounded-full bg-green-50 flex items-center justify-center text-green-600">
                            <CheckCircle2 size={36} />
                        </div>
                        <div>
                            <h1 className="text-2xl font-bold text-dark">Order confirmed</h1>
                            <p className="text-sm text-dark/60 mt-1">
                                Payment verified! Status: <span className="font-semibold capitalize text-wood">{placedOrder.status}</span>.
                            </p>
                        </div>
                    </>
                )}

                {isRejectedOrCancelled && (
                    <>
                        <div className="w-16 h-16 mx-auto rounded-full bg-red-50 flex items-center justify-center text-red-600">
                            <ShieldAlert size={32} />
                        </div>
                        <div>
                            <h1 className="text-2xl font-bold text-dark">
                                {pStatus === 'rejected'
                                    ? 'Payment verification rejected'
                                    : 'Order cancelled'}
                            </h1>
                            <p className="text-sm text-dark/60 mt-1">
                                {pStatus === 'rejected'
                                    ? 'Staff could not confirm this UPI payment. Please check with the counter or place a fresh order.'
                                    : 'This order is no longer active. Please start a new order below.'}
                            </p>
                        </div>
                    </>
                )}

                {(!isUpi || isPaid) && !isRejectedOrCancelled && (
                    <div className="bg-cream/30 p-3 rounded-2xl border border-wood/10 space-y-2">
                        <div className="flex items-center justify-between text-[11px] font-bold text-dark/70">
                            <span>Order Progress</span>
                            <span className="capitalize text-wood">{getOrderStatusLabel(placedOrder.status)}</span>
                        </div>
                        <div className="grid grid-cols-5 gap-1">
                            {ORDER_STEPS.map((step, idx) => {
                                const currentIdx = Math.max(
                                    0,
                                    ORDER_STEPS.indexOf(String(placedOrder.status || 'pending').toLowerCase())
                                );
                                const done = idx <= currentIdx;
                                return (
                                    <div key={step} className="space-y-1 text-center">
                                        <div className={`h-1.5 rounded-full transition-colors ${done ? 'bg-wood' : 'bg-wood/15'}`} />
                                        <span className={`block text-[9px] capitalize truncate ${done ? 'text-wood font-bold' : 'text-dark/40'}`}>
                                            {step}
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}

                <div className="bg-cream/40 p-4 rounded-2xl border border-wood/10 space-y-2 text-left">
                    <div className="text-center space-y-0.5">
                        <p className="font-bold text-wood text-base">{tableLabel}</p>
                        {placedOrder?.id && (
                            <p className="text-xs font-mono text-dark/60">Order #{placedOrder.id.slice(0, 8).toUpperCase()}</p>
                        )}
                        <p className="text-xs text-dark/45">{displayCafeName}</p>
                    </div>
                    {Array.isArray(placedOrder?.items) && placedOrder.items.length > 0 && (
                        <ul className="border-t border-wood/10 pt-2 space-y-1 text-xs text-dark/75">
                            {placedOrder.items.map((it, idx) => (
                                <li key={`${it.itemId}-${idx}`} className="flex justify-between gap-2">
                                    <span className="truncate">{it.quantity}× {it.name}</span>
                                    <span className="font-medium shrink-0">₹{roundMoney(it.price * it.quantity)}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                    <div className="text-sm font-bold text-dark pt-2 border-t border-wood/10 flex justify-between">
                        <span>Total</span>
                        <span>
                            ₹{placedOrder.totalAmount} ({isPaid ? 'Paid' : isUpi ? `UPI • ${pStatus}` : 'Pay at Counter'})
                        </span>
                    </div>
                    {placedOrder.gstBreakdown?.enabled && (
                        <p className="text-[11px] text-dark/55 flex justify-between">
                            <span>Incl. GST ({placedOrder.gstBreakdown.rate}%)</span>
                            <span>₹{placedOrder.gstBreakdown.totalTax}</span>
                        </p>
                    )}
                </div>

                {!isRejectedOrCancelled && !isExpired && (!isUpi || isPaid) && (
                    <button
                        type="button"
                        onClick={() => setShowBillModal(true)}
                        className="w-full inline-flex items-center justify-center gap-2 bg-cream text-wood border border-wood/25 py-2.5 px-4 rounded-xl font-bold text-xs hover:bg-cream/80 transition-colors"
                    >
                        <Printer size={15} />
                        View / Print Bill
                    </button>
                )}

                <div className="space-y-2">
                    {isExpired ? (
                        <button
                            type="button"
                            onClick={() => onDismissOrder(placedOrder.id)}
                            className="w-full bg-cream text-wood border border-wood/25 px-6 py-3 rounded-xl font-bold text-sm hover:bg-cream/80 transition-colors"
                        >
                            Start New Order (Not Paid Yet)
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={onReturnToMenu}
                            className="w-full bg-wood text-cream px-6 py-3 rounded-xl font-bold text-sm hover:opacity-90 transition-opacity"
                        >
                            Order More Items
                        </button>
                    )}
                    {(!isAwaitingPay && !isClaimed) || isRejectedOrCancelled ? (
                        <button
                            type="button"
                            onClick={() => onDismissOrder(placedOrder.id)}
                            className="text-xs text-dark/45 hover:text-wood underline"
                        >
                            Dismiss this order from device
                        </button>
                    ) : null}
                </div>
            </div>

            {showBillModal && (
                <PrintableBillModal
                    order={placedOrder}
                    cafeName={displayCafeName}
                    cafeLogoUrl={tableInfo?.cafeLogoUrl || null}
                    cafeContact={tableInfo?.cafeAddress || ''}
                    tableNumber={displayTable}
                    orderToken={trackedOrders?.find((t) => t.orderId === placedOrder.id)?.paymentToken || ''}
                    onClose={() => setShowBillModal(false)}
                />
            )}
        </div>
    );
}
