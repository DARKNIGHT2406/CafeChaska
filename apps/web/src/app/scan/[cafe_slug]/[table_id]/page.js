'use client';

import { use, useEffect, useState } from 'react';
import CafeBrandLogo from '@/components/CafeBrandLogo';
import LegalFooter from '@/components/LegalFooter';
import MenuItemCard from '@/components/MenuItemCard';
import CartDrawerModal from '@/components/scan/CartDrawerModal';
import OrderStatusView from '@/components/scan/OrderStatusView';
import { formatTableLabel } from '@/lib/tableOrderStorage';
import { roundMoney, useTableScanOrders } from '@/hooks/useTableScanOrders';

export default function CustomerOrderPage({ params }) {
    const { cafe_slug, table_id } = use(params);
    const [activeCategory, setActiveCategory] = useState('all');

    const {
        tableInfo, tableInvalid, categories, items, cart,
        customerName, setCustomerName, orderNotes, setOrderNotes,
        orderCode, setOrderCode, paymentMethod, setPaymentMethod,
        isCartOpen, setIsCartOpen, orderStatus, setOrderStatus,
        placedOrder, trackedOrders, upiPayload,
        utrInput, setUtrInput, utrSubmitting, utrError,
        copiedUpi, refreshingOrder, nowMs, orderError, menuError, loading,
        retryMenu, handleAdd, handleUpdate, handleItemNote, placeOrder,
        handleSubmitUtr, handleCopyUpi, handleManualRefresh,
        fetchPublicOrder, returnToMenu, dismissTrackedOrder,
    } = useTableScanOrders(cafe_slug, table_id);

    const getQuantity = (itemId) => cart.find((i) => i.itemId === itemId)?.quantity || 0;
    const cartTotal = roundMoney(cart.reduce((sum, item) => sum + item.price * item.quantity, 0));
    const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);
    const displayTable = tableInfo?.tableNumber || table_id?.slice(0, 4);
    const displayTableLabel = formatTableLabel(displayTable);
    const displayCafeName = tableInfo?.cafeName || cafe_slug;

    useEffect(() => {
        if (tableInfo?.cafeName) {
            document.title = `${tableInfo.cafeName} | Menu`;
        }
    }, [tableInfo?.cafeName]);

    if (loading) {
        return <div className="flex justify-center items-center h-screen bg-cream text-wood animate-pulse">Loading Menu...</div>;
    }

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
        return (
            <OrderStatusView
                tableInfo={tableInfo}
                displayCafeName={displayCafeName}
                displayTable={displayTable}
                placedOrder={placedOrder}
                trackedOrders={trackedOrders}
                upiPayload={upiPayload}
                utrInput={utrInput}
                onUtrChange={setUtrInput}
                utrSubmitting={utrSubmitting}
                utrError={utrError}
                onSubmitUtr={handleSubmitUtr}
                copiedUpi={copiedUpi}
                onCopyUpi={handleCopyUpi}
                refreshingOrder={refreshingOrder}
                onManualRefresh={handleManualRefresh}
                nowMs={nowMs}
                onSelectOrder={fetchPublicOrder}
                onReturnToMenu={returnToMenu}
                onDismissOrder={dismissTrackedOrder}
            />
        );
    }

    const filteredItems = activeCategory === 'all' ? items : items.filter((i) => i.categoryId === activeCategory);

    return (
        <div className="min-h-screen bg-cream pb-32 font-sans selection:bg-wood/20">
            <div className="sticky top-0 z-20 min-h-[61px] bg-cream/80 backdrop-blur-md px-4 py-3 flex justify-between items-center border-b border-wood/5">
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
                        <p className="text-[10px] uppercase tracking-widest text-wood font-medium mt-0.5">{displayTableLabel}</p>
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

            <div className="sticky top-[61px] z-10 bg-cream pt-2 pb-4 px-4 flex gap-3 overflow-x-auto scrollbar-hide mask-gradient-right">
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
                        onClick={retryMenu}
                        className="px-3 py-1 rounded-lg bg-red-600 text-white text-xs font-semibold shrink-0"
                    >
                        Retry
                    </button>
                </div>
            )}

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

                <LegalFooter className="mt-8" />
            </div>

            <CartDrawerModal
                cart={cart}
                cartCount={cartCount}
                cartTotal={cartTotal}
                displayTable={displayTable}
                isCartOpen={isCartOpen}
                onOpenCart={() => setIsCartOpen(true)}
                onCloseCart={() => setIsCartOpen(false)}
                onUpdateQuantity={handleUpdate}
                onItemNote={handleItemNote}
                customerName={customerName}
                onCustomerNameChange={setCustomerName}
                orderNotes={orderNotes}
                onOrderNotesChange={setOrderNotes}
                tableInfo={tableInfo}
                paymentMethod={paymentMethod}
                onPaymentMethodChange={setPaymentMethod}
                orderCode={orderCode}
                onOrderCodeChange={setOrderCode}
                orderError={orderError}
                orderStatus={orderStatus}
                onPlaceOrder={placeOrder}
            />
        </div>
    );
}
