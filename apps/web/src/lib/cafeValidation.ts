export const MAX_CAFE_NAME_LENGTH = 50;
export const MAX_CAFE_ADDRESS_LENGTH = 160;
export const MAX_LOGO_FILE_BYTES = 2 * 1024 * 1024; // 2 MB raw file input
export const MAX_LOGO_DATA_URL_LENGTH = 300_000; // Covers <= 200KB compressed image + base64 overhead
export const MAX_LOGO_HTTPS_URL_LENGTH = 1024;
export const ALLOWED_LOGO_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export const CAFE_SLUG_REGEX = /^[A-Za-z0-9-]{3,40}$/;
export const RESERVED_CAFE_SLUGS = new Set([
    'login',
    'signup',
    'forgot-password',
    'reset-password',
    'privacy',
    'terms',
    'refund-policy',
    'contact',
    'superadmin',
    'demo',
    'favicon.ico',
    'api',
    'scan',
    'workers',
    'dashboard',
    'static',
    '_next',
    'robots.txt',
    'sitemap.xml',
    'manifest.webmanifest',
    'health',
    'billing',
    'settings',
    'admin',
    'uploads',
]);

export function isReservedCafeSlug(slug: unknown): boolean {
    const clean = String(slug || '').trim().toLowerCase();
    return Boolean(clean && RESERVED_CAFE_SLUGS.has(clean));
}

const BASE64_LOGO_DATA_URL_REGEX = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const SAFE_MENU_RASTER_DATA_URL_REGEX = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;

export function isSafeMenuMediaUrl(url: unknown, maxLen = 2_000_000): boolean {
    if (!url) return true;
    if (typeof url !== 'string' || url.length > maxLen) return false;
    const trimmed = url.trim();
    if (!trimmed) return true;

    if (trimmed.startsWith('data:')) {
        return SAFE_MENU_RASTER_DATA_URL_REGEX.test(trimmed);
    }
    if (trimmed.startsWith('/')) {
        return trimmed.startsWith('/images/') && !trimmed.includes('..') && !trimmed.startsWith('//');
    }
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

export type CafeNameValidation =
    | { valid: true; name: string }
    | { valid: false; error: string };

export type CafeLogoValidation =
    | { valid: true; logoUrl: string | null }
    | { valid: false; error: string };

export type CafeAddressValidation =
    | { valid: true; address: string }
    | { valid: false; error: string };

export function sanitizeCafeName(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    return raw
        .replace(/[\u0000-\u001F\u007F<>]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

export function validateCafeName(raw: unknown): CafeNameValidation {
    const cleaned = sanitizeCafeName(raw);
    if (!cleaned) {
        return { valid: false, error: 'Cafe name cannot be empty' };
    }
    if (cleaned.length > MAX_CAFE_NAME_LENGTH) {
        return { valid: false, error: `Cafe name must be ${MAX_CAFE_NAME_LENGTH} characters or fewer` };
    }
    return { valid: true, name: cleaned };
}

export function validateCafeAddress(raw: unknown): CafeAddressValidation {
    if (raw === null || raw === undefined || raw === '') {
        return { valid: true, address: '' };
    }
    if (typeof raw !== 'string') {
        return { valid: false, error: 'Address must be text' };
    }
    const cleaned = sanitizeCafeName(raw);
    if (cleaned.length > MAX_CAFE_ADDRESS_LENGTH) {
        return { valid: false, error: `Address must be ${MAX_CAFE_ADDRESS_LENGTH} characters or fewer` };
    }
    return { valid: true, address: cleaned };
}

export function validateCafeLogoUrl(rawLogoUrl: unknown): CafeLogoValidation {
    if (rawLogoUrl === null || rawLogoUrl === undefined || rawLogoUrl === '') {
        return { valid: true, logoUrl: null };
    }
    if (typeof rawLogoUrl !== 'string') {
        return { valid: false, error: 'Logo value must be a valid image URL or base64 data URL' };
    }

    const trimmed = rawLogoUrl.trim();
    if (!trimmed) {
        return { valid: true, logoUrl: null };
    }

    if (trimmed.startsWith('data:')) {
        if (!BASE64_LOGO_DATA_URL_REGEX.test(trimmed)) {
            return { valid: false, error: 'Logo must be a valid PNG, JPG, or WEBP image' };
        }
        if (trimmed.length > MAX_LOGO_DATA_URL_LENGTH) {
            return { valid: false, error: 'Compressed logo is too large (must be 200KB or smaller)' };
        }
        return { valid: true, logoUrl: trimmed };
    }

    if (trimmed.length > MAX_LOGO_HTTPS_URL_LENGTH) {
        return { valid: false, error: 'Logo URL is too long' };
    }

    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:') {
            return { valid: false, error: 'Logo URL must use https://' };
        }
        return { valid: true, logoUrl: trimmed };
    } catch {
        return { valid: false, error: 'Logo must be a valid HTTPS URL or PNG/JPG/WEBP image' };
    }
}
