import QRCode from 'qrcode';
import { sanitizeCafeName } from '@/lib/cafeValidation';

export const UPI_ID_REGEX = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,64}$/;
export const UTR_REGEX = /^\d{12}$/;
export const MAX_UPI_ID_LENGTH = 120;
export const MAX_PAYEE_NAME_LENGTH = 50;
export const LATE_UTR_GRACE_MINUTES = 30;
export const LATE_UTR_GRACE_MS = LATE_UTR_GRACE_MINUTES * 60_000;

export type UpiConfigValidation =
    | { valid: true; upiId: string; payeeName: string }
    | { valid: false; error: string };

export interface UpiPayload {
    upiId: string;
    payeeName: string;
    amount: number;
    reference: string;
    upiUri: string;
    qrCodeData: string;
    expiresAt: string | null;
}

export function normalizeUpiId(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    return raw.trim().toLowerCase();
}

export function validateUpiConfig(
    rawUpiId: unknown,
    rawPayeeName: unknown,
    fallbackName = 'Cafe'
): UpiConfigValidation {
    const upiId = normalizeUpiId(rawUpiId);
    const payeeName = sanitizeCafeName(rawPayeeName || '') || sanitizeCafeName(fallbackName) || 'Cafe';

    if (!upiId) {
        return { valid: true, upiId: '', payeeName: payeeName.slice(0, MAX_PAYEE_NAME_LENGTH) };
    }

    if (upiId.length > MAX_UPI_ID_LENGTH || !UPI_ID_REGEX.test(upiId)) {
        return { valid: false, error: 'Enter a valid UPI ID (e.g. merchant@okaxis or name@upi)' };
    }

    if (payeeName.length > MAX_PAYEE_NAME_LENGTH) {
        return { valid: false, error: `Payee name must be ${MAX_PAYEE_NAME_LENGTH} characters or fewer` };
    }

    return { valid: true, upiId, payeeName };
}

export function normalizeUtr(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    return raw.trim();
}

export function isValidUtr(raw: unknown): boolean {
    return UTR_REGEX.test(normalizeUtr(raw));
}

export function makeOrderPaymentReference(orderId: unknown): string {
    const clean = String(orderId || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    return `CC${clean.slice(0, 10)}`;
}

const MINIMAL_UPI_PAY_KEYS = new Set(['pa', 'pn', 'am', 'cu']);
const SHORT_PAYEE_MAX_LEN = 30;

function sanitizeUpiText(raw: unknown, fallback: string, maxLen: number): string {
    const cleaned = String(raw || '')
        .replace(/[^a-zA-Z0-9 ]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return (cleaned || fallback).slice(0, maxLen).trim();
}

export function buildUpiUri({
    upiId,
    payeeName,
    amount,
    note,
    includeNote = false,
}: {
    upiId: string;
    payeeName?: string;
    amount: number | string;
    reference?: string;
    note?: string;
    includeNote?: boolean;
}): string {
    // Keep strictly minimal NPCI VPA fields (pa, pn, am, cu) to avoid unsigned tr/mc/tn/url
    // risk-policy rejections on PhonePe, GPay, and Paytm browser intents.
    // Uses RFC 3986 `%20` percent-encoding rather than `URLSearchParams` `+` encoding.
    const cleanPayee = sanitizeUpiText(payeeName, 'Cafe', SHORT_PAYEE_MAX_LEN);
    const numericAmt = Math.max(0, Number(amount) || 0);
    const formattedAmount = (Math.round(numericAmt * 100) / 100).toFixed(2);

    const pairs: Array<[string, string]> = [
        ['pa', upiId],
        ['pn', cleanPayee],
        ['am', formattedAmount],
        ['cu', 'INR'],
    ];
    if (includeNote && note) {
        const cleanNote = sanitizeUpiText(note, '', 40);
        if (cleanNote) pairs.push(['tn', cleanNote]);
    }
    const query = pairs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    return `upi://pay?${query}`;
}

export type ClientDevicePlatform = 'android' | 'ios' | 'desktop';

export function detectClientDevicePlatform(userAgent = '', maxTouchPoints = 0): ClientDevicePlatform {
    const ua = String(userAgent || '').toLowerCase();
    if (/android/.test(ua)) return 'android';
    if (/iphone|ipod|ipad/.test(ua)) return 'ios';
    if (/macintosh/.test(ua) && Number(maxTouchPoints) > 1) return 'ios';
    return 'desktop';
}

export function buildUpiAppUris(upiUri: unknown): {
    upiUri: string;
    gpayUri: string | null;
    phonepeUri: string | null;
    paytmUri: string | null;
} {
    const raw = typeof upiUri === 'string' ? upiUri.trim() : '';
    const prefix = 'upi://pay?';
    if (!raw.startsWith(prefix)) {
        return { upiUri: raw, gpayUri: null, phonepeUri: null, paytmUri: null };
    }
    const rawQuery = raw.slice(prefix.length);
    const cleanPairs: string[] = [];
    for (const part of rawQuery.split('&')) {
        const eqIdx = part.indexOf('=');
        if (eqIdx === -1) continue;
        const key = part.slice(0, eqIdx).trim().toLowerCase();
        if (!MINIMAL_UPI_PAY_KEYS.has(key)) continue;
        cleanPairs.push(`${key}=${part.slice(eqIdx + 1)}`);
    }
    const query = cleanPairs.length > 0 ? cleanPairs.join('&') : rawQuery;
    const sanitizedUpiUri = `${prefix}${query}`;
    return {
        upiUri: sanitizedUpiUri,
        gpayUri: `tez://upi/pay?${query}`,
        phonepeUri: `phonepe://pay?${query}`,
        paytmUri: `paytmmp://pay?${query}`,
    };
}

export async function buildUpiPaymentPayload({
    upiId,
    payeeName,
    cafeName,
    amount,
    reference,
    expiresAt,
}: {
    upiId: string;
    payeeName?: string;
    cafeName?: string;
    amount: number | string;
    reference: string;
    expiresAt?: string | null;
}): Promise<UpiPayload> {
    const cleanPayee = payeeName || cafeName || 'Cafe';
    const upiUri = buildUpiUri({
        upiId,
        payeeName: cleanPayee,
        amount,
        reference,
    });
    const qrCodeData = await QRCode.toDataURL(upiUri);
    return {
        upiId,
        payeeName: cleanPayee,
        amount: Math.round((Number(amount) || 0) * 100) / 100,
        reference,
        upiUri,
        qrCodeData,
        expiresAt: expiresAt || null,
    };
}
