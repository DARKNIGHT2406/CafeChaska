'use client';

/**
 * Auth cookies are HttpOnly and sent automatically by the browser via `credentials: 'include'`.
 * Keep this helper strictly for merging explicit request headers without touching `document.cookie`.
 */
export function getAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return { ...extra };
}
