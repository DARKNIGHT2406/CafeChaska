'use client';

import { useState, useEffect, use, useRef } from 'react';
import { ChevronRight } from 'lucide-react';
import MenuItemCard from '@/components/MenuItemCard';
import { API_URL } from '@/config';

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
    const [isCartOpen, setIsCartOpen] = useState(false);
    const [orderStatus, setOrderStatus] = useState('idle');
    const [placedOrder, setPlacedOrder] = useState(null);
    const [orderError, setOrderError] = useState('');
    const [menuError, setMenuError] = useState('');
    const [reloadTick, setReloadTick] = useState(0);
    const [loading, setLoading] = useState(true);
    const submissionKeyRef = useRef('');

    const refreshSubmissionKey = () => {
        submissionKeyRef.current = makeSubmissionKey();
    };

    // Validate Table & Fetch Menu
    useEffect(() => {
        let active = true;
        const fetchMenu = async () => {
            try {
                const headers = { 'ngrok-skip-browser-warning': 'true' };
                const [tableRes, catRes, itemRes] = await Promise.all([
                    fetch(`${API_URL}/api/tables/${cafe_slug}/${table_id}`, { headers }),
                    fetch(`${API_URL}/api/categories/${cafe_slug}`, { headers }),
                    fetch(`${API_URL}/api/menu-items/${cafe_slug}?categoryId=all`, { headers })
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
                    itemRes.json()
                ]);
                if (!active) return;

                setTableInfo(tableData);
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

    // Cart Logic
    const handleAdd = (item) => {
        refreshSubmissionKey();
        setCart(prev => [...prev, { itemId: item.id, name: item.name, price: item.price, quantity: 1, notes: '' }]);
    };

    const handleUpdate = (itemId, delta) => {
        refreshSubmissionKey();
        setCart(prev => {
            return prev.map(i => {
                if (i.itemId === itemId) {
                    return { ...i, quantity: i.quantity + delta };
                }
                return i;
            }).filter(i => i.quantity > 0);
        });
    };

    const handleItemNote = (itemId, notes) => {
        setCart(prev => prev.map(i => (i.itemId === itemId ? { ...i, notes } : i)));
    };

    const getQuantity = (itemId) => {
        return cart.find(i => i.itemId === itemId)?.quantity || 0;
    };

    const roundMoney = (val) => Math.round((Number(val) || 0) * 100) / 100;
    const cartTotal = roundMoney(cart.reduce((sum, item) => sum + (item.price * item.quantity), 0));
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
        try {
            const res = await fetch(`${API_URL}/api/orders`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'ngrok-skip-browser-warning': 'true'
                },
                body: JSON.stringify({
                    cafeId: cafe_slug,
                    tableId: table_id,
                    items: cart,
                    totalAmount: cartTotal,
                    notes: orderNotes.trim(),
                    customerName: customerName.trim() || 'Guest',
                    paymentStatus: 'pending',
                    idempotencyKey: submissionKeyRef.current,
                })
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                setPlacedOrder(data);
                setOrderStatus('success');
                setCart([]);
                setOrderNotes('');
                setIsCartOpen(false);
                refreshSubmissionKey();
            } else {
                setOrderStatus('idle');
                setOrderError(data.message || 'Order failed. Try again.');
            }
        } catch (err) {
            setOrderStatus('idle');
            setOrderError('Network error. Please try again.');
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

    if (orderStatus === 'success') {
        return (
            <div className="flex flex-col items-center justify-center min-h-screen bg-cream px-6 text-center animate-in fade-in zoom-in duration-500">
                <div className="bg-white p-6 rounded-full shadow-lg mb-6">
                    <div className="text-6xl">🎉</div>
                </div>
                <h1 className="text-3xl font-bold text-dark mb-2">Order Confirmed!</h1>
                <p className="text-dark/60 mb-8 max-w-[280px]">Your food is being prepared with love.</p>
                <div className="bg-white p-6 rounded-2xl shadow-sm border border-wood/5 w-full max-w-xs space-y-2 text-left">
                    <div className="text-center space-y-1">
                        <p className="font-bold text-wood text-lg">Table {displayTable}</p>
                        {placedOrder?.id && (
                            <p className="text-xs font-mono text-dark/60">Order #{placedOrder.id.slice(0, 8).toUpperCase()}</p>
                        )}
                        <p className="text-xs text-dark/40">{displayCafeName}</p>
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
                    {typeof placedOrder?.totalAmount === 'number' && (
                        <p className="text-sm font-bold text-dark pt-2 border-t border-wood/10 text-center">
                            Total: ₹{placedOrder.totalAmount} (Pay at Counter)
                        </p>
                    )}
                </div>
                <button
                    onClick={() => {
                        setOrderStatus('idle');
                        setPlacedOrder(null);
                    }}
                    className="mt-8 bg-wood text-cream px-6 py-3 rounded-xl font-bold text-sm hover:opacity-90 transition-opacity"
                >
                    Order More Items
                </button>
            </div>
        );
    }

    const filteredItems = activeCategory === 'all' ? items : items.filter(i => i.categoryId === activeCategory);

    return (
        <div className="min-h-screen bg-cream pb-32 font-sans selection:bg-wood/20">
            {/* Minimal Header */}
            <div className="sticky top-0 z-20 bg-cream/80 backdrop-blur-md px-4 py-3 flex justify-between items-center border-b border-wood/5">
                <div>
                    <h1 className="font-extrabold text-xl text-dark tracking-tight leading-none">{displayCafeName}</h1>
                    <p className="text-[10px] uppercase tracking-widest text-wood font-medium">Table {displayTable}</p>
                </div>
                <div className="w-8 h-8 rounded-full bg-wood text-cream flex items-center justify-center font-bold text-xs">
                    {displayCafeName.charAt(0).toUpperCase()}
                </div>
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
                {categories.map(cat => (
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
                    {filteredItems.map(item => (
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

            {/* Floating Cart Bar (Swiggy Style) */}
            {cart.length > 0 && (
                <div className="fixed bottom-4 left-4 right-4 z-40">
                    <div className="bg-wood text-cream rounded-xl p-4 shadow-xl shadow-wood/30 flex justify-between items-center animate-in slide-in-from-bottom-10 fade-in duration-300">
                        <div className="flex flex-col">
                            <span className="text-xs font-medium text-cream/70 uppercase tracking-wider">{cartCount} Item{cartCount === 1 ? '' : 's'} • Table {displayTable}</span>
                            <span className="font-bold text-lg">₹{cartTotal}</span>
                        </div>
                        <button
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
                    <div className="bg-white w-full max-w-md rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl animate-in slide-in-from-bottom-full duration-300">
                        <div className="flex justify-between items-center mb-4">
                            <div>
                                <h2 className="text-2xl font-bold text-dark">Your Cart</h2>
                                <p className="text-xs text-wood font-medium">Table {displayTable}</p>
                            </div>
                            <button type="button" aria-label="Close cart" onClick={() => setIsCartOpen(false)} className="bg-gray-100 p-2 rounded-full text-dark"><ChevronRight className="rotate-90" /></button>
                        </div>

                        <div className="max-h-[38vh] overflow-y-auto mb-4 pr-2 space-y-3">
                            {cart.map(item => (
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
                        </div>

                        {orderError && (
                            <div className="mb-3 text-xs text-red-600 bg-red-50 px-3 py-2 rounded-lg">
                                {orderError}
                            </div>
                        )}

                        <button
                            onClick={placeOrder}
                            disabled={orderStatus === 'processing'}
                            className="w-full bg-wood text-cream py-4 rounded-xl font-bold text-lg hover:brightness-110 active:scale-[0.98] transition-all flex justify-center items-center gap-2 shadow-lg shadow-wood/20 disabled:opacity-70"
                        >
                            {orderStatus === 'processing' ? 'Placing Order...' : `Place Order • ₹${cartTotal}`}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
