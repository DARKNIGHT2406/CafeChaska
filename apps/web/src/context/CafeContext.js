'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { API_URL } from '@/config';
import { getAuthenticatedCafeSlug, getAuthHeaders } from '@/lib/cafeAuth';

const CafeContext = createContext(null);

export function CafeProvider({ cafeSlug, initialCafe = null, children }) {
    const [cafe, setCafe] = useState(() => initialCafe || { slug: cafeSlug, name: cafeSlug, theme: 'japandi' });
    const [loading, setLoading] = useState(!initialCafe);

    const refreshCafe = useCallback(async () => {
        if (!cafeSlug || getAuthenticatedCafeSlug() !== cafeSlug) {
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
        if (!cafeSlug || getAuthenticatedCafeSlug() !== cafeSlug) {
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
        if (displayName) {
            document.title = `${displayName} | Dashboard`;
        }
    }, [cafe?.name, cafeSlug]);

    const updateCafeName = useCallback(async (rawName) => {
        const nextName = String(rawName || '').trim();
        const prevCafe = cafe;

        // Optimistic UI update so sidebar/header/title reflect immediately
        setCafe((cur) => ({ ...cur, name: nextName }));

        try {
            const res = await fetch(`${API_URL}/api/cafe/settings`, {
                method: 'PATCH',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ cafeId: cafeSlug, name: nextName }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to update cafe name');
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

    return (
        <CafeContext.Provider value={{ cafe, loading, updateCafeName, refreshCafe }}>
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
