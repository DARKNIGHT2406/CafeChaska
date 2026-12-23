'use client';

import { Bell, Volume2, VolumeX } from 'lucide-react';
import { STATUS_TABS } from '@/lib/orderUiHelpers';

export default function OrderStatusHeader({
    displayCafeName,
    streamConnected,
    dailyOrderCode,
    soundEnabled,
    onToggleSound,
    newOrderBanner,
    onDismissBanner,
    activeTab,
    onSelectTab,
    tabCounts,
    error,
}) {
    return (
        <>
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

                <div className="flex flex-wrap items-center gap-2.5 self-start md:self-auto">
                    {dailyOrderCode && (
                        <div
                            aria-label="Today's order code"
                            className="inline-flex items-center gap-2 bg-amber-50 border border-amber-300 px-3.5 py-2 rounded-xl text-xs font-semibold text-amber-900 shadow-sm"
                        >
                            <span>Today&apos;s Order Code:</span>
                            <span className="font-mono text-sm font-bold tracking-widest text-wood">{dailyOrderCode}</span>
                        </div>
                    )}
                    <button
                        onClick={onToggleSound}
                        className="inline-flex items-center gap-2 bg-white border border-wood/15 px-4 py-2.5 rounded-xl text-sm font-medium text-wood hover:bg-cream/60 transition-colors shadow-sm"
                    >
                        {soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
                        {soundEnabled ? 'Alert Sound On' : 'Alert Sound Muted'}
                    </button>
                </div>
            </header>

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
                                    onSelectTab('pending');
                                    onDismissBanner();
                                }}
                                className="text-xs font-bold bg-amber-600 text-white px-3 py-1.5 rounded-lg hover:bg-amber-700"
                            >
                                View New Orders
                            </button>
                        )}
                        <button
                            onClick={onDismissBanner}
                            className="text-xs text-amber-700 hover:text-amber-900 px-2 py-1"
                        >
                            Dismiss
                        </button>
                    </div>
                </div>
            )}

            <div role="tablist" aria-label="Order status filters" className="flex flex-wrap gap-2 mb-6">
                {STATUS_TABS.map((tab) => {
                    const isActive = activeTab === tab.id;
                    const count = tabCounts[tab.id] || 0;
                    const isAlertTab = (tab.id === 'counter_pending' || tab.id === 'pending' || tab.id === 'awaiting_payment') && count > 0;
                    return (
                        <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={isActive}
                            onClick={() => onSelectTab(tab.id)}
                            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all ${isActive
                                ? 'bg-wood text-cream shadow-md'
                                : isAlertTab
                                    ? 'bg-amber-50 text-amber-900 border border-amber-300 hover:bg-amber-100'
                                    : 'bg-white text-dark/70 border border-wood/10 hover:bg-white/80'
                                }`}
                        >
                            <span>{tab.label}</span>
                            <span className={`px-2 py-0.5 text-xs rounded-full font-bold ${isActive
                                ? 'bg-cream text-wood'
                                : isAlertTab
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
        </>
    );
}
