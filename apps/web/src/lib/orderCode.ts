import crypto from 'node:crypto';
import { getJwtSecret } from '@/lib/serverAuth';

export function getIstDateKey(date: Date = new Date()): string {
    return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

export function deriveDailyOrderCode(cafeSlug: string, date: Date = new Date()): string {
    const cleanSlug = String(cafeSlug || '').trim();
    if (!cleanSlug) {
        throw new Error('cafeSlug is required to derive daily order code');
    }
    const dateKey = getIstDateKey(date);
    const hmac = crypto
        .createHmac('sha256', `${getJwtSecret()}:daily-order-code`)
        .update(`${cleanSlug}:${dateKey}`, 'utf8')
        .digest();
    const numeric = hmac.readUInt32BE(0) % 10000;
    return String(numeric).padStart(4, '0');
}

export function verifyDailyOrderCode(
    cafeSlug: string,
    suppliedCode: unknown,
    date: Date = new Date()
): boolean {
    const clean =
        typeof suppliedCode === 'string' || typeof suppliedCode === 'number'
            ? String(suppliedCode).trim()
            : '';
    if (!/^\d{4}$/.test(clean)) return false;
    const expected = deriveDailyOrderCode(cafeSlug, date);
    return crypto.timingSafeEqual(Buffer.from(clean, 'utf8'), Buffer.from(expected, 'utf8'));
}
