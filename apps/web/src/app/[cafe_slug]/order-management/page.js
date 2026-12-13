'use client';

import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Bell, CheckCircle2, Clock, Flame, ReceiptText, Volume2, VolumeX, XCircle } from 'lucide-react';
import { API_URL } from '@/config';
import { useCafe } from '@/context/CafeContext';
import { getAuthHeaders } from '@/lib/cafeAuth';

const STATUS_TABS = [
    { id: 'pending', label: 'New / Pending', statuses: ['pending'] },
    { id: 'preparing', label: 'Preparing', statuses: ['preparing', 'confirmed'] },
    { id: 'ready', label: 'Ready / Served', statuses: ['ready'] },
    { id: 'history', label: 'Completed / Cancelled', statuses: ['completed', 'cancelled'] },
];

function formatElapsedTime(isoDate, nowMs) {
    if (!isoDate) return 'Just now';
    const diffSec = Math.max(0, Math.floor((nowMs - new Date(isoDate).getTime()) / 1000));
    if (diffSec < 60) return 'Just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} min${diffMin === 1 ? '' : 's'} ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr} hr${diffHr === 1 ? '' : 's'} ago`;
    const diffDays = Math.floor(diffHr / 24);
    return `${diffDays} day${diffDays === 1 ? '' : 's'} ago`;
}

function playNewOrderChime() {
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
        const ctx = new AudioCtx();
        const now = ctx.currentTime;
        const notes = [587.33, 880]; // D5 -> A5 chime
        notes.forEach((freq, index) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(freq, now + index * 0.12);
            gain.gain.setValueAtTime(0.001, now + index * 0.12);
            gain.gain.exponentialRampToValueAtTime(0.14, now + index * 0.12 + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, now + index * 0.12 + 0.28);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(now + index * 0.12);
            osc.stop(now + index * 0.12 + 0.3);
        });
    } catch {
        // Ignore browser autoplay restrictions before user interaction
    }
}

