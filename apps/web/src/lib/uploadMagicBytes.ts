export interface BlobPayload {
    url: string;
    contentType?: string;
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function startsWithBytes(bytes: Uint8Array, prefix: number[], offset = 0): boolean {
    if (bytes.length < offset + prefix.length) return false;
    for (let i = 0; i < prefix.length; i++) {
        if (bytes[offset + i] !== prefix[i]) return false;
    }
    return true;
}

export function hasValidMediaMagicBytes(bytes: Uint8Array, contentType: string): boolean {
    if (!bytes || bytes.length < 4) return false;
    const type = String(contentType || '').split(';')[0].trim().toLowerCase();

    if (type === 'image/png') {
        return startsWithBytes(bytes, PNG_MAGIC);
    }
    if (type === 'image/jpeg') {
        return startsWithBytes(bytes, [0xff, 0xd8, 0xff]);
    }
    if (type === 'image/gif') {
        // "GIF8"
        return startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38]);
    }
    if (type === 'image/webp') {
        // "RIFF....WEBP"
        return (
            bytes.length >= 12 &&
            startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46], 0) &&
            startsWithBytes(bytes, [0x57, 0x45, 0x42, 0x50], 8)
        );
    }
    if (type === 'video/mp4') {
        // ISO BMFF box header: offset 4 == "ftyp"
        return bytes.length >= 8 && startsWithBytes(bytes, [0x66, 0x74, 0x79, 0x70], 4);
    }
    if (type === 'video/webm') {
        // EBML header
        return startsWithBytes(bytes, [0x1a, 0x45, 0xdf, 0xa3]);
    }

    return false;
}

export async function verifyUploadedBlobMagicBytes(
    blob: BlobPayload,
    deleteBlobFn: (url: string) => Promise<unknown>,
    fetchFn: typeof fetch = fetch
): Promise<void> {
    if (!blob?.url) {
        throw new Error('Missing uploaded blob URL');
    }

    const res = await fetchFn(blob.url, {
        headers: { Range: 'bytes=0-15' },
    });
    if (!res.ok) {
        await deleteBlobFn(blob.url).catch(() => {});
        throw new Error(`Unable to inspect uploaded blob (HTTP ${res.status})`);
    }

    const buffer = await res.arrayBuffer();
    const bytes = new Uint8Array(buffer).slice(0, 16);
    if (!hasValidMediaMagicBytes(bytes, blob.contentType || '')) {
        await deleteBlobFn(blob.url).catch(() => {});
        throw new Error('Uploaded file signature does not match declared media type');
    }
}
