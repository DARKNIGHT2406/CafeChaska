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

export function buildUpiUri({
    upiId,
    payeeName,
    amount,
    reference,
    note,
}: {
    upiId: string;
    payeeName?: string;
    amount: number | string;
    reference: string;
    note?: string;
}): string {
    const params = new URLSearchParams({
        pa: upiId,
        pn: payeeName || 'Cafe',
        tr: reference,
        tn: note || `Order ${reference}`,
        am: (Math.round((Number(amount) || 0) * 100) / 100).toFixed(2),
        cu: 'INR',
    });
    return `upi://pay?${params.toString()}`;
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
        note: `Order ${reference} - ${cafeName || cleanPayee}`.slice(0, 80),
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
