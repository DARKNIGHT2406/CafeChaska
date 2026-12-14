'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { API_URL } from '@/config';
import { getAuthHeaders } from '@/lib/cafeAuth';

const CafeContext = createContext(null);

export function CafeProvider({ cafeSlug, initialCafe = null, children }) {
    const pathname = usePathname();
    const [cafe, setCafe] = useState(() => initialCafe || { slug: cafeSlug, name: cafeSlug, theme: 'japandi' });
    const [loading, setLoading] = useState(!initialCafe);
    const isAuthenticated = Boolean(cafe?.id && cafe?.slug === cafeSlug);

    const refreshCafe = useCallback(async () => {
        if (!cafeSlug) {
            setLoading(false);
            return null;
        }
        try {
            const res = await fetch(`${API_URL}/api/cafe/settings`, {
                headers: getAuthHeaders(),
                credentials: 'include',
            });
            if (!res.ok) return null;
            const data = await res.json();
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
    }, [cafeSlug]);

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
                const res = await fetch(`${API_URL}/api/cafe/settings`, {
                    headers: getAuthHeaders(),
                    credentials: 'include',
                });
                if (!res.ok || !active) return;
                const data = await res.json();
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
                setCafe(data.cafe);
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
        <CafeContext.Provider value={{ cafe, loading, isAuthenticated, updateCafeName, updateCafeProfile, refreshCafe }}>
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
