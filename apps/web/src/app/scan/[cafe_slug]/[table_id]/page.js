'use client';

import { useState, useEffect, use, useRef, useCallback } from 'react';
import {
    CheckCircle2,
    ChevronRight,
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
import MenuItemCard from '@/components/MenuItemCard';
import PrintableBillModal from '@/components/PrintableBillModal';
import { API_URL } from '@/config';
import { LATE_UTR_GRACE_MINUTES, LATE_UTR_GRACE_MS } from '@/lib/upi';
import {
    ORDER_STEPS,
    readTrackedOrders,
    upsertTrackedOrder,
    removeTrackedOrder,
    shouldPollPublicOrder,
    getOrderStatusLabel,
} from '@/lib/tableOrderStorage';

function makeSubmissionKey() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `${Date.now()}-${Math.random()}`;
}

export default function CustomerOrderPage({ params }) {
    const { cafe_slug, table_id } = use(params);

    const [tableInfo, setTableInfo] = useState(null);
    const [tableInvalid, setTableInvalid] = useState(false);
    const [categories, setCategories] = useState([]);
    const [items, setItems] = useState([]);
    const [activeCategory, setActiveCategory] = useState('all');
    const [cart, setCart] = useState([]);
    const [customerName, setCustomerName] = useState('');
    const [orderNotes, setOrderNotes] = useState('');
    const [orderCode, setOrderCode] = useState('');
    const [paymentMethod, setPaymentMethod] = useState('counter');
    const [isCartOpen, setIsCartOpen] = useState(false);
    const [orderStatus, setOrderStatus] = useState('idle');
    const [placedOrder, setPlacedOrder] = useState(null);
    const [paymentToken, setPaymentToken] = useState('');
    const [trackedOrders, setTrackedOrders] = useState([]);
    const [showBillModal, setShowBillModal] = useState(false);
    const [upiPayload, setUpiPayload] = useState(null);
    const [utrInput, setUtrInput] = useState('');
    const [utrSubmitting, setUtrSubmitting] = useState(false);
    const [utrError, setUtrError] = useState('');
    const [copiedUpi, setCopiedUpi] = useState(false);
    const [refreshingOrder, setRefreshingOrder] = useState(false);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [orderError, setOrderError] = useState('');
    const [menuError, setMenuError] = useState('');
    const [reloadTick, setReloadTick] = useState(0);
    const [loading, setLoading] = useState(true);
    const submissionKeyRef = useRef('');

    const refreshSubmissionKey = () => {
        submissionKeyRef.current = makeSubmissionKey();
    };

    const returnToMenu = useCallback(() => {
        setOrderStatus('idle');
    }, []);

    const dismissTrackedOrder = useCallback(
        (orderIdToRemove) => {
            if (typeof window !== 'undefined' && cafe_slug && table_id && orderIdToRemove) {
                const remaining = removeTrackedOrder(
                    window.localStorage,
                    cafe_slug,
                    table_id,
                    orderIdToRemove
                );
                setTrackedOrders(remaining);
            }
            setPlacedOrder(null);
            setPaymentToken('');
            setUpiPayload(null);
            setUtrInput('');
            setUtrError('');
            setOrderStatus('idle');
        },
        [cafe_slug, table_id]
    );

    const fetchPublicOrder = useCallback(
        async (orderId, token, { clearOnUnauthorized = false, openView = true } = {}) => {
            if (!orderId || !token) return null;
            const res = await fetch(`${API_URL}/api/orders/public/${orderId}`, {
                headers: {
                    'x-order-token': token,
                    'ngrok-skip-browser-warning': 'true',
                },
            });
            if (res.status === 401 || res.status === 403 || res.status === 404) {
                if (clearOnUnauthorized) {
                    dismissTrackedOrder(orderId);
                }
                return null;
            }
            if (!res.ok) return null;
            const data = await res.json().catch(() => null);
            if (data?.order) {
                if (typeof window !== 'undefined' && cafe_slug && table_id) {
                    const nextList = upsertTrackedOrder(window.localStorage, cafe_slug, table_id, {
                        orderId: data.order.id,
                        paymentToken: token,
                        createdAt: data.order.createdAt,
                        status: data.order.status,
                        paymentStatus: data.order.paymentStatus,
                        totalAmount: data.order.totalAmount,
                    });
                    setTrackedOrders(nextList);
                }
                if (openView) {
                    setPaymentToken(token);
                    setPlacedOrder(data.order);
                    setUpiPayload(data.upi || null);
                    setOrderStatus('success');
                }
            }
            return data;
        },
        [cafe_slug, table_id, dismissTrackedOrder]
    );

    // Validate Table & Fetch Menu
    useEffect(() => {
        let active = true;
        const fetchMenu = async () => {
            try {
                const headers = { 'ngrok-skip-browser-warning': 'true' };
                const [tableRes, catRes, itemRes] = await Promise.all([
                    fetch(`${API_URL}/api/tables/${cafe_slug}/${table_id}`, { headers }),
                    fetch(`${API_URL}/api/categories/${cafe_slug}`, { headers }),
                    fetch(`${API_URL}/api/menu-items/${cafe_slug}?categoryId=all`, { headers }),
                ]);

                if (!active) return;
                if (!tableRes.ok) {
                    setTableInvalid(true);
                    setLoading(false);
                    return;
                }
                if (!catRes.ok || !itemRes.ok) {
                    throw new Error('Could not load menu items. Please try again.');
                }

                const [tableData, cats, menuItems] = await Promise.all([
                    tableRes.json(),
                    catRes.json(),
                    itemRes.json(),
                ]);
                if (!active) return;

                setTableInfo(tableData);
                if (!tableData?.upiEnabled) {
                    setPaymentMethod('counter');
                }
                setCategories(Array.isArray(cats) ? cats : []);
                setItems(Array.isArray(menuItems) ? menuItems : []);
                setMenuError('');
                setLoading(false);
            } catch (err) {
                console.error('Failed to load menu', err);
                if (active) {
                    setMenuError(err.message || 'Unable to load menu right now.');
                    setLoading(false);
                }
            }
        };
        if (cafe_slug && table_id) fetchMenu();
        return () => { active = false; };
    }, [cafe_slug, table_id, reloadTick]);

    // Restore persisted active table orders after page reload
    useEffect(() => {
        if (!cafe_slug || !table_id || tableInvalid || typeof window === 'undefined') return;
        const savedList = readTrackedOrders(window.localStorage, cafe_slug, table_id);
        if (savedList.length === 0) return;

        let active = true;
        const restoreOrders = async () => {
            try {
                const latest = savedList[0];
                const res = await fetch(`${API_URL}/api/orders/public/${latest.orderId}`, {
                    headers: {
                        'x-order-token': latest.paymentToken,
                        'ngrok-skip-browser-warning': 'true',
                    },
                });
                if (!active) return;
                if (res.status === 401 || res.status === 403 || res.status === 404) {
                    const remaining = removeTrackedOrder(
                        window.localStorage,
                        cafe_slug,
                        table_id,
                        latest.orderId
                    );
                    setTrackedOrders(remaining);
                    return;
                }
                if (!res.ok) {
                    setTrackedOrders(savedList);
                    return;
                }
                const data = await res.json().catch(() => null);
                if (active && data?.order) {
                    const updatedList = upsertTrackedOrder(window.localStorage, cafe_slug, table_id, {
                        orderId: data.order.id,
                        paymentToken: latest.paymentToken,
                        createdAt: data.order.createdAt,
                        status: data.order.status,
                        paymentStatus: data.order.paymentStatus,
                        totalAmount: data.order.totalAmount,
                    });
                    setTrackedOrders(updatedList);
                    setPaymentToken(latest.paymentToken);
                    setPlacedOrder(data.order);
                    setUpiPayload(data.upi || null);
                    setOrderStatus('success');
                }
            } catch {
                if (active) setTrackedOrders(savedList);
            }
        };
        restoreOrders();
        return () => { active = false; };
    }, [cafe_slug, table_id, tableInvalid]);

    // Poll order status updates for both counter & UPI orders until terminal states
    useEffect(() => {
        if (
            orderStatus !== 'success' ||
            !placedOrder?.id ||
            !paymentToken ||
            !shouldPollPublicOrder(placedOrder)
        ) {
            return;
        }

        const interval = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            fetchPublicOrder(placedOrder.id, paymentToken);
        }, 4000);

        const handleVisibility = () => {
            if (!document.hidden) {
                fetchPublicOrder(placedOrder.id, paymentToken);
            }
        };
        document.addEventListener('visibilitychange', handleVisibility);

        return () => {
            clearInterval(interval);
            document.removeEventListener('visibilitychange', handleVisibility);
        };
    }, [orderStatus, placedOrder, paymentToken, fetchPublicOrder]);

    // 1-second countdown timer while awaiting online UPI payment or late UTR
    useEffect(() => {
        if (
            orderStatus !== 'success' ||
            !placedOrder?.expiresAt ||
            placedOrder.paymentMethod !== 'upi' ||
            !['pending', 'expired'].includes(placedOrder.paymentStatus)
        ) {
            return;
        }

        const timer = setInterval(() => {
            setNowMs(Date.now());
        }, 1000);

        return () => clearInterval(timer);
    }, [orderStatus, placedOrder]);

    // Cart Logic
    const handleAdd = (item) => {
        if (item?.isAvailable === false) return;
        refreshSubmissionKey();
        setCart((prev) => [...prev, { itemId: item.id, name: item.name, price: item.price, quantity: 1, notes: '' }]);
    };

    const handleUpdate = (itemId, delta) => {
        refreshSubmissionKey();
        setCart((prev) =>
            prev
                .map((i) => (i.itemId === itemId ? { ...i, quantity: i.quantity + delta } : i))
                .filter((i) => i.quantity > 0)
        );
    };

    const handleItemNote = (itemId, notes) => {
        setCart((prev) => prev.map((i) => (i.itemId === itemId ? { ...i, notes } : i)));
    };

    const getQuantity = (itemId) => cart.find((i) => i.itemId === itemId)?.quantity || 0;

    const roundMoney = (val) => Math.round((Number(val) || 0) * 100) / 100;
    const cartTotal = roundMoney(cart.reduce((sum, item) => sum + item.price * item.quantity, 0));
    const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);
    const displayTable = tableInfo?.tableNumber || table_id?.slice(0, 4);
    const displayCafeName = tableInfo?.cafeName || cafe_slug;

    useEffect(() => {
        if (tableInfo?.cafeName) {
            document.title = `${tableInfo.cafeName} | Menu`;
        }
    }, [tableInfo?.cafeName]);

    const placeOrder = async () => {
        setOrderStatus('processing');
        setOrderError('');
        if (!submissionKeyRef.current) {
            submissionKeyRef.current = makeSubmissionKey();
        }
        const selectedMethod = tableInfo?.upiEnabled && paymentMethod === 'upi' ? 'upi' : 'counter';
        if (selectedMethod === 'counter' && tableInfo?.orderCodeRequired && !/^\d{4}$/.test(orderCode.trim())) {
            setOrderStatus('idle');
            setOrderError("Please enter today's 4-digit cafe order code shown at the counter.");
            return;
        }
        try {
            const res = await fetch(`${API_URL}/api/orders`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'ngrok-skip-browser-warning': 'true',
                },
                body: JSON.stringify({
                    cafeId: cafe_slug,
                    tableId: table_id,
                    items: cart,
                    totalAmount: cartTotal,
                    notes: orderNotes.trim(),
                    customerName: customerName.trim() || 'Guest',
                    paymentMethod: selectedMethod,
                    ...(selectedMethod === 'counter' && tableInfo?.orderCodeRequired ? { orderCode: orderCode.trim() } : {}),
                    idempotencyKey: submissionKeyRef.current,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                const { paymentToken: token, upi, ...orderData } = data;
                setPlacedOrder(orderData);
                setPaymentToken(token || '');
                setUpiPayload(upi || null);
                setUtrInput('');
                setUtrError('');
                if (typeof window !== 'undefined' && cafe_slug && table_id && orderData?.id && token) {
                    const updated = upsertTrackedOrder(window.localStorage, cafe_slug, table_id, {
                        orderId: orderData.id,
                        paymentToken: token,
                        createdAt: orderData.createdAt,
                        status: orderData.status,
                        paymentStatus: orderData.paymentStatus,
                        totalAmount: orderData.totalAmount,
                    });
                    setTrackedOrders(updated);
                }
                setOrderStatus('success');
                setCart([]);
                setOrderNotes('');
                setOrderCode('');
                setIsCartOpen(false);
                refreshSubmissionKey();
            } else {
                setOrderStatus('idle');
                if (Array.isArray(data.unavailableItemIds) && data.unavailableItemIds.length > 0) {
                    const soldOutSet = new Set(data.unavailableItemIds);
                    setCart((prev) => prev.filter((item) => !soldOutSet.has(item.itemId)));
                    refreshSubmissionKey();
                    setReloadTick((t) => t + 1);
                }
                setOrderError(data.message || 'Order failed. Try again.');
            }
        } catch {
            setOrderStatus('idle');
            setOrderError('Network error. Please try again.');
        }
    };

    const handleSubmitUtr = async (e) => {
        e.preventDefault();
        setUtrError('');
        const cleanUtr = utrInput.trim();
        if (!/^\d{12}$/.test(cleanUtr)) {
            setUtrError('Please enter your exact 12-digit UPI UTR / Transaction ID.');
            return;
        }
        if (!placedOrder?.id || !paymentToken) {
            setUtrError('Order verification session expired. Please refresh the page.');
            return;
        }

        setUtrSubmitting(true);
        try {
            const res = await fetch(`${API_URL}/api/orders/public/${placedOrder.id}/claim-payment`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-order-token': paymentToken,
                    'ngrok-skip-browser-warning': 'true',
                },
                body: JSON.stringify({ utr: cleanUtr }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to submit UTR');
            }
            if (data?.order) {
                setPlacedOrder(data.order);
                setUpiPayload(null);
            }
        } catch (err) {
            setUtrError(err.message || 'Failed to submit UTR');
        } finally {
            setUtrSubmitting(false);
        }
    };

    const handleCopyUpi = async () => {
        if (!upiPayload?.upiId) return;
        try {
            await navigator.clipboard.writeText(upiPayload.upiId);
            setCopiedUpi(true);
            setTimeout(() => setCopiedUpi(false), 2000);
        } catch {
            setUtrError('Copy failed. Please copy the UPI ID manually.');
        }
    };

    const handleManualRefresh = async () => {
        if (!placedOrder?.id || !paymentToken) return;
        setRefreshingOrder(true);
        try {
            await fetchPublicOrder(placedOrder.id, paymentToken);
        } finally {
            setRefreshingOrder(false);
        }
    };

    if (loading) return <div className="flex justify-center items-center h-screen bg-cream text-wood animate-pulse">Loading Menu...</div>;

    if (tableInvalid) {
        return (
            <div className="flex flex-col items-center justify-center h-screen bg-cream px-6 text-center">
                <div className="bg-white p-8 rounded-2xl shadow-sm border border-wood/10 max-w-sm w-full">
                    <div className="text-4xl mb-4">⚠️</div>
                    <h1 className="text-2xl font-bold text-dark mb-2">Invalid Table QR</h1>
                    <p className="text-sm text-dark/60">
                        This QR code does not belong to an active table at <span className="font-semibold text-wood">{cafe_slug}</span>. Please ask your server for assistance.
                    </p>
                </div>
            </div>
        );
    }

    if (orderStatus === 'success' && placedOrder) {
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
        const isAwaitingPay = isUpi && pStatus === 'pending' && !isRejectedOrCancelled && !isExpired;
        const allowUtrEntry = isAwaitingPay || (isExpired && !isLateWindowClosed);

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
                            <p className="text-[10px] uppercase tracking-widest text-wood font-medium">Table {displayTable}</p>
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
                                        onClick={() => fetchPublicOrder(entry.orderId, entry.paymentToken)}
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
                                    <img
                                        src={upiPayload.qrCodeData}
                                        alt="UPI Payment QR Code"
                                        className="w-48 h-48 mx-auto rounded-xl bg-white p-2 border border-wood/10"
                                    />
                                    <div className="text-xs space-y-1 text-dark/75">
                                        <p className="font-bold text-base text-wood">Amount: ₹{upiPayload.amount}</p>
                                        <p>Payee: <span className="font-semibold text-dark">{upiPayload.payeeName}</span></p>
                                        <p className="font-mono break-all text-dark">{upiPayload.upiId}</p>
                                        <p className="text-[11px] text-dark/50">Ref: {upiPayload.reference}</p>
                                    </div>

                                    <div className="grid grid-cols-1 gap-2 pt-1">
                                        <a
                                            href={upiPayload.upiUri}
                                            className="w-full inline-flex items-center justify-center gap-2 bg-wood text-cream py-2.5 px-4 rounded-xl font-bold text-sm hover:opacity-90 transition-opacity"
                                        >
                                            <ExternalLink size={16} />
                                            Open UPI app
                                        </a>
                                        <div className="grid grid-cols-2 gap-2">
                                            <a
                                                href={upiPayload.qrCodeData}
                                                download={`upi-pay-${placedOrder.paymentReference || placedOrder.id.slice(0, 8)}.png`}
                                                className="inline-flex items-center justify-center gap-1.5 bg-white text-wood border border-wood/20 py-2 px-3 rounded-xl font-semibold text-xs hover:bg-cream transition-colors"
                                            >
                                                <Download size={14} />
                                                Download QR
                                            </a>
                                            <button
                                                type="button"
                                                onClick={handleCopyUpi}
                                                className="inline-flex items-center justify-center gap-1.5 bg-white text-wood border border-wood/20 py-2 px-3 rounded-xl font-semibold text-xs hover:bg-cream transition-colors"
                                            >
                                                <Copy size={14} />
                                                {copiedUpi ? 'Copied!' : 'Copy UPI ID'}
                                            </button>
                                        </div>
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
                        <form onSubmit={handleSubmitUtr} className="space-y-2.5 text-left pt-1">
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
                                onChange={(e) => setUtrInput(e.target.value.replace(/\D/g, '').slice(0, 12))}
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
                                onClick={handleManualRefresh}
                                disabled={refreshingOrder}
                                className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-wood bg-cream px-4 py-2 rounded-xl border border-wood/15 hover:bg-cream/80 disabled:opacity-60"
                            >
                                <RefreshCw size={14} className={refreshingOrder ? 'animate-spin' : ''} />
                                {refreshingOrder ? 'Checking...' : 'Check verification status'}
                            </button>
                        </>
                    )}

                    {isPaid && (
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

                    {/* Kitchen Progress Stepper for Counter & Verified UPI Orders */}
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
                                            <div
                                                className={`h-1.5 rounded-full transition-colors ${
                                                    done ? 'bg-wood' : 'bg-wood/15'
                                                }`}
                                            />
                                            <span
                                                className={`block text-[9px] capitalize truncate ${
                                                    done ? 'text-wood font-bold' : 'text-dark/40'
                                                }`}
                                            >
                                                {step}
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* Shared Order Summary Card */}
                    <div className="bg-cream/40 p-4 rounded-2xl border border-wood/10 space-y-2 text-left">
                        <div className="text-center space-y-0.5">
                            <p className="font-bold text-wood text-base">Table {displayTable}</p>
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

                    <button
                        type="button"
                        onClick={() => setShowBillModal(true)}
                        className="w-full inline-flex items-center justify-center gap-2 bg-cream text-wood border border-wood/25 py-2.5 px-4 rounded-xl font-bold text-xs hover:bg-cream/80 transition-colors"
                    >
                        <Printer size={15} />
                        View / Print Bill
                    </button>

                    <div className="space-y-2">
                        {isExpired ? (
                            <button
                                type="button"
                                onClick={() => dismissTrackedOrder(placedOrder.id)}
                                className="w-full bg-cream text-wood border border-wood/25 px-6 py-3 rounded-xl font-bold text-sm hover:bg-cream/80 transition-colors"
                            >
                                Start New Order (Not Paid Yet)
                            </button>
                        ) : (
                            <button
                                type="button"
                                onClick={returnToMenu}
                                className="w-full bg-wood text-cream px-6 py-3 rounded-xl font-bold text-sm hover:opacity-90 transition-opacity"
                            >
                                Order More Items
                            </button>
                        )}
                        {(!isAwaitingPay && !isClaimed) || isRejectedOrCancelled ? (
                            <button
                                type="button"
                                onClick={() => dismissTrackedOrder(placedOrder.id)}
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
                        tableNumber={displayTable}
                        onClose={() => setShowBillModal(false)}
                    />
                )}
            </div>
        );
    }

    const filteredItems = activeCategory === 'all' ? items : items.filter((i) => i.categoryId === activeCategory);

    return (
        <div className="min-h-screen bg-cream pb-32 font-sans selection:bg-wood/20">
            {/* Minimal Header */}
            <div className="sticky top-0 z-20 bg-cream/80 backdrop-blur-md px-4 py-3 flex justify-between items-center border-b border-wood/5">
                <div className="flex items-center gap-3 min-w-0">
                    <CafeBrandLogo
                        logoUrl={tableInfo?.cafeLogoUrl}
                        cafeName={displayCafeName}
                        sizeClass="w-9 h-9"
                        textClass="text-xs"
                        shapeClass="rounded-xl"
                    />
                    <div className="min-w-0">
                        <h1 className="font-extrabold text-xl text-dark tracking-tight leading-none truncate">{displayCafeName}</h1>
                        <p className="text-[10px] uppercase tracking-widest text-wood font-medium mt-0.5">Table {displayTable}</p>
                    </div>
                </div>
                {trackedOrders.length > 0 && (
                    <button
                        type="button"
                        onClick={() => {
                            if (placedOrder) {
                                setOrderStatus('success');
                            } else {
                                fetchPublicOrder(trackedOrders[0].orderId, trackedOrders[0].paymentToken);
                            }
                        }}
                        className="shrink-0 bg-wood/10 hover:bg-wood/15 text-wood px-3 py-1.5 rounded-full text-xs font-bold transition-colors"
                    >
                        My Orders ({trackedOrders.length})
                    </button>
                )}
            </div>

            {/* Category Pills */}
            <div className="sticky top-[53px] z-10 bg-cream pt-2 pb-4 px-4 flex gap-3 overflow-x-auto scrollbar-hide mask-gradient-right">
                <button
                    type="button"
                    aria-pressed={activeCategory === 'all'}
                    onClick={() => setActiveCategory('all')}
                    className={`whitespace-nowrap px-5 py-2 rounded-full text-sm font-bold transition-all transform active:scale-95 ${activeCategory === 'all'
                        ? 'bg-wood text-cream shadow-md shadow-wood/20'
                        : 'bg-white text-dark/60 border border-wood/5'
                        }`}
                >
                    All
                </button>
                {categories.map((cat) => (
                    <button
                        type="button"
                        key={cat.id}
                        aria-pressed={activeCategory === cat.id}
                        onClick={() => setActiveCategory(cat.id)}
                        className={`whitespace-nowrap px-5 py-2 rounded-full text-sm font-bold transition-all transform active:scale-95 ${activeCategory === cat.id
                            ? 'bg-wood text-cream shadow-md shadow-wood/20'
                            : 'bg-white text-dark/60 border border-wood/5'
                            }`}
                    >
                        {cat.name}
                    </button>
                ))}
            </div>

            {menuError && (
                <div role="alert" className="mx-4 mb-4 p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-center justify-between gap-3">
                    <span>{menuError}</span>
                    <button
                        type="button"
                        onClick={() => {
                            setLoading(true);
                            setMenuError('');
                            setReloadTick((t) => t + 1);
                        }}
                        className="px-3 py-1 rounded-lg bg-red-600 text-white text-xs font-semibold shrink-0"
                    >
                        Retry
                    </button>
                </div>
            )}

            {/* Menu List */}
            <div className="px-4 pt-2">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6">
                    {filteredItems.map((item) => (
                        <MenuItemCard
                            key={item.id}
                            item={item}
                            quantity={getQuantity(item.id)}
                            onAdd={handleAdd}
                            onRemove={(id) => handleUpdate(id, -1)}
                            onUpdate={handleUpdate}
                        />
                    ))}
                    {filteredItems.length === 0 && (
                        <div className="col-span-full py-20 text-center text-dark/40 italic">
                            No delicious items found here.
                        </div>
                    )}
                </div>
            </div>

            {/* Floating Cart Bar */}
            {cart.length > 0 && (
                <div className="fixed bottom-4 left-4 right-4 z-40">
                    <div className="bg-wood text-cream rounded-xl p-4 shadow-xl shadow-wood/30 flex justify-between items-center animate-in slide-in-from-bottom-10 fade-in duration-300">
                        <div className="flex flex-col">
                            <span className="text-xs font-medium text-cream/70 uppercase tracking-wider">{cartCount} Item{cartCount === 1 ? '' : 's'} • Table {displayTable}</span>
                            <span className="font-bold text-lg">₹{cartTotal}</span>
                        </div>
                        <button
                            type="button"
                            onClick={() => setIsCartOpen(true)}
                            className="bg-white text-wood px-6 py-2 rounded-lg font-bold text-sm flex items-center gap-2 hover:bg-cream transition-colors"
                        >
                            View Cart <ChevronRight size={16} />
                        </button>
                    </div>
                </div>
            )}

            {/* Cart Modal */}
            {isCartOpen && (
                <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
                    <div className="bg-white w-full max-w-md rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl animate-in slide-in-from-bottom-full duration-300 max-h-[92vh] overflow-y-auto">
                        <div className="flex justify-between items-center mb-4">
                            <div>
                                <h2 className="text-2xl font-bold text-dark">Your Cart</h2>
                                <p className="text-xs text-wood font-medium">Table {displayTable}</p>
                            </div>
                            <button type="button" aria-label="Close cart" onClick={() => setIsCartOpen(false)} className="bg-gray-100 p-2 rounded-full text-dark">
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
                                            <button type="button" aria-label={`Decrease quantity of ${item.name}`} onClick={() => handleUpdate(item.itemId, -1)} className="text-wood px-2 py-1 font-bold">-</button>
                                            <span className="text-sm font-bold w-4 text-center">{item.quantity}</span>
                                            <button type="button" aria-label={`Increase quantity of ${item.name}`} onClick={() => handleUpdate(item.itemId, 1)} className="text-wood px-2 py-1 font-bold">+</button>
                                        </div>
                                    </div>
                                    <input
                                        type="text"
                                        aria-label={`Special note for ${item.name}`}
                                        value={item.notes || ''}
                                        onChange={(e) => handleItemNote(item.itemId, e.target.value)}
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
                                onChange={(e) => setCustomerName(e.target.value)}
                                placeholder="Your name (optional)"
                                className="w-full text-sm px-3 py-2 rounded-xl border border-wood/20 focus:border-wood focus:outline-none text-dark bg-cream/20"
                            />
                            <textarea
                                rows={2}
                                aria-label="Special kitchen instructions for this order"
                                value={orderNotes}
                                onChange={(e) => setOrderNotes(e.target.value)}
                                placeholder="Special kitchen instructions for this order (optional)..."
                                className="w-full text-sm px-3 py-2 rounded-xl border border-wood/20 focus:border-wood focus:outline-none text-dark bg-cream/20 resize-none"
                            />

                            {/* Payment Method Selector */}
                            <div className="pt-1">
                                <p className="text-xs font-bold text-dark/75 mb-2 uppercase tracking-wide">Payment Method</p>
                                <div className={`grid gap-2 ${tableInfo?.upiEnabled ? 'grid-cols-2' : 'grid-cols-1'}`}>
                                    <button
                                        type="button"
                                        aria-pressed={paymentMethod === 'counter'}
                                        onClick={() => setPaymentMethod('counter')}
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
                                            onClick={() => setPaymentMethod('upi')}
                                            className={`p-3 rounded-xl border text-left transition-all ${paymentMethod === 'upi'
                                                ? 'border-wood bg-cream/70 ring-2 ring-wood/20'
                                                : 'border-wood/15 bg-white hover:bg-cream/30'
                                                }`}
                                        >
                                            <p className="text-xs font-bold text-dark">Pay online (UPI)</p>
                                            <p className="text-[11px] text-dark/55 mt-0.5">QR / UPI app + UTR</p>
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
                                        onChange={(e) => setOrderCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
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
                            onClick={placeOrder}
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
        </div>
    );
}
