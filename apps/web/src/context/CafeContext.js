'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { API_URL } from '@/config';
import { getAuthHeaders } from '@/lib/cafeAuth';
import { hasPermission } from '@/lib/permissions';

const CafeContext = createContext(null);

export function CafeProvider({
    cafeSlug,
    initialCafe = null,
    initialUser = null,
    initialBillingEnabled = false,
    initialEntitlement = null,
    children,
}) {
    const pathname = usePathname();
    const [cafe, setCafe] = useState(() => initialCafe || { slug: cafeSlug, name: cafeSlug, theme: 'japandi' });
    const [user, setUser] = useState(() => initialUser);
    const [billingEnabled, setBillingEnabled] = useState(() => Boolean(initialBillingEnabled));
    const [entitlement, setEntitlement] = useState(() => initialEntitlement);
    const [loading, setLoading] = useState(!initialCafe);
    const [streamState, setStreamState] = useState({ slug: null, connected: false });
    const [tabVisible, setTabVisible] = useState(() => (typeof document === 'undefined' ? true : !document.hidden));
    const orderListenersRef = useRef(new Set());
    const isAuthenticated = Boolean(cafe?.id && cafe?.slug === cafeSlug);
    const can = useCallback((permission) => hasPermission(user?.role || 'owner', permission), [user?.role]);
    const isOwner = (user?.role || 'owner') === 'owner';
    const streamConnected = Boolean(isAuthenticated && cafeSlug && tabVisible && streamState.slug === cafeSlug && streamState.connected);

    const subscribeOrderEvents = useCallback((listener) => {
        if (typeof listener !== 'function') return () => {};
        orderListenersRef.current.add(listener);
        return () => {
            orderListenersRef.current.delete(listener);
        };
    }, []);

    useEffect(() => {
        if (typeof document === 'undefined') return;
        const onVisibilityChange = () => {
            const visible = !document.hidden;
            setTabVisible(visible);
            if (visible) {
                for (const listener of orderListenersRef.current) {
                    try {
                        listener('sync', { cafeId: cafeSlug });
                    } catch {
                        // Isolate subscriber errors
                    }
                }
            }
        };
        document.addEventListener('visibilitychange', onVisibilityChange);
        return () => document.removeEventListener('visibilitychange', onVisibilityChange);
    }, [cafeSlug]);

    useEffect(() => {
        if (!isAuthenticated || !cafeSlug || !tabVisible) {
            return;
        }

        let eventSource = null;
        try {
            eventSource = new EventSource(`${API_URL}/api/orders/${cafeSlug}/stream`, {
                withCredentials: true,
            });

            const emitEvent = (eventType, rawData) => {
                let payload = null;
                try {
                    payload = JSON.parse(rawData || '{}');
                } catch {
                    return;
                }
                if (!payload || payload.cafeId !== cafeSlug) return;
                for (const listener of orderListenersRef.current) {
                    try {
                        listener(eventType, payload);
                    } catch {
                        // Isolate subscriber errors
                    }
                }
            };

            eventSource.addEventListener('connected', () => {
                setStreamState({ slug: cafeSlug, connected: true });
            });
            eventSource.addEventListener('new-order', (event) => emitEvent('new-order', event.data));
            eventSource.addEventListener('order-updated', (event) => emitEvent('order-updated', event.data));
            eventSource.onerror = () => {
                setStreamState({ slug: cafeSlug, connected: false });
            };
        } catch {
            // Keep streamConnected false when EventSource is unavailable
        }

        return () => {
            if (eventSource) eventSource.close();
        };
    }, [cafeSlug, isAuthenticated, tabVisible]);

    const refreshCafe = useCallback(async () => {
        if (!cafeSlug) {
            setLoading(false);
            return null;
        }
        try {
            const endpoint = isOwner ? `${API_URL}/api/cafe/settings` : `${API_URL}/api/auth/me`;
            const res = await fetch(endpoint, {
                headers: getAuthHeaders(),
                credentials: 'include',
            });
            if (!res.ok) return null;
            const data = await res.json();
            if (data?.user) {
                setUser(data.user);
            }
            if (typeof data?.billingEnabled === 'boolean') {
                setBillingEnabled(data.billingEnabled);
            }
            if (Object.prototype.hasOwnProperty.call(data || {}, 'entitlement')) {
                setEntitlement(data.entitlement || null);
            }
            if (data?.cafe) {
                setCafe(data.cafe);
                return data.cafe;
            }
        } catch {
            // Keep fallback cafe state on transient errors
        } finally {
            setLoading(false);
        }
        return null;
    }, [cafeSlug, isOwner]);

    useEffect(() => {
        if (initialCafe && initialCafe.slug === cafeSlug) {
            return;
        }
        if (!cafeSlug) {
            return;
        }
        let active = true;
        const load = async () => {
            try {
                const res = await fetch(`${API_URL}/api/auth/me`, {
                    headers: getAuthHeaders(),
                    credentials: 'include',
                });
                if (!res.ok || !active) return;
                const data = await res.json();
                if (active && data?.user) {
                    setUser(data.user);
                }
                if (active && typeof data?.billingEnabled === 'boolean') {
                    setBillingEnabled(data.billingEnabled);
                }
                if (active && Object.prototype.hasOwnProperty.call(data || {}, 'entitlement')) {
                    setEntitlement(data.entitlement || null);
                }
                if (active && data?.cafe) {
                    setCafe(data.cafe);
                }
            } catch {
                // Keep fallback cafe state on transient errors
            } finally {
                if (active) setLoading(false);
            }
        };
        load();
        return () => { active = false; };
    }, [cafeSlug, initialCafe]);

    useEffect(() => {
        const displayName = cafe?.name || cafeSlug;
        if (!displayName) return;
        let section = 'Dashboard';
        if (pathname?.includes('/order-management')) section = 'Order Management';
        else if (pathname?.includes('/menu-management')) section = 'Menu';
        else if (pathname?.includes('/table-management')) section = 'Tables';
        else if (pathname?.includes('/settings')) section = 'Settings';
        document.title = `${displayName} | ${section}`;
    }, [cafe?.name, cafeSlug, pathname]);

    const updateCafeProfile = useCallback(async ({ name, logoUrl, orderCodeEnabled }) => {
        const nextName = name !== undefined ? String(name || '').trim() : undefined;
        const hasLogoUpdate = logoUrl !== undefined;
        const nextLogoUrl = hasLogoUpdate ? (logoUrl || null) : undefined;
        const hasOrderCodeUpdate = orderCodeEnabled !== undefined;
        const prevCafe = cafe;

        // Optimistic UI update so sidebar/header/title/logo reflect immediately
        setCafe((cur) => ({
            ...cur,
            ...(nextName !== undefined ? { name: nextName } : {}),
            ...(hasLogoUpdate ? { logoUrl: nextLogoUrl, logo_url: nextLogoUrl } : {}),
            ...(hasOrderCodeUpdate ? { orderCodeEnabled: Boolean(orderCodeEnabled) } : {}),
        }));

        try {
            const payload = { cafeId: cafeSlug };
            if (nextName !== undefined) payload.name = nextName;
            if (hasLogoUpdate) payload.logoUrl = nextLogoUrl;
            if (hasOrderCodeUpdate) payload.orderCodeEnabled = Boolean(orderCodeEnabled);

            const res = await fetch(`${API_URL}/api/cafe/settings`, {
                method: 'PATCH',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify(payload),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to update cafe settings');
            }
            if (data?.cafe) {
                setCafe({
                    ...data.cafe,
                    ...(data.dailyOrderCode !== undefined ? { dailyOrderCode: data.dailyOrderCode } : {}),
                });
            }
            return data.cafe;
        } catch (err) {
            setCafe(prevCafe);
            throw err;
        }
    }, [cafe, cafeSlug]);

    const updateCafeName = useCallback(
        async (rawName) => updateCafeProfile({ name: String(rawName || '').trim() }),
        [updateCafeProfile]
    );

    return (
        <CafeContext.Provider
            value={{
                cafe,
                user,
                setUser,
                isOwner,
                can,
                loading,
                billingEnabled,
                entitlement,
                isAuthenticated,
                streamConnected,
                subscribeOrderEvents,
                updateCafeName,
                updateCafeProfile,
                refreshCafe,
            }}
        >
            {children}
        </CafeContext.Provider>
    );
}

export function useCafe() {
    const ctx = useContext(CafeContext);
    if (!ctx) {
        throw new Error('useCafe must be used within a CafeProvider');
    }
    return ctx;
}
