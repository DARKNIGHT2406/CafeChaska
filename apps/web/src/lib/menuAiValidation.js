import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';
import { NextResponse } from 'next/server';

export const MAX_AI_IMAGES = 5;
export const MAX_AI_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_AI_PDFS = 1;
export const MAX_AI_PDF_BYTES = 10 * 1024 * 1024;
export const MAX_AI_PDF_PAGES = 10;
export const MAX_AI_BATCH_ITEMS = 150;

export const MAX_ITEM_NAME_CHARS = 100;
export const MAX_CATEGORY_NAME_CHARS = 60;
export const MAX_DESCRIPTION_CHARS = 250;
export const MAX_ITEM_PRICE = 99999;

export const CATEGORY_PLACEHOLDER_MAP = {
    beverages: '/images/menu-placeholders/beverages.svg',
    burgers: '/images/menu-placeholders/burgers.svg',
    pizza: '/images/menu-placeholders/pizza.svg',
    desserts: '/images/menu-placeholders/desserts.svg',
    default: '/images/menu-placeholders/default.svg',
};

export function sanitizeMenuText(raw, maxLen) {
    if (typeof raw !== 'string') return '';
    return raw
        .replace(/<[^>]*>/g, '')
        .replace(/[<>]/g, '')
        .replace(/[\u0000-\u001F\u007F]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

export function roundMenuPrice(raw) {
    const num = Number(raw);
    if (!Number.isFinite(num) || num < 0) return null;
    const rounded = Math.round(num * 100) / 100;
    if (rounded > MAX_ITEM_PRICE) return MAX_ITEM_PRICE;
    return rounded;
}

export function getCategoryPlaceholderUrl(categoryName) {
    const cat = String(categoryName || '').toLowerCase();
    if (/(drink|beverage|tea|chai|coffee|shake|juice|mocktail|latte|soda|cooler)/.test(cat)) {
        return CATEGORY_PLACEHOLDER_MAP.beverages;
    }
    if (/(burger|sandwich|wrap|roll|sub|hotdog|slider)/.test(cat)) {
        return CATEGORY_PLACEHOLDER_MAP.burgers;
    }
    if (/(pizza|pasta|italian|garlic bread)/.test(cat)) {
        return CATEGORY_PLACEHOLDER_MAP.pizza;
    }
    if (/(dessert|cake|sweet|pastry|brownie|waffle|ice\s*cream|bakery|cookie)/.test(cat)) {
        return CATEGORY_PLACEHOLDER_MAP.desserts;
    }
    return CATEGORY_PLACEHOLDER_MAP.default;
}

export function isAllowedImportImageUrl(url) {
    if (!url) return true;
    if (typeof url !== 'string' || url.length > 1024) return false;
    const trimmed = url.trim();
    if (!trimmed) return true;
    if (trimmed.startsWith('/images/menu-placeholders/')) return !trimmed.includes('..');
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

export function detectMagicMimeType(buffer) {
    if (!buffer || buffer.length < 4) return null;
    // JPEG: FF D8 FF
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        return 'image/jpeg';
    }
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        buffer.length >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
    ) {
        return 'image/png';
    }
    // WEBP: RIFF....WEBP
    if (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
        return 'image/webp';
    }
    // PDF: %PDF-
    if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
        return 'application/pdf';
    }
    return null;
}

export async function validateUploadedMenuFiles(files) {
    if (!Array.isArray(files) || files.length === 0) {
        return { error: 'Please upload at least 1 menu image or 1 PDF file.' };
    }
    if (files.length > MAX_AI_IMAGES) {
        return { error: `You can upload at most ${MAX_AI_IMAGES} images at once.` };
    }

    const parts = [];
    let pdfCount = 0;
    let imageCount = 0;

    for (const file of files) {
        if (!file || typeof file.arrayBuffer !== 'function') {
            return { error: 'Invalid uploaded file entry.' };
        }
        const arrayBuf = await file.arrayBuffer();
        const buffer = Buffer.from(arrayBuf);
        if (buffer.length === 0) {
            return { error: 'One of the uploaded files is empty.' };
        }

        const magicMime = detectMagicMimeType(buffer);
        if (!magicMime) {
            return { error: 'Unsupported file content. Only JPEG, PNG, WEBP images or PDF files are allowed.' };
        }

        if (magicMime === 'application/pdf') {
            pdfCount += 1;
            if (pdfCount > MAX_AI_PDFS || imageCount > 0 || files.length > 1) {
                return { error: 'Upload either 1 PDF file or up to 5 menu images (cannot mix PDF with other files).' };
            }
            if (buffer.length > MAX_AI_PDF_BYTES) {
                return { error: 'PDF menu exceeds the 10MB file size limit.' };
            }
            let pageCount = 0;
            try {
                const pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: false });
                pageCount = pdfDoc.getPageCount();
            } catch {
                return { error: 'Could not read PDF (file may be encrypted or corrupted).' };
            }
            if (pageCount < 1 || pageCount > MAX_AI_PDF_PAGES) {
                return { error: `PDF menu must have between 1 and ${MAX_AI_PDF_PAGES} pages (found ${pageCount}).` };
            }
            parts.push({ mimeType: 'application/pdf', buffer });
        } else {
            imageCount += 1;
            if (pdfCount > 0 || imageCount > MAX_AI_IMAGES) {
                return { error: `Upload either 1 PDF file or up to ${MAX_AI_IMAGES} menu images.` };
            }
            if (buffer.length > MAX_AI_IMAGE_BYTES) {
                return { error: 'Each menu image must be 4MB or smaller.' };
            }
            parts.push({ mimeType: magicMime, buffer });
        }
    }

    return { parts };
}

