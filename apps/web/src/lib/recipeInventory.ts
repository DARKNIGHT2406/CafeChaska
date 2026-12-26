export const RECIPE_BASE_UNITS = ['g', 'ml', 'pcs'] as const;
export type RecipeBaseUnit = (typeof RECIPE_BASE_UNITS)[number];

export const STOCK_LEDGER_REASONS = [
    'purchase',
    'order_deduct',
    'order_cancel_reversal',
    'wastage',
    'physical_adjustment',
] as const;
export type StockLedgerReason = (typeof STOCK_LEDGER_REASONS)[number];

const UNIT_CONVERSIONS: Record<string, { baseUnit: RecipeBaseUnit; multiplier: number; label: string }> = {
    g: { baseUnit: 'g', multiplier: 1, label: 'g' },
    gram: { baseUnit: 'g', multiplier: 1, label: 'g' },
    grams: { baseUnit: 'g', multiplier: 1, label: 'g' },
    kg: { baseUnit: 'g', multiplier: 1000, label: 'kg' },
    kilogram: { baseUnit: 'g', multiplier: 1000, label: 'kg' },
    ml: { baseUnit: 'ml', multiplier: 1, label: 'ml' },
    l: { baseUnit: 'ml', multiplier: 1000, label: 'l' },
    litre: { baseUnit: 'ml', multiplier: 1000, label: 'litre' },
    liter: { baseUnit: 'ml', multiplier: 1000, label: 'litre' },
    litres: { baseUnit: 'ml', multiplier: 1000, label: 'litre' },
    pcs: { baseUnit: 'pcs', multiplier: 1, label: 'pcs' },
    pc: { baseUnit: 'pcs', multiplier: 1, label: 'pcs' },
    piece: { baseUnit: 'pcs', multiplier: 1, label: 'pcs' },
    pieces: { baseUnit: 'pcs', multiplier: 1, label: 'pcs' },
    dozen: { baseUnit: 'pcs', multiplier: 12, label: 'dozen' },
};

export const COMPATIBLE_INPUT_UNITS: Record<RecipeBaseUnit, readonly string[]> = {
    g: ['g', 'kg'],
    ml: ['ml', 'l', 'litre'],
    pcs: ['pcs', 'dozen'],
};

export function roundQty(val: unknown): number {
    return Math.round((Number(val) || 0) * 1000) / 1000;
}

export function normalizeBaseUnit(raw: unknown): RecipeBaseUnit | null {
    const clean = String(raw || '').trim().toLowerCase();
    if (clean === 'g' || clean === 'ml' || clean === 'pcs') {
        return clean;
    }
    return null;
}

export function sanitizeIngredientName(raw: unknown): string {
    return String(raw || '')
        .replace(/[\u0000-\u001F\u007F<>]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
}

export function normalizeIngredientKey(name: unknown): string {
    return sanitizeIngredientName(name).toLowerCase();
}

export function sanitizeLedgerNotes(raw: unknown): string {
    return String(raw || '')
        .replace(/[\u0000-\u001F\u007F<>]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200);
}

export function convertToBaseUnit({
    quantity,
    inputUnit,
    baseUnit,
    allowZero = false,
}: {
    quantity: unknown;
    inputUnit: unknown;
    baseUnit: RecipeBaseUnit;
    allowZero?: boolean;
}):
    | { valid: true; baseQuantity: number; multiplier: number; normalizedInputUnit: string }
    | { valid: false; error: string } {
    const num = Number(quantity);
    if (!Number.isFinite(num) || (allowZero ? num < 0 : num <= 0)) {
        return {
            valid: false,
            error: allowZero ? 'Quantity must be zero or positive' : 'Quantity must be greater than zero',
        };
    }

    const cleanInput = String(inputUnit || baseUnit).trim().toLowerCase();
    const entry = UNIT_CONVERSIONS[cleanInput];
    if (!entry) {
        return { valid: false, error: `Unsupported unit "${cleanInput}"` };
    }
    if (entry.baseUnit !== baseUnit) {
        return {
            valid: false,
            error: `Cannot convert "${cleanInput}" to ingredient base unit "${baseUnit}"`,
        };
    }

    return {
        valid: true,
        baseQuantity: roundQty(num * entry.multiplier),
        multiplier: entry.multiplier,
        normalizedInputUnit: entry.label,
    };
}

export function formatOrderLedgerRefId(orderId: string, ingredientId: string): string {
    return `${String(orderId).trim()}:${String(ingredientId).trim()}`;
}

export function computeStockVariance({
    theoreticalStock,
    actualStock,
}: {
    theoreticalStock: number;
    actualStock: number;
}): {
    theoreticalStock: number;
    actualStock: number;
    variance: number;
    status: 'matched' | 'shortage' | 'excess';
} {
    const theoretical = roundQty(theoreticalStock);
    const actual = roundQty(actualStock);
    const variance = roundQty(actual - theoretical);
    const status = variance === 0 ? 'matched' : variance < 0 ? 'shortage' : 'excess';
    return { theoreticalStock: theoretical, actualStock: actual, variance, status };
}
