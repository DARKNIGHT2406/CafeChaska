import { NextResponse } from 'next/server';
import { del } from '@vercel/blob';
import { handleUpload } from '@vercel/blob/client';
import { ensureSchema, getSql } from '@/lib/db';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import { enforcePersistentRateLimit } from '@/lib/rateLimit';
import { PERMISSIONS } from '@/lib/permissions';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { verifyUploadedBlobMagicBytes } from '@/lib/uploadMagicBytes';
import { captureServerError, logError } from '@/lib/logger';

export const runtime = 'nodejs';
export const maxDuration = 30;

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const ALLOWED_LOGO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const ALLOWED_VIDEO_TYPES = ['video/mp4', 'video/webm'];
const ALLOWED_IMAGE_EXTS = /\.(jpe?g|png|webp|gif)$/i;
const ALLOWED_LOGO_EXTS = /\.(jpe?g|png|webp)$/i;
const ALLOWED_VIDEO_EXTS = /\.(mp4|webm)$/i;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;   // 5 MB
const MAX_LOGO_BYTES = 2 * 1024 * 1024;    // 2 MB
const MAX_VIDEO_BYTES = 15 * 1024 * 1024;  // 15 MB

class UploadValidationError extends Error {
    constructor(message) {
        super(message);
        this.name = 'UploadValidationError';
    }
}

export async function POST(request) {
    let adminAuth = null;

    try {
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object' || typeof body.type !== 'string') {
            const auth = await requireAuth(request, { permission: PERMISSIONS.UPLOAD_MEDIA });
            if (auth.errorResponse) return auth.errorResponse;
            return NextResponse.json({ message: 'Invalid upload request payload' }, { status: 400 });
        }

        if (body.type !== 'blob.upload-completed') {
            const originErr = verifySameOrigin(request);
            if (originErr) return originErr;

            const auth = await requireAuth(request, { permission: PERMISSIONS.UPLOAD_MEDIA });
            if (auth.errorResponse) return auth.errorResponse;
            adminAuth = auth;

            await ensureSchema();
            const sql = getSql();
            const billingErr = await requireActiveSubscriptionWrite(sql, auth.cafe.slug);
            if (billingErr) return billingErr;
            const limited =
                (await enforcePersistentRateLimit(sql, request, {
                    keyPrefix: 'upload-user',
                    identifier: `${auth.cafe.slug}:${auth.user.id}`,
                    includeIp: false,
                    maxRequests: 40,
                    windowMs: 10 * 60_000,
                })) ||
                (await enforcePersistentRateLimit(sql, request, {
                    keyPrefix: 'upload-ip',
                    identifier: '',
                    includeIp: true,
                    maxRequests: 200,
                    windowMs: 10 * 60_000,
                }));
            if (limited) return limited;
        }

        if (!process.env.BLOB_READ_WRITE_TOKEN) {
            logError({ route: '/api/upload', code: 'BLOB_KEY_MISSING', message: 'BLOB_READ_WRITE_TOKEN is not configured' });
            return NextResponse.json({ message: 'Media upload storage is not configured' }, { status: 503 });
        }

        const jsonResponse = await handleUpload({
            body,
            request,
            onBeforeGenerateToken: async (pathname, clientPayload) => {
                if (!adminAuth?.cafe?.slug) {
                    throw new UploadValidationError('Authentication required');
                }

                let parsedPayload = {};
                if (typeof clientPayload === 'string' && clientPayload.trim()) {
                    try {
                        parsedPayload = JSON.parse(clientPayload);
                    } catch {
                        throw new UploadValidationError('Invalid upload metadata');
                    }
                }

                const kind = parsedPayload?.kind === 'video'
                    ? 'video'
                    : parsedPayload?.kind === 'logo'
                        ? 'logo'
                        : 'image';

                const expectedPrefix = kind === 'logo'
                    ? `logos/${adminAuth.cafe.slug}/`
                    : `menu/${adminAuth.cafe.slug}/`;
                if (typeof pathname !== 'string' || pathname.includes('..') || !pathname.startsWith(expectedPrefix)) {
                    throw new UploadValidationError('Invalid upload destination for this cafe');
                }

                const extPattern = kind === 'video'
                    ? ALLOWED_VIDEO_EXTS
                    : kind === 'logo'
                        ? ALLOWED_LOGO_EXTS
                        : ALLOWED_IMAGE_EXTS;
                if (!extPattern.test(pathname)) {
                    throw new UploadValidationError(
                        kind === 'video'
                            ? 'Unsupported video extension. Allowed: MP4, WebM.'
                            : kind === 'logo'
                                ? 'Unsupported logo extension. Allowed: PNG, JPG, JPEG, WEBP.'
                                : 'Unsupported image extension. Allowed: JPEG, PNG, WebP, GIF.'
                    );
                }

                return {
                    allowedContentTypes: kind === 'video'
                        ? ALLOWED_VIDEO_TYPES
                        : kind === 'logo'
                            ? ALLOWED_LOGO_TYPES
                            : ALLOWED_IMAGE_TYPES,
                    maximumSizeInBytes: kind === 'video'
                        ? MAX_VIDEO_BYTES
                        : kind === 'logo'
                            ? MAX_LOGO_BYTES
                            : MAX_IMAGE_BYTES,
                    addRandomSuffix: true,
                    tokenPayload: JSON.stringify({
                        cafeSlug: adminAuth.cafe.slug,
                        kind,
                    }),
                };
            },
            onUploadCompleted: async ({ blob, tokenPayload }) => {
                let parsedToken = null;
                try {
                    parsedToken = tokenPayload ? JSON.parse(tokenPayload) : null;
                } catch {
                    parsedToken = null;
                }
                try {
                    await verifyUploadedBlobMagicBytes(blob, del, fetch, {
                        expectedCafeSlug: parsedToken?.cafeSlug || '',
                        expectedKind: parsedToken?.kind || '',
                    });
                } catch (validationErr) {
                    if (blob?.url) {
                        await del(blob.url).catch(() => {});
                    }
                    throw new UploadValidationError(validationErr?.message || 'Uploaded file validation failed');
                }
            },
        });

        return NextResponse.json(jsonResponse);
    } catch (err) {
        if (err instanceof UploadValidationError) {
            return NextResponse.json({ message: err.message }, { status: 400 });
        }
        captureServerError({ err, route: '/api/upload', statusCode: 400, message: 'Client upload error' });
        return NextResponse.json({ message: 'Upload failed' }, { status: 400 });
    }
}
