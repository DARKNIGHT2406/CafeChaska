'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { API_URL } from '@/config';
import {
    readTrackedOrders,
    removeTrackedOrder,
    shouldAutoOpenOrderView,
    shouldPollPublicOrder,
    upsertTrackedOrder,
} from '@/lib/tableOrderStorage';
import { LATE_UTR_GRACE_MS } from '@/lib/upi';

export function makeSubmissionKey() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
        const bytes = new Uint8Array(16);
        crypto.getRandomValues(bytes);
        return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
    return `fallback-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function roundMoney(val) {
    return Math.round((Number(val) || 0) * 100) / 100;
}

export function useTableScanOrders(cafeSlug, tableId) {
    const [tableInfo, setTableInfo] = useState(null);
    const [tableInvalid, setTableInvalid] = useState(false);
    const [categories, setCategories] = useState([]);
    const [items, setItems] = useState([]);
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
            if (typeof window !== 'undefined' && cafeSlug && tableId && orderIdToRemove) {
                const remaining = removeTrackedOrder(
                    window.localStorage,
                    cafeSlug,
                    tableId,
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
        [cafeSlug, tableId]
    );

    const fetchPublicOrder = useCallback(
        async (orderId, token, { clearOnUnauthorized = false, openView = true } = {}) => {
            if (!orderId || !token) return null;
            try {
                const res = await fetch(`${API_URL}/api/orders/public/${orderId}`, {
                    headers: { 'x-order-token': token },
                });
                if (res.status === 401 || res.status === 403 || res.status === 404) {
                    if (clearOnUnauthorized) {
                        dismissTrackedOrder(orderId);
                    }
                    return null;
                }
                if (!res.ok) {
                    if (openView) {
                        setUtrError('Could not refresh order status. Please try again.');
                    }
                    return null;
                }
                const data = await res.json().catch(() => null);
                if (data?.order) {
                    if (typeof window !== 'undefined' && cafeSlug && tableId) {
                        const nextList = upsertTrackedOrder(window.localStorage, cafeSlug, tableId, {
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
                        setPlacedOrder((prev) => {
                            if (prev?.id && prev.id !== data.order.id) {
                                setUtrInput('');
                                setUtrError('');
                            }
                            return data.order;
                        });
                        setUpiPayload(data.upi || null);
                        setOrderStatus('success');
                    }
                }
                return data;
            } catch {
                if (openView) {
                    setUtrError('Network error while checking order status. Please try again.');
                }
                return null;
            }
        },
        [cafeSlug, tableId, dismissTrackedOrder]
    );

    useEffect(() => {
        let active = true;
        const fetchMenu = async () => {
            try {
                const [tableRes, catRes, itemRes] = await Promise.all([
                    fetch(`${API_URL}/api/tables/${cafeSlug}/${tableId}`),
                    fetch(`${API_URL}/api/categories/${cafeSlug}`),
                    fetch(`${API_URL}/api/menu-items/${cafeSlug}?categoryId=all`),
                ]);

                if (!active) return;
                if (tableRes.status === 404 || tableRes.status === 400) {
                    setTableInvalid(true);
                    setLoading(false);
                    return;
                }
                if (!tableRes.ok) {
                    throw new Error('Unable to verify table right now. Please tap Retry.');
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
        if (cafeSlug && tableId) fetchMenu();
        return () => { active = false; };
    }, [cafeSlug, tableId, reloadTick]);

    useEffect(() => {
        if (!cafeSlug || !tableId || tableInvalid || typeof window === 'undefined') return;
        const savedList = readTrackedOrders(window.localStorage, cafeSlug, tableId);
        if (savedList.length === 0) return;

        let active = true;
        const restoreOrders = async () => {
            try {
                const latest = savedList[0];
                const res = await fetch(`${API_URL}/api/orders/public/${latest.orderId}`, {
                    headers: { 'x-order-token': latest.paymentToken },
                });
                if (!active) return;
                if (res.status === 401 || res.status === 403 || res.status === 404) {
                    const remaining = removeTrackedOrder(
                        window.localStorage,
                        cafeSlug,
                        tableId,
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
                    const updatedList = upsertTrackedOrder(window.localStorage, cafeSlug, tableId, {
                        orderId: data.order.id,
                        paymentToken: latest.paymentToken,
                        createdAt: data.order.createdAt,
                        status: data.order.status,
                        paymentStatus: data.order.paymentStatus,
                        totalAmount: data.order.totalAmount,
                    });
                    setTrackedOrders(updatedList);
                    if (shouldAutoOpenOrderView(data.order, Date.now(), LATE_UTR_GRACE_MS)) {
                        setPaymentToken(latest.paymentToken);
                        setPlacedOrder(data.order);
                        setUpiPayload(data.upi || null);
                        setOrderStatus('success');
                    }
                }
            } catch {
                if (active) setTrackedOrders(savedList);
            }
        };
        restoreOrders();
        return () => { active = false; };
    }, [cafeSlug, tableId, tableInvalid]);

    useEffect(() => {
        if (orderStatus !== 'success' || !placedOrder?.id || !paymentToken || !shouldPollPublicOrder(placedOrder)) {
            return;
        }
        const interval = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            fetchPublicOrder(placedOrder.id, paymentToken);
        }, 4000);
        const handleVisibility = () => {
            if (!document.hidden) fetchPublicOrder(placedOrder.id, paymentToken);
        };
        document.addEventListener('visibilitychange', handleVisibility);
        if (typeof window !== 'undefined') {
            window.addEventListener('pageshow', handleVisibility);
        }
        return () => {
            clearInterval(interval);
            document.removeEventListener('visibilitychange', handleVisibility);
            if (typeof window !== 'undefined') {
                window.removeEventListener('pageshow', handleVisibility);
            }
        };
    }, [orderStatus, placedOrder, paymentToken, fetchPublicOrder]);

    useEffect(() => {
        if (
            orderStatus !== 'success' ||
            !placedOrder?.expiresAt ||
            placedOrder.paymentMethod !== 'upi' ||
            !['pending', 'expired'].includes(placedOrder.paymentStatus)
        ) {
            return;
        }
        const timer = setInterval(() => setNowMs(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [orderStatus, placedOrder]);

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

    const placeOrder = async () => {
        setOrderStatus('processing');
        setOrderError('');
        if (!submissionKeyRef.current) submissionKeyRef.current = makeSubmissionKey();
        const selectedMethod = tableInfo?.upiEnabled && paymentMethod === 'upi' ? 'upi' : 'counter';
        if (selectedMethod === 'counter' && tableInfo?.orderCodeRequired && !/^\d{4}$/.test(orderCode.trim())) {
            setOrderStatus('idle');
            setOrderError("Please enter today's 4-digit cafe order code shown at the counter.");
            return;
        }
        try {
            const cartTotal = roundMoney(cart.reduce((sum, item) => sum + item.price * item.quantity, 0));
            const res = await fetch(`${API_URL}/api/orders`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    cafeId: cafeSlug,
                    tableId,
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
                if (typeof window !== 'undefined' && cafeSlug && tableId && orderData?.id && token) {
                    const updated = upsertTrackedOrder(window.localStorage, cafeSlug, tableId, {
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
                if (res.status === 409) {
                    refreshSubmissionKey();
                }
                if (Array.isArray(data.unavailableItemIds) && data.unavailableItemIds.length > 0) {
                    const soldOutSet = new Set(data.unavailableItemIds);
                    const remaining = cart.filter((item) => !soldOutSet.has(item.itemId));
                    setCart(remaining);
                    refreshSubmissionKey();
                    setReloadTick((t) => t + 1);
                    if (remaining.length === 0) {
                        setIsCartOpen(false);
                        setMenuError(data.message || 'Selected items just sold out. Menu refreshed.');
                    }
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
                headers: { 'Content-Type': 'application/json', 'x-order-token': paymentToken },
                body: JSON.stringify({ utr: cleanUtr }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || 'Failed to submit UTR');
            if (data?.order) {
                setPlacedOrder(data.order);
                setUpiPayload(null);
                if (typeof window !== 'undefined' && cafeSlug && tableId) {
                    const updated = upsertTrackedOrder(window.localStorage, cafeSlug, tableId, {
                        orderId: data.order.id,
                        paymentToken,
                        createdAt: data.order.createdAt,
                        status: data.order.status,
                        paymentStatus: data.order.paymentStatus,
                        totalAmount: data.order.totalAmount,
                    });
                    setTrackedOrders(updated);
                }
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
            if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(upiPayload.upiId);
            } else if (typeof document !== 'undefined') {
                const ta = document.createElement('textarea');
                ta.value = upiPayload.upiId;
                ta.setAttribute('readonly', '');
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                const ok = document.execCommand('copy');
                document.body.removeChild(ta);
                if (!ok) throw new Error('Copy unsupported');
            } else {
                throw new Error('Copy unsupported');
            }
            setCopiedUpi(true);
            setTimeout(() => setCopiedUpi(false), 2000);
        } catch {
            if (typeof document !== 'undefined') {
                try {
                    const ta = document.createElement('textarea');
                    ta.value = upiPayload.upiId;
                    ta.setAttribute('readonly', '');
                    ta.style.position = 'fixed';
                    ta.style.opacity = '0';
                    document.body.appendChild(ta);
                    ta.select();
                    const ok = document.execCommand('copy');
                    document.body.removeChild(ta);
                    if (ok) {
                        setCopiedUpi(true);
                        setTimeout(() => setCopiedUpi(false), 2000);
                        return;
                    }
                } catch {
                    // Fall through to error message
                }
            }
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

    const handlePaymentMethodChange = (nextMethod) => {
        refreshSubmissionKey();
        setPaymentMethod(nextMethod);
    };

    return {
        tableInfo, tableInvalid, categories, items, cart,
        customerName, setCustomerName, orderNotes, setOrderNotes,
        orderCode, setOrderCode, paymentMethod, setPaymentMethod: handlePaymentMethodChange,
        isCartOpen, setIsCartOpen, orderStatus, setOrderStatus,
        placedOrder, trackedOrders, upiPayload,
        utrInput, setUtrInput, utrSubmitting, utrError,
        copiedUpi, refreshingOrder, nowMs, orderError, menuError, loading,
        retryMenu: () => { setLoading(true); setMenuError(''); setReloadTick((t) => t + 1); },
        handleAdd, handleUpdate, handleItemNote, placeOrder,
        handleSubmitUtr, handleCopyUpi, handleManualRefresh,
        fetchPublicOrder, returnToMenu, dismissTrackedOrder,
    };
}
