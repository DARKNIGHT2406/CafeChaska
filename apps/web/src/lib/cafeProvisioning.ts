import crypto from 'node:crypto';
import { isReservedCafeSlug } from '@/lib/cafeValidation';
import { validateNewPassword } from '@/lib/passwordPolicy';

export function toCafeSlugBase(cafeName: string): string {
    const clean = String(cafeName || '')
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 28);
    if (clean.length >= 3 && !isReservedCafeSlug(clean)) {
        return clean;
    }
    return `CAFE-${clean || 'NEW'}`.slice(0, 28);
}

export async function generateUniqueCafeSlug(
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Array<{ slug: string }>>,
    cafeName: string
): Promise<string> {
    const base = toCafeSlugBase(cafeName);
    const firstTry = await sql`SELECT slug FROM cafes WHERE slug = ${base} LIMIT 1`;
    if (firstTry.length === 0) return base;

    for (let i = 0; i < 8; i++) {
        const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
        const candidate = `${base.slice(0, 34)}-${suffix}`;
        const hit = await sql`SELECT slug FROM cafes WHERE slug = ${candidate} LIMIT 1`;
        if (hit.length === 0) return candidate;
    }
    return `CAFE-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export function normalizePhoneDigits(raw: string): string {
    const digits = String(raw || '').replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
    if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
    return digits;
}

export function generateRandomTempPassword(cafeSlug = '', cafeName = ''): string {
    for (let attempt = 0; attempt < 5; attempt++) {
        const token = crypto.randomBytes(12).toString('base64url');
        const candidate = `Tmp-${token}-9A`;
        const check = validateNewPassword(candidate, { cafeSlug, cafeName });
        if (check.valid) return candidate;
    }
    return `Tmp-${crypto.randomBytes(14).toString('hex')}-9Z`;
}
