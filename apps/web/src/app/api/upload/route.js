import { NextResponse } from 'next/server';
import { requireCafeAdmin } from '@/lib/serverAuth';

export const runtime = 'nodejs';

const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const ALLOWED_VIDEO_TYPES = new Set(['video/mp4', 'video/webm']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;   // 5 MB
const MAX_VIDEO_BYTES = 15 * 1024 * 1024;  // 15 MB

export async function POST(request) {
    try {
        const auth = requireCafeAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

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

        const dataUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;
        return NextResponse.json({ url: dataUrl });
    } catch (err) {
        console.error('Upload failed:', err);
        return NextResponse.json({ message: 'Upload failed' }, { status: 500 });
    }
}
