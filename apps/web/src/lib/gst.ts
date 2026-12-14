export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

export interface GstBreakdown {
    enabled: true;
    mode: 'inclusive';
    gstin: string;
    rate: number;
    cgstRate: number;
    sgstRate: number;
    taxableAmount: number;
    cgstAmount: number;
    sgstAmount: number;
    totalTax: number;
    grandTotal: number;
}

export type GstValidationResult =
    | { valid: true; gstEnabled: boolean; gstin: string; gstRate: number }
    | { valid: false; error: string };

export function roundCurrency(value: unknown): number {
    return Math.round((Number(value) || 0) * 100) / 100;
}

export function normalizeGstin(value: unknown): string {
    return String(value || '')
        .trim()
        .toUpperCase()
        .replace(/[^0-9A-Z]/g, '');
}

export function validateGstConfig({
    gstEnabled,
    gstin,
    gstRate,
}: {
    gstEnabled: unknown;
    gstin?: unknown;
    gstRate?: unknown;
}): GstValidationResult {
    if (typeof gstEnabled !== 'boolean') {
        return { valid: false, error: 'gstEnabled must be a boolean' };
    }

    const cleanGstin = normalizeGstin(gstin);
    const parsedRate = gstRate === undefined || gstRate === '' || gstRate === null ? 5 : Number(gstRate);

    if (!Number.isFinite(parsedRate) || parsedRate < 0 || parsedRate > 28) {
        return { valid: false, error: 'GST rate must be between 0% and 28%' };
    }
    const cleanRate = roundCurrency(parsedRate);

    if (gstEnabled) {
        if (!GSTIN_REGEX.test(cleanGstin)) {
            return {
                valid: false,
                error: 'Enter a valid 15-character GSTIN (e.g. 29ABCDE1234F1Z5) to enable GST billing',
            };
        }
    } else if (cleanGstin && !GSTIN_REGEX.test(cleanGstin)) {
        return {
            valid: false,
            error: 'GSTIN format is invalid (expected 15 alphanumeric characters)',
        };
    }

    return {
        valid: true,
        gstEnabled,
        gstin: cleanGstin,
        gstRate: cleanRate,
    };
}

/**
 * Calculates GST breakdown when menu item prices are GST-inclusive.
 * Returns null when GST is disabled for the cafe.
 */
export function calculateInclusiveGstBreakdown({
    totalAmount,
    gstEnabled,
    gstin = '',
    gstRate = 5,
}: {
    totalAmount: number | string;
    gstEnabled: boolean;
    gstin?: string;
    gstRate?: number | string;
}): GstBreakdown | null {
    if (!gstEnabled) return null;

    const grandTotal = roundCurrency(totalAmount);
    const rate = roundCurrency(gstRate);
    if (rate <= 0) {
        return {
            enabled: true,
            mode: 'inclusive',
            gstin: normalizeGstin(gstin),
            rate: 0,
            cgstRate: 0,
            sgstRate: 0,
            taxableAmount: grandTotal,
            cgstAmount: 0,
            sgstAmount: 0,
            totalTax: 0,
            grandTotal,
        };
    }

    const taxableAmount = roundCurrency(grandTotal / (1 + rate / 100));
    const totalTax = roundCurrency(grandTotal - taxableAmount);
    const cgstAmount = roundCurrency(totalTax / 2);
    const sgstAmount = roundCurrency(totalTax - cgstAmount);
    const halfRate = roundCurrency(rate / 2);

    return {
        enabled: true,
        mode: 'inclusive',
        gstin: normalizeGstin(gstin),
        rate,
        cgstRate: halfRate,
        sgstRate: roundCurrency(rate - halfRate),
        taxableAmount,
        cgstAmount,
        sgstAmount,
        totalTax,
        grandTotal,
    };
}
