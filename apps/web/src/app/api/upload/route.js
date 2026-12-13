import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { put } from '@vercel/blob';
import { enforceRateLimit } from '@/lib/rateLimit';
import { requireCafeAdmin } from '@/lib/serverAuth';

export const runtime = 'nodejs';

const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const ALLOWED_VIDEO_TYPES = new Set(['video/mp4', 'video/webm']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;   // 5 MB
const MAX_VIDEO_BYTES = 15 * 1024 * 1024;  // 15 MB

function sanitizeFilename(name) {
    const base = String(name || 'upload')
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .slice(0, 64);
    return base || 'upload';
}

export async function POST(request) {
    try {
        const auth = requireCafeAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const limited = enforceRateLimit(request, {
            keyPrefix: 'upload',
            identifier: auth.cafe.slug,
            maxRequests: 30,
            windowMs: 10 * 60_000,
        });
        if (limited) return limited;

        if (!process.env.BLOB_READ_WRITE_TOKEN) {
            console.error('CRITICAL: BLOB_READ_WRITE_TOKEN is not configured');
            return NextResponse.json({ message: 'Media upload storage is not configured' }, { status: 503 });
        }

        const formData = await request.formData();
        const file = formData.get('file');
        if (!file || typeof file.arrayBuffer !== 'function') {
            return NextResponse.json({ message: 'No file uploaded' }, { status: 400 });
        }

        const mimeType = String(file.type || '').toLowerCase();
        const isImage = ALLOWED_IMAGE_TYPES.has(mimeType);
        const isVideo = ALLOWED_VIDEO_TYPES.has(mimeType);

        if (!isImage && !isVideo) {
            return NextResponse.json(
                { message: 'Unsupported file type. Allowed: JPEG, PNG, WebP, GIF, MP4, WebM.' },
                { status: 400 }
            );
        }

        const maxSize = isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
        const buffer = Buffer.from(await file.arrayBuffer());
        if (buffer.length === 0) {
            return NextResponse.json({ message: 'Uploaded file is empty' }, { status: 400 });
        }
        if (buffer.length > maxSize) {
            const maxMb = Math.round(maxSize / (1024 * 1024));
            return NextResponse.json({ message: `File exceeds ${maxMb} MB limit` }, { status: 400 });
        }

        const filename = sanitizeFilename(file.name);
        const pathname = `menu/${auth.cafe.slug}/${crypto.randomUUID()}-${filename}`;
        const blob = await put(pathname, buffer, {
            access: 'public',
            contentType: mimeType,
        });

        return NextResponse.json({ url: blob.url });
    } catch (err) {
        console.error('Upload failed:', err);
        return NextResponse.json({ message: 'Upload failed' }, { status: 500 });
    }
}
