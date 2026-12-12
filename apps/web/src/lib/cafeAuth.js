'use client';

export function getAuthToken() {
    if (typeof document === 'undefined') return null;
    const pairs = document.cookie.split(';');
    for (const pair of pairs) {
        const idx = pair.indexOf('=');
        if (idx === -1) continue;
        const key = pair.slice(0, idx).trim();
        if (key === 'token') {
            return decodeURIComponent(pair.slice(idx + 1).trim());
        }
    }
    return null;
}

export function getAuthenticatedCafeSlug() {
    const token = getAuthToken();
    if (!token) return null;
    try {
        const payloadPart = token.split('.')[1];
        if (!payloadPart) return null;
        const normalized = payloadPart.replace(/-/g, '+').replace(/_/g, '/');
        const payload = JSON.parse(atob(normalized));
        if (payload?.exp && payload.exp * 1000 < Date.now()) {
            return null;
        }
        return payload?.cafe?.slug || null;
    } catch {
        return null;
    }
}

export function getAuthHeaders(extra = {}) {
    const token = getAuthToken();
    return {
        'ngrok-skip-browser-warning': 'true',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...extra,
    };
}

export function clearAuthToken() {
    if (typeof document === 'undefined') return;
    document.cookie = 'token=; path=/; max-age=0';
}
