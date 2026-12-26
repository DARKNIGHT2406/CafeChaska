'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, useEffect, useCallback } from 'react';
import { ClipboardList, LogOut, Menu, ShieldAlert, X } from 'lucide-react';
import CafeBrandLogo from '@/components/CafeBrandLogo';
import { API_URL } from '@/config';
import { useCafe } from '@/context/CafeContext';
import { getAuthHeaders } from '@/lib/cafeAuth';
import { PERMISSIONS } from '@/lib/permissions';

export default function Sidebar({ cafeSlug }) {
    const pathname = usePathname();
    const router = useRouter();
    const { cafe, user, can, isAuthenticated, streamConnected, subscribeOrderEvents } = useCafe();
    const displayName = cafe?.name || cafeSlug;
    const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
    const [pendingCount, setPendingCount] = useState(0);

    useEffect(() => {
        if (!isMobileMenuOpen) return;
        const onKeyDown = (e) => {
            if (e.key === 'Escape') setIsMobileMenuOpen(false);
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isMobileMenuOpen]);

    const isOnboardingLocked = Boolean(user?.emailVerificationRequired || user?.mustChangePassword);
    const isAuthorizedAdmin = isAuthenticated && cafe?.slug === cafeSlug && !isOnboardingLocked;
    const canViewOrders = isAuthorizedAdmin && can(PERMISSIONS.ORDERS_VIEW);

    const fetchPendingCount = useCallback(async () => {
        if (!cafeSlug || !canViewOrders) return;
        try {
            const res = await fetch(`${API_URL}/api/orders/${cafeSlug}?summary=pendingCount`, {
                headers: getAuthHeaders(),
                credentials: 'include',
            });
            if (!res.ok) return;
            const data = await res.json();
            if (typeof data?.pendingCount === 'number') {
                setPendingCount(data.pendingCount);
            }
        } catch {
            // Keep existing badge count on transient network hiccups
        }
    }, [cafeSlug, canViewOrders]);

    useEffect(() => {
        if (!canViewOrders) return;

        let active = true;
        const loadCount = async () => {
            try {
                const res = await fetch(`${API_URL}/api/orders/${cafeSlug}?summary=pendingCount`, {
                    headers: getAuthHeaders(),
                    credentials: 'include',
                });
                if (!res.ok || !active) return;
                const data = await res.json();
                if (active && typeof data?.pendingCount === 'number') {
                    setPendingCount(data.pendingCount);
                }
            } catch {
                // Keep existing badge count on transient network hiccups
            }
        };

        loadCount();

        const handleCountSync = (e) => {
            if (typeof e.detail === 'number') {
                setPendingCount(e.detail);
            }
        };
        window.addEventListener('orders:pending-count', handleCountSync);

        const unsubscribe = subscribeOrderEvents(() => {
            fetchPendingCount();
        });

        return () => {
            active = false;
            window.removeEventListener('orders:pending-count', handleCountSync);
            unsubscribe();
        };
    }, [cafeSlug, canViewOrders, fetchPendingCount, subscribeOrderEvents]);

    // Poll only while SSE is disconnected and tab is visible
    useEffect(() => {
        if (!canViewOrders || streamConnected) return;
        const interval = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            fetchPendingCount();
        }, 15000);
        return () => clearInterval(interval);
    }, [canViewOrders, streamConnected, fetchPendingCount]);

    const links = isOnboardingLocked
        ? []
        : [
        ...(can(PERMISSIONS.DASHBOARD_VIEW)
            ? [{ name: 'Dashboard', href: `/${cafeSlug}/dashboard`, icon: '📊' }]
            : []),
        ...(canViewOrders
            ? [{
                name: 'Order Management',
                href: `/${cafeSlug}/order-management`,
                iconComponent: ClipboardList,
                badge: pendingCount,
            }]
            : []),
        ...(can(PERMISSIONS.MENU_READ)
            ? [{ name: 'Menu', href: `/${cafeSlug}/menu-management`, icon: '🍔' }]
            : []),
        ...(can(PERMISSIONS.TABLES_VIEW)
            ? [{ name: 'Tables', href: `/${cafeSlug}/table-management`, icon: '🪑' }]
            : []),
        ...(can(PERMISSIONS.INVENTORY_MANAGE)
            ? [{ name: 'Inventory', href: `/${cafeSlug}/inventory`, icon: '📦' }]
            : []),
        ...(can(PERMISSIONS.SETTINGS_MANAGE)
            ? [{ name: 'Settings', href: `/${cafeSlug}/settings`, icon: '⚙️' }]
            : []),
    ];

    const toggleMenu = () => setIsMobileMenuOpen(!isMobileMenuOpen);

    const [revokingAll, setRevokingAll] = useState(false);

    const handleLogout = async () => {
        try {
            await fetch(`${API_URL}/api/auth/logout`, {
                method: 'POST',
                credentials: 'include',
            });
        } catch {
            // Best-effort server cookie clear
        }
        setIsMobileMenuOpen(false);
        router.push('/login');
    };

    const handleLogoutAllDevices = async () => {
        if (revokingAll) return;
        setRevokingAll(true);
        try {
            const res = await fetch(`${API_URL}/api/auth/logout-all`, {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({}),
            });
            if (res.ok) {
                setIsMobileMenuOpen(false);
                router.push('/login');
            }
        } catch {
            // Keep UI interactive if transient failure occurs
        } finally {
            setRevokingAll(false);
        }
    };

    return (
        <>
            {/* Mobile Header */}
            <div aria-hidden={isMobileMenuOpen} className="md:hidden fixed top-0 left-0 right-0 bg-white border-b border-wood/10 p-4 flex justify-between items-center z-30">
                <div className="flex items-center gap-2.5 min-w-0 pr-3">
                    <CafeBrandLogo
                        logoUrl={cafe?.logoUrl}
                        cafeName={displayName}
                        sizeClass="w-8 h-8"
                        textClass="text-xs"
                        shapeClass="rounded-lg"
                    />
                    <h2 className="text-lg font-bold text-wood truncate">{displayName}</h2>
                </div>
                <button
                    type="button"
                    onClick={toggleMenu}
                    tabIndex={isMobileMenuOpen ? -1 : 0}
                    aria-label="Open navigation menu"
                    aria-expanded={isMobileMenuOpen}
                    className="p-1.5 rounded-lg text-wood hover:bg-cream focus:outline-none focus-visible:ring-2 focus-visible:ring-wood"
                >
                    <Menu size={24} />
                </button>
            </div>

            {/* Overlay for mobile */}
            {isMobileMenuOpen && (
                <div
                    className="fixed inset-0 bg-black/50 z-40 md:hidden animate-in fade-in duration-200"
                    onClick={() => setIsMobileMenuOpen(false)}
                />
            )}

            {/* Sidebar */}
            <aside className={`
                w-64 bg-white border-r border-wood/10 h-screen fixed left-0 top-0 flex flex-col shadow-sm z-50 transition-transform duration-300 ease-in-out
                ${isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full'}
                md:translate-x-0 md:flex
            `}>
                <div className="p-6 border-b border-wood/5 hidden md:block">
                    <div className="flex items-center gap-3">
                        <CafeBrandLogo
                            logoUrl={cafe?.logoUrl}
                            cafeName={displayName}
                            sizeClass="w-10 h-10"
                            textClass="text-sm"
                            shapeClass="rounded-xl"
                        />
                        <div className="min-w-0">
                            <h2 className="text-xl font-bold text-wood tracking-tight truncate">{displayName}</h2>
                            <p className="text-xs text-dark/40 uppercase tracking-widest mt-0.5">
                                {user?.role || 'owner'} • {cafeSlug}
                            </p>
                        </div>
                    </div>
                </div>

                {/* Mobile Menu Header inside Sidebar */}
                <div className="p-6 border-b border-wood/5 md:hidden flex justify-between items-center">
                    <div className="flex items-center gap-2.5 min-w-0 pr-2">
                        <CafeBrandLogo
                            logoUrl={cafe?.logoUrl}
                            cafeName={displayName}
                            sizeClass="w-8 h-8"
                            textClass="text-xs"
                            shapeClass="rounded-lg"
                        />
                        <h2 className="text-xl font-bold text-wood truncate">{displayName}</h2>
                    </div>
                    <button
                        type="button"
                        onClick={() => setIsMobileMenuOpen(false)}
                        aria-label="Close navigation menu"
                        className="p-1.5 rounded-lg text-wood hover:bg-cream focus:outline-none focus-visible:ring-2 focus-visible:ring-wood"
                    >
                        <X size={20} />
                    </button>
                </div>

                <nav className="flex-1 p-4 space-y-2 overflow-y-auto">
                    {links.map((link) => {
                        const isActive = pathname === link.href;
                        const IconComponent = link.iconComponent;
                        return (
                            <Link
                                key={link.href}
                                href={link.href}
                                onClick={() => setIsMobileMenuOpen(false)}
                                className={`flex items-center justify-between gap-2 px-3 py-3 rounded-xl transition-all ${isActive
                                    ? 'bg-wood text-cream shadow-md'
                                    : 'text-dark/60 hover:bg-cream hover:text-wood'
                                    }`}
                            >
                                <span className="flex items-center gap-2.5 min-w-0">
                                    {IconComponent ? (
                                        <IconComponent size={18} className="shrink-0" />
                                    ) : (
                                        <span className="text-lg shrink-0">{link.icon}</span>
                                    )}
                                    <span className="text-sm font-medium whitespace-nowrap">{link.name}</span>
                                </span>

                                {typeof link.badge === 'number' && link.badge > 0 && (
                                    <span
                                        aria-label={`${link.badge} pending order${link.badge === 1 ? '' : 's'}`}
                                        className={`px-2 py-0.5 text-xs font-bold rounded-full shrink-0 ${isActive
                                            ? 'bg-cream text-wood'
                                            : 'bg-amber-500 text-white animate-pulse'
                                            }`}
                                    >
                                        {link.badge}
                                    </span>
                                )}
                            </Link>
                        );
                    })}
                </nav>

                <div className="p-4 border-t border-wood/5">
                    {user?.name && (
                        <div className="px-4 py-2 mb-2 rounded-xl bg-cream/60 border border-wood/10 flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-dark truncate">{user.name}</span>
                            <span className="text-[10px] uppercase tracking-wider font-bold px-2 py-0.5 rounded-full bg-wood/10 text-wood shrink-0">
                                {user.role}
                            </span>
                        </div>
                    )}
                    <button
                        type="button"
                        onClick={handleLogoutAllDevices}
                        disabled={revokingAll}
                        aria-label="Log out of all devices"
                        className="flex items-center gap-2.5 px-4 py-2.5 mb-1 w-full text-left text-xs font-semibold text-amber-800 hover:bg-amber-50 rounded-xl transition-colors disabled:opacity-50"
                    >
                        <ShieldAlert size={15} className="shrink-0" />
                        <span>{revokingAll ? 'Signing out all devices...' : 'Log out of all devices'}</span>
                    </button>
                    <button
                        type="button"
                        onClick={handleLogout}
                        className="flex items-center gap-2.5 px-4 py-2.5 w-full text-left text-red-500 hover:bg-red-50 rounded-xl transition-colors"
                    >
                        <LogOut size={16} className="shrink-0" />
                        <span className="font-medium">Logout</span>
                    </button>
                    <p className="text-[10px] text-dark/35 text-center mt-2">Powered by Cafe Chaska</p>
                </div>
            </aside>
        </>
    );
}