export const AiExtractedItemSchema = z.object({
    category: z
        .string()
        .transform((v) => sanitizeMenuText(v, MAX_CATEGORY_NAME_CHARS) || 'Specials'),
    name: z
        .string()
        .transform((v) => sanitizeMenuText(v, MAX_ITEM_NAME_CHARS))
        .refine((v) => v.length >= 1, 'Item name required'),
    price: z
        .union([z.number(), z.string()])
        .transform((v) => roundMenuPrice(v))
        .refine((v) => v !== null && v >= 0 && v <= MAX_ITEM_PRICE, 'Invalid price'),
    is_veg: z.boolean().default(true),
    description: z
        .string()
        .optional()
        .default('')
        .transform((v) => sanitizeMenuText(v, MAX_DESCRIPTION_CHARS)),
});

export const AiExtractionResponseSchema = z.object({
    categories: z
        .array(z.string())
        .max(100)
        .optional()
        .default([])
        .transform((arr) =>
            arr.map((v) => sanitizeMenuText(v, MAX_CATEGORY_NAME_CHARS)).filter((v) => v.length > 0)
        ),
    items: z
        .array(AiExtractedItemSchema)
        .min(1, 'No valid menu items could be extracted from the uploaded menu')
        .max(MAX_AI_BATCH_ITEMS, `Import is capped at ${MAX_AI_BATCH_ITEMS} items per batch`),
});

export const BulkImportItemSchema = z.object({
    category: z
        .string()
        .transform((v) => sanitizeMenuText(v, MAX_CATEGORY_NAME_CHARS))
        .refine((v) => v.length >= 1 && v.length <= MAX_CATEGORY_NAME_CHARS, 'Category name must be 1-60 chars'),
    name: z
        .string()
        .transform((v) => sanitizeMenuText(v, MAX_ITEM_NAME_CHARS))
        .refine((v) => v.length >= 1 && v.length <= MAX_ITEM_NAME_CHARS, 'Item name must be 1-100 chars'),
    price: z
        .number()
        .finite()
        .min(0)
        .max(MAX_ITEM_PRICE)
        .transform((v) => Math.round(v * 100) / 100),
    isVeg: z.boolean(),
    description: z
        .string()
        .optional()
        .default('')
        .transform((v) => sanitizeMenuText(v, MAX_DESCRIPTION_CHARS)),
    imageUrl: z
        .string()
        .optional()
        .default('')
        .transform((v) => v.trim())
        .refine((v) => isAllowedImportImageUrl(v), 'Invalid placeholder or HTTPS image URL'),
});

export const BulkImportRequestSchema = z.object({
    items: z
        .array(BulkImportItemSchema)
        .min(1, 'Select at least 1 item to import')
        .max(MAX_AI_BATCH_ITEMS, `Cannot import more than ${MAX_AI_BATCH_ITEMS} items per batch`),
});

export function verifyRouteOwnershipFromReferer(request, sessionCafeSlug) {
    const referer = request.headers.get('referer');
    if (!referer) return null;
    try {
        const parsed = new URL(referer);
        const segments = parsed.pathname.split('/').filter(Boolean);
        // Routes under /:cafe_slug/menu-management
        if (segments.length >= 2 && segments[1] === 'menu-management') {
            const routeCafe = decodeURIComponent(segments[0]);
            if (routeCafe !== sessionCafeSlug) {
                return NextResponse.json(
                    { message: 'Forbidden: route cafe does not match authenticated session' },
                    { status: 403 }
                );
            }
        }
    } catch {
        return NextResponse.json({ message: 'Forbidden: invalid Referer header' }, { status: 403 });
    }
    return null;
}

export function rejectClientTenantFields(request, body) {
    const { searchParams } = new URL(request.url);
    if (
        searchParams.has('cafe_id') ||
        searchParams.has('cafeId') ||
        searchParams.has('cafe_name') ||
        searchParams.has('cafeName')
    ) {
        return NextResponse.json(
            { message: 'Forbidden: tenant identifiers cannot be supplied in query parameters' },
            { status: 403 }
        );
    }
    if (
        body &&
        typeof body === 'object' &&
        ('cafe_id' in body || 'cafeId' in body || 'cafe_name' in body || 'cafeName' in body)
    ) {
        return NextResponse.json(
            { message: 'Forbidden: tenant identifiers cannot be supplied in request body' },
            { status: 403 }
        );
    }
    return null;
}
