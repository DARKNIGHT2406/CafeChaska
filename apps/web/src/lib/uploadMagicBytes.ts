import { del } from '@vercel/blob';

export interface BlobPayload {
    url: string;
    contentType?: string;
}

export const MAGIC_SCAN_BYTES = 4096;

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const MIME_TO_EXTENSIONS: Record<string, readonly string[]> = {
    'image/png': ['.png'],
    'image/jpeg': ['.jpg', '.jpeg'],
    'image/webp': ['.webp'],
    'image/gif': ['.gif'],
    'video/mp4': ['.mp4'],
    'video/webm': ['.webm'],
};

const ACTIVE_CONTENT_PATTERN =
    /<\s*(?:script|svg|html|iframe|object|embed)\b|<!doctype\s+html|javascript\s*:/i;

function startsWithBytes(bytes: Uint8Array, prefix: number[], offset = 0): boolean {
    if (bytes.length < offset + prefix.length) return false;
    for (let i = 0; i < prefix.length; i++) {
        if (bytes[offset + i] !== prefix[i]) return false;
    }
    return true;
}

function extractLowerPathname(urlOrPath: string): string {
    const raw = String(urlOrPath || '').trim();
    if (!raw) return '';
    try {
        if (/^https?:\/\//i.test(raw)) {
            return new URL(raw).pathname.toLowerCase();
        }
    } catch {
        // Fall through to raw path extraction
    }
    return raw.split('?')[0].split('#')[0].toLowerCase();
}

export function doesExtensionMatchMime(urlOrPath: string, contentType: string): boolean {
    const type = String(contentType || '').split(';')[0].trim().toLowerCase();
    const allowedExts = MIME_TO_EXTENSIONS[type];
    if (!allowedExts) return false;

    const pathname = extractLowerPathname(urlOrPath);
    const match = pathname.match(/(\.[a-z0-9]+)$/);
    if (!match) return false;
    return allowedExts.includes(match[1]);
}

export function containsActiveContentSignature(bytes: Uint8Array): boolean {
    if (!bytes || bytes.length === 0) return false;
    const prefix = bytes.subarray(0, MAGIC_SCAN_BYTES);
    const asciiPrefix = Buffer.from(prefix).toString('latin1');
    return ACTIVE_CONTENT_PATTERN.test(asciiPrefix);
}

export function hasValidMediaMagicBytes(bytes: Uint8Array, contentType: string): boolean {
    if (!bytes || bytes.length < 4) return false;
    const type = String(contentType || '').split(';')[0].trim().toLowerCase();

    let headerValid = false;
    if (type === 'image/png') {
        headerValid = startsWithBytes(bytes, PNG_MAGIC);
    } else if (type === 'image/jpeg') {
        headerValid = startsWithBytes(bytes, [0xff, 0xd8, 0xff]);
    } else if (type === 'image/gif') {
        // "GIF8"
        headerValid = startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38]);
    } else if (type === 'image/webp') {
        // "RIFF....WEBP"
        headerValid =
            bytes.length >= 12 &&
            startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46], 0) &&
            startsWithBytes(bytes, [0x57, 0x45, 0x42, 0x50], 8);
    } else if (type === 'video/mp4') {
        // ISO BMFF box header: offset 4 == "ftyp"
        headerValid = bytes.length >= 8 && startsWithBytes(bytes, [0x66, 0x74, 0x79, 0x70], 4);
    } else if (type === 'video/webm') {
        // EBML header
        headerValid = startsWithBytes(bytes, [0x1a, 0x45, 0xdf, 0xa3]);
    }

    if (!headerValid) return false;
    if (containsActiveContentSignature(bytes)) return false;
    return true;
}

export function isOwnedCafeBlobUrl(url: unknown, cafeSlug: string): boolean {
    if (typeof url !== 'string' || !cafeSlug) return false;
    const trimmed = url.trim();
    if (!trimmed.startsWith('https://')) return false;
    try {
        const parsed = new URL(trimmed);
        const host = parsed.hostname.toLowerCase();
        if (host !== 'public.blob.vercel-storage.com' && !host.endsWith('.public.blob.vercel-storage.com')) {
            return false;
        }
        const pathname = parsed.pathname;
        return pathname.startsWith(`/menu/${cafeSlug}/`) || pathname.startsWith(`/logos/${cafeSlug}/`);
    } catch {
        return false;
    }
}

export async function deleteOwnedCafeBlobsBestEffort({
    urls,
    cafeSlug,
    excludeUrls = [],
    deleteBlobFn = del,
    hasToken = Boolean(process.env.BLOB_READ_WRITE_TOKEN),
}: {
    urls: unknown[];
    cafeSlug: string;
    excludeUrls?: unknown[];
    deleteBlobFn?: (url: string) => Promise<unknown>;
    hasToken?: boolean;
}): Promise<string[]> {
    if (!hasToken && deleteBlobFn === del) {
        return [];
    }
    const excludeSet = new Set(
        (Array.isArray(excludeUrls) ? excludeUrls : [])
            .map((u) => String(u || '').trim())
            .filter(Boolean)
    );
    const targets = Array.from(
        new Set(
            (Array.isArray(urls) ? urls : [])
                .map((u) => String(u || '').trim())
                .filter((u) => u && !excludeSet.has(u) && isOwnedCafeBlobUrl(u, cafeSlug))
        )
    );

    const deleted: string[] = [];
    for (const target of targets) {
        try {
            await deleteBlobFn(target);
            deleted.push(target);
        } catch {
            // Best-effort cleanup: DB mutations must never fail on external storage delete errors.
        }
    }
    return deleted;
}

export async function verifyUploadedBlobMagicBytes(
    blob: BlobPayload,
    deleteBlobFn: (url: string) => Promise<unknown>,
    fetchFn: typeof fetch = fetch,
    options: { expectedCafeSlug?: string; expectedKind?: 'image' | 'logo' | 'video' | '' } = {}
): Promise<void> {
    if (!blob?.url) {
        throw new Error('Missing uploaded blob URL');
    }

    const contentType = String(blob.contentType || '').split(';')[0].trim().toLowerCase();

    if (options.expectedCafeSlug) {
        const expectedPrefix =
            options.expectedKind === 'logo'
                ? `/logos/${options.expectedCafeSlug}/`
                : `/menu/${options.expectedCafeSlug}/`;
        const pathname = extractLowerPathname(blob.url);
        if (!pathname.startsWith(expectedPrefix.toLowerCase())) {
            await deleteBlobFn(blob.url).catch(() => {});
            throw new Error('Uploaded blob path does not match cafe scope');
        }
    }

    if (!doesExtensionMatchMime(blob.url, contentType)) {
        await deleteBlobFn(blob.url).catch(() => {});
        throw new Error('Uploaded file extension does not match declared media type');
    }

    const res = await fetchFn(blob.url, {
        headers: { Range: `bytes=0-${MAGIC_SCAN_BYTES - 1}` },
    });
    if (!res.ok) {
        await deleteBlobFn(blob.url).catch(() => {});
        throw new Error(`Unable to inspect uploaded blob (HTTP ${res.status})`);
    }

    const buffer = await res.arrayBuffer();
    const bytes = new Uint8Array(buffer).slice(0, MAGIC_SCAN_BYTES);
    if (!hasValidMediaMagicBytes(bytes, contentType)) {
        await deleteBlobFn(blob.url).catch(() => {});
        throw new Error('Uploaded file signature or prefix content failed security validation');
    }
}
