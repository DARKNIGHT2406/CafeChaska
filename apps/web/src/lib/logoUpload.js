'use client';

import { upload } from '@vercel/blob/client';
import { API_URL } from '@/config';
import { getAuthHeaders } from '@/lib/cafeAuth';
import {
    ALLOWED_LOGO_MIME_TYPES,
    MAX_LOGO_DATA_URL_LENGTH,
    MAX_LOGO_FILE_BYTES,
} from '@/lib/cafeValidation';

const MAX_LOGO_DIMENSION = 256;
const MAX_COMPRESSED_BYTES = 200 * 1024;
const ALLOWED_EXT_REGEX = /\.(png|jpe?g|webp)$/i;

function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read selected image file'));
        reader.readAsDataURL(file);
    });
}

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Could not decode image file. Please try another PNG, JPG, or WEBP.'));
        img.src = src;
    });
}

function canvasToBlob(canvas, mimeType, quality) {
    return new Promise((resolve) => {
        canvas.toBlob((blob) => resolve(blob || null), mimeType, quality);
    });
}

function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to encode compressed logo'));
        reader.readAsDataURL(blob);
    });
}

function sanitizeBaseName(name) {
    return String(name || 'cafe-logo')
        .replace(/\.[^.]+$/, '')
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .slice(0, 48) || 'cafe-logo';
}

export async function prepareCompressedLogo(file) {
    if (!file) {
        throw new Error('No file selected');
    }

    const mime = String(file.type || '').toLowerCase();
    const validMime = ALLOWED_LOGO_MIME_TYPES.includes(mime);
    const validExt = ALLOWED_EXT_REGEX.test(String(file.name || ''));
    if (!validMime && !validExt) {
        throw new Error('Unsupported file format. Please upload a PNG, JPG, JPEG, or WEBP image.');
    }

    if (file.size <= 0) {
        throw new Error('Selected file is empty.');
    }
    if (file.size > MAX_LOGO_FILE_BYTES) {
        throw new Error('Logo file exceeds the 2MB limit.');
    }

    const sourceDataUrl = await readFileAsDataUrl(file);
    const img = await loadImage(sourceDataUrl);

    const srcWidth = img.naturalWidth || img.width || MAX_LOGO_DIMENSION;
    const srcHeight = img.naturalHeight || img.height || MAX_LOGO_DIMENSION;
    const scale = Math.min(1, MAX_LOGO_DIMENSION / Math.max(srcWidth, srcHeight));
    const width = Math.max(1, Math.round(srcWidth * scale));
    const height = Math.max(1, Math.round(srcHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        throw new Error('Browser canvas is unavailable for image processing');
    }
    ctx.drawImage(img, 0, 0, width, height);

    const candidates = [
        ['image/webp', 0.86, '.webp'],
        ['image/webp', 0.72, '.webp'],
        ['image/webp', 0.56, '.webp'],
        ['image/jpeg', 0.82, '.jpg'],
        ['image/jpeg', 0.64, '.jpg'],
        ['image/png', undefined, '.png'],
    ];

    for (const [targetMime, quality, ext] of candidates) {
        const blob = await canvasToBlob(canvas, targetMime, quality);
        if (!blob || blob.size === 0 || blob.size > MAX_COMPRESSED_BYTES) continue;

        const dataUrl = await blobToDataUrl(blob);
        if (
            dataUrl.length <= MAX_LOGO_DATA_URL_LENGTH &&
            /^data:image\/(png|jpeg|webp);base64,/.test(dataUrl)
        ) {
            return {
                blob,
                dataUrl,
                mimeType: blob.type || targetMime,
                filename: `${sanitizeBaseName(file.name)}${ext}`,
            };
        }
    }

    throw new Error('Could not compress logo under 200KB. Please choose a simpler PNG, JPG, or WEBP.');
}

export async function uploadLogoAsset({ cafeSlug, compressed }) {
    if (!compressed?.blob || !compressed?.dataUrl) {
        throw new Error('Invalid compressed logo payload');
    }

    if (cafeSlug) {
        try {
            const pathname = `logos/${cafeSlug}/${compressed.filename}`;
            const result = await upload(pathname, compressed.blob, {
                access: 'public',
                handleUploadUrl: `${API_URL}/api/upload`,
                headers: getAuthHeaders(),
                clientPayload: JSON.stringify({ kind: 'logo' }),
            });
            if (result?.url) {
                return result.url;
            }
        } catch (err) {
            const msg = String(err?.message || '').toLowerCase();
            if (msg.includes('authentication') || msg.includes('forbidden') || msg.includes('unauthorized')) {
                throw err;
            }
            // Fall back cleanly to compressed base64 data URL when Blob storage is unavailable or unconfigured
        }
    }

    return compressed.dataUrl;
}
