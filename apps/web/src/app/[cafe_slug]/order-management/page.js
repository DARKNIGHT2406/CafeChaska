'use client';

import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ReceiptText } from 'lucide-react';
import OrderCard from '@/components/orders/OrderCard';
import OrderStatusHeader from '@/components/orders/OrderStatusHeader';
import PrintableBillModal from '@/components/PrintableBillModal';
import { API_URL } from '@/config';
import { useCafe } from '@/context/CafeContext';
import { getAuthHeaders } from '@/lib/cafeAuth';
import {
    STATUS_TABS,
    isUnpaidOnlineUpi,
    isUnconfirmedCounter,
    isConfirmedKitchen,
    isActionablePending,
    playNewOrderChime,
} from '@/lib/orderUiHelpers';

export default function OrderManagementPage({ params }) {
    const { cafe_slug } = use(params);
    const router = useRouter();
    const { cafe, isAuthenticated, loading: cafeLoading, streamConnected, subscribeOrderEvents } = useCafe();
    const displayCafeName = cafe?.name || cafe_slug;

    const [orders, setOrders] = useState([]);
    const [activeTab, setActiveTab] = useState('counter_pending');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [soundEnabled, setSoundEnabled] = useState(true);
    const [newOrderBanner, setNewOrderBanner] = useState(null);
    const [updatingIds, setUpdatingIds] = useState({});
    const [billOrder, setBillOrder] = useState(null);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const soundEnabledRef = useRef(true);
    const chimedOrderIdsRef = useRef(new Set());
    const initialLoadDoneRef = useRef(false);

    useEffect(() => {
        soundEnabledRef.current = soundEnabled;
    }, [soundEnabled]);

    const triggerChimeOnce = useCallback((orderId) => {
        if (!orderId || chimedOrderIdsRef.current.has(orderId)) return;
        chimedOrderIdsRef.current.add(orderId);
        if (soundEnabledRef.current) {
            playNewOrderChime();
        }
    }, []);

    // Tick elapsed timestamps every 30 seconds
    useEffect(() => {
        const timer = setInterval(() => setNowMs(Date.now()), 30000);
        return () => clearInterval(timer);
    }, []);

    // Keep sidebar badge synchronized whenever orders state updates
    useEffect(() => {
        const pendingCount = orders.filter((o) => isActionablePending(o)).length;
        window.dispatchEvent(new CustomEvent('orders:pending-count', { detail: pendingCount }));
    }, [orders]);

    const fetchOrders = useCallback(async () => {
        try {
            const res = await fetch(`${API_URL}/api/orders/${cafe_slug}`, {
                headers: getAuthHeaders(),
                credentials: 'include',
            });
            if (res.status === 401 || res.status === 403) {
                router.push('/login');
                return;
            }
            if (!res.ok) {
                throw new Error('Failed to load orders');
            }
            const data = await res.json();
            const list = Array.isArray(data) ? data : [];
            if (!initialLoadDoneRef.current) {
                for (const o of list) {
                    if (o?.id) chimedOrderIdsRef.current.add(o.id);
                }
                initialLoadDoneRef.current = true;
            } else {
                for (const o of list) {
                    if (o?.id && isActionablePending(o) && !chimedOrderIdsRef.current.has(o.id)) {
                        triggerChimeOnce(o.id);
                        setNewOrderBanner(
                            o.paymentMethod === 'upi' && o.paymentStatus === 'claimed'
                                ? `UPI payment claimed for Table ${o.tableNumber || o.tableId?.slice(0, 4)}!`
                                : `New order from Table ${o.tableNumber || o.tableId?.slice(0, 4)}!`
                        );
                    }
                }
            }
            setOrders(list);
            setError('');
        } catch (err) {
            setError(err.message || 'Unable to load orders');
        } finally {
            setLoading(false);
        }
    }, [cafe_slug, router, triggerChimeOnce]);

    useEffect(() => {
        if (cafeLoading) return;
        if (!isAuthenticated) {
            router.push('/login');
            return;
        }

        let active = true;
        const loadInitialOrders = async () => {
            try {
                const res = await fetch(`${API_URL}/api/orders/${cafe_slug}`, {
                    headers: getAuthHeaders(),
                    credentials: 'include',
                });
                if (!active) return;
                if (res.status === 401 || res.status === 403) {
                    router.push('/login');
                    return;
                }
                if (!res.ok) {
                    throw new Error('Failed to load orders');
                }
                const data = await res.json();
                if (!active) return;
                const list = Array.isArray(data) ? data : [];
                for (const o of list) {
                    if (o?.id) chimedOrderIdsRef.current.add(o.id);
                }
                initialLoadDoneRef.current = true;
                setOrders(list);
                setError('');
            } catch (err) {
                if (active) setError(err.message || 'Unable to load orders');
            } finally {
                if (active) setLoading(false);
            }
        };
        loadInitialOrders();

        const unsubscribe = subscribeOrderEvents((eventType, payload) => {
            if (!payload || payload.cafeId !== cafe_slug) return;
            if (eventType === 'sync') {
                fetchOrders();
                return;
            }
            if (eventType === 'new-order') {
                setOrders((prev) => {
                    if (prev.some((o) => o.id === payload.id)) return prev;
                    return [payload, ...prev];
                });
                if (isActionablePending(payload) && !chimedOrderIdsRef.current.has(payload.id)) {
                    setNewOrderBanner(`New order from Table ${payload.tableNumber || payload.tableId?.slice(0, 4)}!`);
                    triggerChimeOnce(payload.id);
                }
            } else if (eventType === 'order-updated') {
                setOrders((prev) => {
                    if (!prev.some((o) => o.id === payload.id)) {
                        return [payload, ...prev];
                    }
                    return prev.map((o) => (o.id === payload.id ? payload : o));
                });
                if (
                    payload.paymentMethod === 'upi' &&
                    payload.paymentStatus === 'claimed' &&
                    !chimedOrderIdsRef.current.has(payload.id)
                ) {
                    setNewOrderBanner(`UPI payment claimed for Table ${payload.tableNumber || payload.tableId?.slice(0, 4)}!`);
                    triggerChimeOnce(payload.id);
                }
            }
        });

        return () => {
            active = false;
            unsubscribe();
        };
    }, [cafe_slug, fetchOrders, router, triggerChimeOnce, cafeLoading, isAuthenticated, subscribeOrderEvents]);

    // Poll only when SSE is disconnected and tab is visible
    useEffect(() => {
        if (cafeLoading || !isAuthenticated || streamConnected) return;
        const fallbackPoll = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            fetchOrders();
        }, 15000);
        return () => clearInterval(fallbackPoll);
    }, [cafeLoading, isAuthenticated, streamConnected, fetchOrders]);

    const updateOrder = async (orderId, payload) => {
        setUpdatingIds((prev) => ({ ...prev, [orderId]: true }));
        try {
            const res = await fetch(`${API_URL}/api/orders/${cafe_slug}/${orderId}/status`, {
                method: 'PATCH',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify(payload),
            });
            if (res.status === 401 || res.status === 403) {
                router.push('/login');
                return;
            }
            if (!res.ok) {
                const errData = await res.json().catch(() => ({}));
                throw new Error(errData.message || 'Failed to update order');
            }
            const updated = await res.json();
            setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
            setError('');
        } catch (err) {
            setError(err.message || 'Failed to update order');
        } finally {
            setUpdatingIds((prev) => ({ ...prev, [orderId]: false }));
        }
    };

    const ordersByTab = useMemo(() => ({
        counter_pending: orders.filter((o) => isUnconfirmedCounter(o)),
        awaiting_payment: orders.filter((o) => isUnpaidOnlineUpi(o)),
        pending: orders.filter((o) => isConfirmedKitchen(o)),
        preparing: orders.filter((o) => o.status === 'preparing' && !isUnpaidOnlineUpi(o)),
        ready: orders.filter((o) => o.status === 'ready' && !isUnpaidOnlineUpi(o)),
        history: orders.filter((o) => ['completed', 'cancelled'].includes(o.status)),
    }), [orders]);

    const tabCounts = useMemo(() => {
        const counts = {};
        for (const tab of STATUS_TABS) {
            counts[tab.id] = ordersByTab[tab.id]?.length || 0;
        }
        return counts;
    }, [ordersByTab]);

    const visibleOrders = useMemo(() => {
        return ordersByTab[activeTab] || [];
    }, [ordersByTab, activeTab]);

    return (
        <div className="max-w-6xl mx-auto">
            <OrderStatusHeader
                displayCafeName={displayCafeName}
                streamConnected={streamConnected}
                dailyOrderCode={cafe?.orderCodeEnabled ? cafe?.dailyOrderCode : null}
                soundEnabled={soundEnabled}
                onToggleSound={() => setSoundEnabled((prev) => !prev)}
                newOrderBanner={newOrderBanner}
                onDismissBanner={() => setNewOrderBanner(null)}
                activeTab={activeTab}
                onSelectTab={setActiveTab}
                tabCounts={tabCounts}
                error={error}
            />

            {/* Orders Grid */}
            {loading ? (
                <div className="bg-white rounded-2xl p-12 text-center text-wood/50 border border-wood/10">
                    Loading orders...
                </div>
            ) : visibleOrders.length === 0 ? (
                <div className="bg-white/70 rounded-2xl p-12 text-center border border-dashed border-wood/20">
                    <ReceiptText size={36} className="mx-auto text-wood/30 mb-3" />
                    <p className="text-wood/60 font-medium">No orders in this status right now.</p>
                    <p className="text-xs text-dark/40 mt-1">New QR table orders will appear here automatically.</p>
                </div>
            ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                    {visibleOrders.map((order) => (
                        <OrderCard
                            key={order.id}
                            order={order}
                            nowMs={nowMs}
                            isUpdating={!!updatingIds[order.id]}
                            onUpdateOrder={updateOrder}
                            onOpenBill={setBillOrder}
                        />
                    ))}
                </div>
            )}
            {billOrder && (
                <PrintableBillModal
                    order={billOrder}
                    cafeName={displayCafeName}
                    cafeLogoUrl={cafe?.logoUrl || null}
                    cafeContact={cafe?.address || ''}
                    tableNumber={billOrder.tableNumber}
                    onInvoiceIssued={(orderId, gstInvoiceNumber) => {
                        setBillOrder((cur) => (cur && cur.id === orderId ? { ...cur, gstInvoiceNumber } : cur));
                        setOrders((prev) =>
                            prev.map((o) => (o.id === orderId ? { ...o, gstInvoiceNumber } : o))
                        );
                    }}
                    onClose={() => setBillOrder(null)}
                />
            )}
        </div>
    );
}