export default function OrderManagementPage({ params }) {
    const { cafe_slug } = use(params);
    const router = useRouter();
    const { cafe, isAuthenticated, loading: cafeLoading } = useCafe();
    const displayCafeName = cafe?.name || cafe_slug;

    const [orders, setOrders] = useState([]);
    const [activeTab, setActiveTab] = useState('pending');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [streamConnected, setStreamConnected] = useState(false);
    const [soundEnabled, setSoundEnabled] = useState(true);
    const [newOrderBanner, setNewOrderBanner] = useState(null);
    const [updatingIds, setUpdatingIds] = useState({});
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
        const pendingCount = orders.filter((o) => o.status === 'pending').length;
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
                    if (o?.id && o.status === 'pending' && !chimedOrderIdsRef.current.has(o.id)) {
                        triggerChimeOnce(o.id);
                        setNewOrderBanner(`New order from Table ${o.tableNumber || o.tableId?.slice(0, 4)}!`);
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

        let eventSource = null;
        try {
            eventSource = new EventSource(`${API_URL}/api/orders/${cafe_slug}/stream`, {
                withCredentials: true,
            });

            eventSource.addEventListener('connected', () => {
                setStreamConnected(true);
            });

            eventSource.addEventListener('new-order', (event) => {
                const incoming = JSON.parse(event.data);
                if (!incoming || incoming.cafeId !== cafe_slug) return;

                setOrders((prev) => {
                    if (prev.some((o) => o.id === incoming.id)) return prev;
                    return [incoming, ...prev];
                });
                if (!chimedOrderIdsRef.current.has(incoming.id)) {
                    setNewOrderBanner(`New order from Table ${incoming.tableNumber || incoming.tableId?.slice(0, 4)}!`);
                    triggerChimeOnce(incoming.id);
                }
            });

            eventSource.addEventListener('order-updated', (event) => {
                const updated = JSON.parse(event.data);
                if (!updated || updated.cafeId !== cafe_slug) return;
                setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
            });

            eventSource.onerror = () => {
                setStreamConnected(false);
            };
        } catch {
            // Keep streamConnected false when EventSource is unavailable
        }

        const fallbackPoll = setInterval(fetchOrders, 15000);
        return () => {
            active = false;
            if (eventSource) eventSource.close();
            clearInterval(fallbackPoll);
        };
    }, [cafe_slug, fetchOrders, router, triggerChimeOnce, cafeLoading, isAuthenticated]);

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

    const tabCounts = useMemo(() => {
        const counts = {};
        for (const tab of STATUS_TABS) {
            counts[tab.id] = orders.filter((o) => tab.statuses.includes(o.status)).length;
        }
        return counts;
    }, [orders]);

    const visibleOrders = useMemo(() => {
        const currentTab = STATUS_TABS.find((t) => t.id === activeTab) || STATUS_TABS[0];
        return orders.filter((o) => currentTab.statuses.includes(o.status));
    }, [orders, activeTab]);

    return (
        <div className="max-w-6xl mx-auto">
            {/* Header */}
            <header className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-6">
                <div>
                    <div className="flex items-center gap-3">
                        <h1 className="text-3xl md:text-4xl font-bold text-wood">Order Management</h1>
                        <span className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full ${streamConnected
                            ? 'bg-green-100 text-green-700'
                            : 'bg-amber-100 text-amber-700'
                            }`}>
                            <span className={`w-2 h-2 rounded-full ${streamConnected ? 'bg-green-500 animate-pulse' : 'bg-amber-500'}`} />
                            {streamConnected ? 'Live' : 'Syncing'}
                        </span>
                    </div>
                    <p className="text-dark/60 mt-1">Incoming QR table orders for <span className="font-semibold text-wood">{displayCafeName}</span></p>
                </div>

                <button
                    onClick={() => setSoundEnabled((prev) => !prev)}
                    className="inline-flex items-center gap-2 self-start md:self-auto bg-white border border-wood/15 px-4 py-2.5 rounded-xl text-sm font-medium text-wood hover:bg-cream/60 transition-colors shadow-sm"
                >
                    {soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
                    {soundEnabled ? 'Alert Sound On' : 'Alert Sound Muted'}
                </button>
            </header>

            {/* Real-time New Order Alert Banner */}
            {newOrderBanner && (
                <div className="mb-6 bg-amber-50 border border-amber-300 text-amber-900 px-4 py-3 rounded-2xl flex items-center justify-between gap-4 shadow-sm animate-in fade-in slide-in-from-top-2">
                    <div className="flex items-center gap-3">
                        <Bell size={18} className="text-amber-600 animate-bounce shrink-0" />
                        <span className="font-semibold text-sm">{newOrderBanner}</span>
                    </div>
                    <div className="flex items-center gap-2">
                        {activeTab !== 'pending' && (
                            <button
                                onClick={() => {
                                    setActiveTab('pending');
                                    setNewOrderBanner(null);
                                }}
                                className="text-xs font-bold bg-amber-600 text-white px-3 py-1.5 rounded-lg hover:bg-amber-700"
                            >
                                View New Orders
                            </button>
                        )}
                        <button
                            onClick={() => setNewOrderBanner(null)}
                            className="text-xs text-amber-700 hover:text-amber-900 px-2 py-1"
                        >
                            Dismiss
                        </button>
                    </div>
                </div>
            )}

            {/* Status Tabs */}
            <div role="tablist" aria-label="Order status filters" className="flex flex-wrap gap-2 mb-6">
                {STATUS_TABS.map((tab) => {
                    const isActive = activeTab === tab.id;
                    const count = tabCounts[tab.id] || 0;
                    const isPendingTab = tab.id === 'pending';
                    return (
                        <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={isActive}
                            onClick={() => setActiveTab(tab.id)}
                            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all ${isActive
                                ? 'bg-wood text-cream shadow-md'
                                : isPendingTab && count > 0
                                    ? 'bg-amber-50 text-amber-900 border border-amber-300 hover:bg-amber-100'
                                    : 'bg-white text-dark/70 border border-wood/10 hover:bg-white/80'
                                }`}
                        >
                            <span>{tab.label}</span>
                            <span className={`px-2 py-0.5 text-xs rounded-full font-bold ${isActive
                                ? 'bg-cream text-wood'
                                : isPendingTab && count > 0
                                    ? 'bg-amber-500 text-white'
                                    : 'bg-cream text-dark/70'
                                }`}>
                                {count}
                            </span>
                        </button>
                    );
                })}
            </div>

            {error && (
                <div className="mb-6 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">
                    {error}
                </div>
            )}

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
                    {visibleOrders.map((order) => {
                        const isPending = order.status === 'pending';
                        const isPreparing = order.status === 'preparing' || order.status === 'confirmed';
                        const isReady = order.status === 'ready';
                        const isUpdating = !!updatingIds[order.id];

                        return (
                            <div
                                key={order.id}
                                className={`bg-white rounded-2xl p-5 shadow-sm border transition-all flex flex-col justify-between ${isPending
                                    ? 'border-amber-400 ring-2 ring-amber-200/70'
                                    : 'border-wood/10'
                                    }`}
                            >
                                <div>
                                    {/* Top Row: Table Badge, Order ID, Elapsed Time */}
                                    <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-wood/10">
                                        <div className="flex items-center gap-3">
                                            <span className={`px-3.5 py-1.5 rounded-xl font-extrabold text-sm tracking-wide ${isPending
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

                                    {/* Itemized List */}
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

                                {/* Footer: Total, Payment Status, Actions */}
                                <div className="pt-4 border-t border-wood/10 space-y-3">
                                    <div className="flex items-center justify-between">
                                        <div>
                                            <span className="text-xs text-dark/50 block">Total Amount</span>
                                            <span className="text-xl font-extrabold text-wood">₹{order.totalAmount}</span>
                                        </div>

                                        <div className="flex items-center gap-2">
                                            <span className={`px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wide ${order.paymentStatus === 'paid'
                                                ? 'bg-green-100 text-green-700'
                                                : 'bg-gray-100 text-gray-700'
                                                }`}>
                                                Payment: {order.paymentStatus || 'pending'}
                                            </span>
                                            {order.paymentStatus !== 'paid' && order.status !== 'cancelled' && (
                                                <button
                                                    disabled={isUpdating}
                                                    onClick={() => updateOrder(order.id, { paymentStatus: 'paid' })}
                                                    className="text-xs font-semibold text-green-700 hover:bg-green-50 border border-green-200 px-2.5 py-1 rounded-lg transition-colors disabled:opacity-50"
                                                >
                                                    Mark Paid
                                                </button>
                                            )}
                                        </div>
                                    </div>

                                    {/* Status Transition Buttons */}
                                    <div className="flex flex-wrap gap-2">
                                        {isPending && (
                                            <>
                                                <button
                                                    disabled={isUpdating}
                                                    onClick={() => updateOrder(order.id, { status: 'preparing' })}
                                                    className="flex-1 inline-flex items-center justify-center gap-2 bg-wood text-cream py-2.5 px-4 rounded-xl font-semibold text-sm hover:opacity-90 transition-opacity disabled:opacity-60"
                                                >
                                                    <Flame size={16} />
                                                    Accept & Prepare
                                                </button>
                                                <button
                                                    disabled={isUpdating}
                                                    onClick={() => updateOrder(order.id, { status: 'cancelled' })}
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
                                                    disabled={isUpdating}
                                                    onClick={() => updateOrder(order.id, { status: 'ready' })}
                                                    className="flex-1 inline-flex items-center justify-center gap-2 bg-amber-600 text-white py-2.5 px-4 rounded-xl font-semibold text-sm hover:bg-amber-700 transition-colors disabled:opacity-60"
                                                >
                                                    <Bell size={16} />
                                                    Mark Ready
                                                </button>
                                                <button
                                                    disabled={isUpdating}
                                                    onClick={() => updateOrder(order.id, { status: 'cancelled' })}
                                                    className="inline-flex items-center justify-center gap-1.5 text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 py-2.5 px-4 rounded-xl font-semibold text-sm transition-colors disabled:opacity-60"
                                                >
                                                    <XCircle size={16} />
                                                    Cancel
                                                </button>
                                            </>
                                        )}

                                        {isReady && (
                                            <button
                                                disabled={isUpdating}
                                                onClick={() => updateOrder(order.id, { status: 'completed', paymentStatus: 'paid' })}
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
                    })}
                </div>
            )}
        </div>
    );
}
