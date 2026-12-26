export const INVENTORY_UNITS = ['kg', 'g', 'litre', 'ml', 'pcs', 'pack', 'box'] as const;

export function roundStock(val: unknown): number {
    return Math.round((Number(val) || 0) * 1000) / 1000;
}

export function getTodayIstDate(): string {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date());
}

export function normalizeInventoryDate(raw: unknown): string | null {
    if (raw === undefined || raw === null || String(raw).trim() === '') {
        return getTodayIstDate();
    }
    const clean = String(raw).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return null;
    const parsed = new Date(`${clean}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== clean) {
        return null;
    }
    return clean;
}

export function sanitizeInventoryText(raw: unknown, maxLen: number): string {
    return String(raw || '')
        .replace(/[\u0000-\u001F\u007F<>]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

export function normalizeInventoryItemKey(name: unknown): string {
    return sanitizeInventoryText(name, 80).toLowerCase();
}

export function normalizeInventoryUnit(unit: unknown): string {
    const clean = sanitizeInventoryText(unit, 20).toLowerCase();
    return clean || '';
}

export function validateAndComputeInventory({
    openingStock,
    purchasedStock = 0,
    closingStock,
}: {
    openingStock: unknown;
    purchasedStock?: unknown;
    closingStock: unknown;
}):
    | {
          valid: true;
          openingStock: number;
          purchasedStock: number;
          closingStock: number;
          usedStock: number;
          closingOverAvailable: boolean;
      }
    | { valid: false; error: string } {
    const openNum = Number(openingStock);
    const purchNum = purchasedStock === undefined || purchasedStock === null || purchasedStock === ''
        ? 0
        : Number(purchasedStock);
    const closeNum = Number(closingStock);

    if (!Number.isFinite(openNum) || !Number.isFinite(purchNum) || !Number.isFinite(closeNum)) {
        return { valid: false, error: 'Opening, purchased, and closing stock must be valid numbers' };
    }
    if (openNum < 0 || purchNum < 0 || closeNum < 0) {
        return { valid: false, error: 'Negative stock values are not allowed' };
    }

    const opening = roundStock(openNum);
    const purchased = roundStock(purchNum);
    const closing = roundStock(closeNum);
    const available = roundStock(opening + purchased);
    const usedStock = roundStock(available - closing);
    const closingOverAvailable = closing > available;

    return {
        valid: true,
        openingStock: opening,
        purchasedStock: purchased,
        closingStock: closing,
        usedStock,
        closingOverAvailable,
    };
}

export function sanitizeCsvCell(raw: unknown): string {
    let text = String(raw ?? '').replace(/\r?\n/g, ' ');
    if (/^[=+\-@\t\r]/.test(text)) {
        text = `'${text}`;
    }
    return `"${text.replace(/"/g, '""')}"`;
}

export function formatIsoDateOnly(raw: unknown): string {
    if (!raw) return '';
    if (raw instanceof Date) return raw.toISOString().slice(0, 10);
    const str = String(raw);
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
    const d = new Date(str);
    return Number.isNaN(d.getTime()) ? str : d.toISOString().slice(0, 10);
}

export function buildInventoryCsv(
    rows: Array<{
        entryDate: string;
        itemName: string;
        unit: string;
        openingStock: number;
        purchasedStock: number;
        closingStock: number;
        usedStock: number;
        closingOverAvailable: boolean;
        updatedBy?: string;
    }>
): string {
    const header = [
        'Date',
        'Item',
        'Unit',
        'Opening Stock',
        'Purchased',
        'Closing Stock',
        'Used',
        'Flag',
        'Updated By',
    ].join(',');

    const lines = rows.map((r) =>
        [
            sanitizeCsvCell(r.entryDate),
            sanitizeCsvCell(r.itemName),
            sanitizeCsvCell(r.unit),
            r.openingStock,
            r.purchasedStock,
            r.closingStock,
            r.usedStock,
            sanitizeCsvCell(r.closingOverAvailable ? 'Closing exceeds opening + purchased' : 'OK'),
            sanitizeCsvCell(r.updatedBy || ''),
        ].join(',')
    );

    return [header, ...lines].join('\r\n');
}
