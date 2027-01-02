import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { createInMemoryPostgres } from './helpers/pgliteAdapter.js';
import { splitSqlStatements } from '../scripts/migrate.mjs';

let activeSql;
const deletedBlobUrls = [];
let shouldDelThrow = false;
let lastHandleUploadArgs = null;

vi.mock('@/lib/db', async () => {
    const actual = await vi.importActual('@/lib/db');
    return {
        ...actual,
        getSql: () => activeSql,
        ensureSchema: async () => undefined,
    };
});

vi.mock('@vercel/blob', () => ({
    del: async (url) => {
        if (shouldDelThrow) {
            throw new Error('simulated blob delete error');
        }
        deletedBlobUrls.push(url);
    },
}));

vi.mock('@vercel/blob/client', () => ({
    handleUpload: async ({ body, onBeforeGenerateToken, onUploadCompleted }) => {
        lastHandleUploadArgs = { body };
        if (body.type === 'blob.generate-client-token') {
            const tokenOpts = await onBeforeGenerateToken(
                body.payload?.pathname,
                body.payload?.clientPayload ?? null
            );
            return { type: 'blob.generate-client-token', clientToken: 'mock-client-token', tokenOpts };
        }
        if (body.type === 'blob.upload-completed') {
            await onUploadCompleted({
                blob: body.payload?.blob,
                tokenPayload: body.payload?.tokenPayload ?? null,
            });
            return { type: 'blob.upload-completed', response: 'ok' };
        }
        throw new Error(`Unsupported mock handleUpload type: ${body.type}`);
    },
}));

const {
    doesExtensionMatchMime,
    containsActiveContentSignature,
    hasValidMediaMagicBytes,
    isOwnedCafeBlobUrl,
    deleteOwnedCafeBlobsBestEffort,
    verifyUploadedBlobMagicBytes,
} = await import('@/lib/uploadMagicBytes');
const { POST: loginRoute } = await import('@/app/api/auth/login/route.js');
const { POST: uploadRoute } = await import('@/app/api/upload/route.js');
const { PATCH: patchCafeSettingsRoute } = await import('@/app/api/cafe/settings/route.js');
const { PUT: updateMenuItemRoute, DELETE: deleteMenuItemRoute } = await import('@/app/api/menu-items/[id]/route.js');

function extractCookieToken(res) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/token=([^;]+)/);
    return match ? match[1] : '';
}

function makeReq(url, { method = 'POST', token, body, origin = 'http://localhost:3000', ip = '203.0.113.70' } = {}) {
    const headers = new Headers({ 'x-forwarded-for': ip });
    if (origin) headers.set('origin', origin);
    if (token) headers.set('cookie', `token=${token}`);
    if (body !== undefined) headers.set('content-type', 'application/json');
    return new Request(url, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
}

const VALID_PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

describe('P1-13: Upload security, polyglot filtering, rate limits & Blob cleanup', () => {
    let pg;
    let ownerToken;
    let owner2Token;
    let staffToken;
    let categoryId;
    const prevBlobToken = process.env.BLOB_READ_WRITE_TOKEN;

    beforeAll(async () => {
        process.env.BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_test_dummy_token';
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        const migrationsDir = path.resolve(process.cwd(), 'migrations');
        const files = fs
            .readdirSync(migrationsDir)
            .filter((f) => f.endsWith('.sql') && !f.includes('foreign_keys'))
            .sort();
        for (const f of files) {
            for (const stmt of splitSqlStatements(fs.readFileSync(path.join(migrationsDir, f), 'utf8'))) {
                await activeSql.query(stmt);
            }
        }

        const hash = bcrypt.hashSync('OwnerPass#1234', 4);
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, token_version)
            VALUES ('c-up1', 'CAFE001', 'Upload Test Cafe', ${hash}, 1)
        `;
        await activeSql`
            INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, is_active, token_version)
            VALUES
                ('u-up-own1', 'CAFE001', 'Owner One', 'owner', ${hash}, 'owner', true, 1),
                ('u-up-own2', 'CAFE001', 'Owner Two', 'manager1', ${hash}, 'manager', true, 1),
                ('u-up-staff', 'CAFE001', 'Staff One', 'staff1', ${hash}, 'staff', true, 1)
        `;
        await activeSql`
            INSERT INTO categories (id, name, cafe_id)
            VALUES ('cat-up1', 'Coffee', 'CAFE001')
        `;
        categoryId = 'cat-up1';

        const login1 = await loginRoute(
            makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'CAFE001', username: 'owner', password: 'OwnerPass#1234' },
            })
        );
        expect(login1.status).toBe(200);
        ownerToken = extractCookieToken(login1);

        const login2 = await loginRoute(
            makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'CAFE001', username: 'manager1', password: 'OwnerPass#1234' },
            })
        );
        expect(login2.status).toBe(200);
        owner2Token = extractCookieToken(login2);

        const loginStaff = await loginRoute(
            makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'CAFE001', username: 'staff1', password: 'OwnerPass#1234' },
            })
        );
        expect(loginStaff.status).toBe(200);
        staffToken = extractCookieToken(loginStaff);
    });

    beforeEach(() => {
        deletedBlobUrls.length = 0;
        shouldDelThrow = false;
        lastHandleUploadArgs = null;
    });

    afterAll(async () => {
        if (prevBlobToken === undefined) {
            delete process.env.BLOB_READ_WRITE_TOKEN;
        } else {
            process.env.BLOB_READ_WRITE_TOKEN = prevBlobToken;
        }
        await pg?.close();
    });

    it('rejects GIF89a/PNG polyglot active HTML/script/SVG payloads and deletes uploaded blob', async () => {
        const gifPolyglot = new TextEncoder().encode('GIF89a<script>alert(1)</script>');
        expect(containsActiveContentSignature(gifPolyglot)).toBe(true);
        expect(hasValidMediaMagicBytes(gifPolyglot, 'image/gif')).toBe(false);

        const pngWithEmbeddedSvg = new Uint8Array(64);
        pngWithEmbeddedSvg.set(VALID_PNG_BYTES, 0);
        pngWithEmbeddedSvg.set(new TextEncoder().encode('<svg onload=alert(1)>'), 24);
        expect(hasValidMediaMagicBytes(pngWithEmbeddedSvg, 'image/png')).toBe(false);

        const blobUrl = 'https://store.public.blob.vercel-storage.com/menu/CAFE001/polyglot.gif';
        await expect(
            verifyUploadedBlobMagicBytes(
                { url: blobUrl, contentType: 'image/gif' },
                async (url) => { deletedBlobUrls.push(url); },
                async () => new Response(gifPolyglot, { status: 200 }),
                { expectedCafeSlug: 'CAFE001', expectedKind: 'image' }
            )
        ).rejects.toThrow(/security validation/i);
        expect(deletedBlobUrls).toEqual([blobUrl]);
    });

    it('rejects extension vs MIME mismatches and cross-cafe blob paths', async () => {
        expect(doesExtensionMatchMime('https://store.public.blob.vercel-storage.com/menu/CAFE001/pic.jpg', 'image/png')).toBe(false);
        expect(doesExtensionMatchMime('https://store.public.blob.vercel-storage.com/menu/CAFE001/noext', 'image/png')).toBe(false);
        expect(doesExtensionMatchMime('https://store.public.blob.vercel-storage.com/menu/CAFE001/pic.webp?v=1', 'image/webp')).toBe(true);

        const wrongExtUrl = 'https://store.public.blob.vercel-storage.com/menu/CAFE001/pic.jpg';
        await expect(
            verifyUploadedBlobMagicBytes(
                { url: wrongExtUrl, contentType: 'image/png' },
                async (url) => { deletedBlobUrls.push(url); },
                async () => new Response(VALID_PNG_BYTES, { status: 200 }),
                { expectedCafeSlug: 'CAFE001', expectedKind: 'image' }
            )
        ).rejects.toThrow(/extension/i);
        expect(deletedBlobUrls).toEqual([wrongExtUrl]);

        deletedBlobUrls.length = 0;
        const crossTenantUrl = 'https://store.public.blob.vercel-storage.com/menu/OTHER_CAFE/pic.png';
        await expect(
            verifyUploadedBlobMagicBytes(
                { url: crossTenantUrl, contentType: 'image/png' },
                async (url) => { deletedBlobUrls.push(url); },
                async () => new Response(VALID_PNG_BYTES, { status: 200 }),
                { expectedCafeSlug: 'CAFE001', expectedKind: 'image' }
            )
        ).rejects.toThrow(/cafe scope/i);
        expect(deletedBlobUrls).toEqual([crossTenantUrl]);
    });

    it('enforces auth, RBAC, same-origin, pathname scoping, and kind allowlists on POST /api/upload', async () => {
        const unauthRes = await uploadRoute(
            makeReq('http://localhost:3000/api/upload', {
                body: { type: 'blob.generate-client-token', payload: { pathname: 'menu/CAFE001/a.png' } },
            })
        );
        expect(unauthRes.status).toBe(401);

        const staffRes = await uploadRoute(
            makeReq('http://localhost:3000/api/upload', {
                token: staffToken,
                body: { type: 'blob.generate-client-token', payload: { pathname: 'menu/CAFE001/a.png' } },
            })
        );
        expect(staffRes.status).toBe(403);

        const crossCafeRes = await uploadRoute(
            makeReq('http://localhost:3000/api/upload', {
                token: ownerToken,
                body: {
                    type: 'blob.generate-client-token',
                    payload: { pathname: 'menu/OTHER_CAFE/a.png', clientPayload: JSON.stringify({ kind: 'image' }) },
                },
            })
        );
        expect(crossCafeRes.status).toBe(400);

        const svgLogoRes = await uploadRoute(
            makeReq('http://localhost:3000/api/upload', {
                token: ownerToken,
                body: {
                    type: 'blob.generate-client-token',
                    payload: { pathname: 'logos/CAFE001/brand.svg', clientPayload: JSON.stringify({ kind: 'logo' }) },
                },
            })
        );
        expect(svgLogoRes.status).toBe(400);

        const okLogoRes = await uploadRoute(
            makeReq('http://localhost:3000/api/upload', {
                token: ownerToken,
                body: {
                    type: 'blob.generate-client-token',
                    payload: { pathname: 'logos/CAFE001/brand.webp', clientPayload: JSON.stringify({ kind: 'logo' }) },
                },
            })
        );
        expect(okLogoRes.status).toBe(200);
        const logoData = await okLogoRes.json();
        expect(JSON.parse(logoData.tokenOpts.tokenPayload)).toEqual({
            cafeSlug: 'CAFE001',
            kind: 'logo',
        });
        expect(lastHandleUploadArgs?.body?.type).toBe('blob.generate-client-token');
    });

    it('deletes invalid uploaded blobs during onUploadCompleted callback even when fetch fails', async () => {
        const badUrl = 'https://store.public.blob.vercel-storage.com/menu/CAFE001/bad.png';
        const origFetch = globalThis.fetch;
        globalThis.fetch = vi.fn(async () => new Response('missing', { status: 404 }));
        try {
            const res = await uploadRoute(
                makeReq('http://localhost:3000/api/upload', {
                    body: {
                        type: 'blob.upload-completed',
                        payload: {
                            blob: { url: badUrl, contentType: 'image/png' },
                            tokenPayload: JSON.stringify({ cafeSlug: 'CAFE001', kind: 'image' }),
                        },
                    },
                })
            );
            expect(res.status).toBe(400);
            expect(deletedBlobUrls).toContain(badUrl);
        } finally {
            globalThis.fetch = origFetch;
        }
    });

    it('rate-limits uploads per user without penalizing other users behind the same IP', async () => {
        await activeSql`DELETE FROM rate_limits`;
        const sharedIp = '198.51.100.77';
        for (let i = 0; i < 40; i++) {
            const r = await uploadRoute(
                makeReq('http://localhost:3000/api/upload', {
                    token: ownerToken,
                    ip: sharedIp,
                    body: {
                        type: 'blob.generate-client-token',
                        payload: { pathname: `menu/CAFE001/item-${i}.png`, clientPayload: JSON.stringify({ kind: 'image' }) },
                    },
                })
            );
            expect(r.status).toBe(200);
        }

        const limitedUser1 = await uploadRoute(
            makeReq('http://localhost:3000/api/upload', {
                token: ownerToken,
                ip: sharedIp,
                body: {
                    type: 'blob.generate-client-token',
                    payload: { pathname: 'menu/CAFE001/item-41.png', clientPayload: JSON.stringify({ kind: 'image' }) },
                },
            })
        );
        expect(limitedUser1.status).toBe(429);

        const allowedUser2 = await uploadRoute(
            makeReq('http://localhost:3000/api/upload', {
                token: owner2Token,
                ip: sharedIp,
                body: {
                    type: 'blob.generate-client-token',
                    payload: { pathname: 'menu/CAFE001/other-user.png', clientPayload: JSON.stringify({ kind: 'image' }) },
                },
            })
        );
        expect(allowedUser2.status).toBe(200);
    });

    it('cleans up owned Vercel Blob assets on menu item replace/delete and logo update without breaking DB ops if del fails', async () => {
        const ownedImg1 = 'https://store.public.blob.vercel-storage.com/menu/CAFE001/img1.png';
        const ownedImg2 = 'https://store.public.blob.vercel-storage.com/menu/CAFE001/img2.png';
        const ownedVid1 = 'https://store.public.blob.vercel-storage.com/menu/CAFE001/vid1.mp4';
        const foreignBlob = 'https://store.public.blob.vercel-storage.com/menu/CAFE999/foreign.png';

        expect(isOwnedCafeBlobUrl(ownedImg1, 'CAFE001')).toBe(true);
        expect(isOwnedCafeBlobUrl(foreignBlob, 'CAFE001')).toBe(false);
        expect(isOwnedCafeBlobUrl('/images/tea.png', 'CAFE001')).toBe(false);

        const directCleaned = await deleteOwnedCafeBlobsBestEffort({
            urls: [ownedImg1, foreignBlob, '/images/tea.png', 'data:image/png;base64,AAA='],
            cafeSlug: 'CAFE001',
        });
        expect(directCleaned).toEqual([ownedImg1]);

        deletedBlobUrls.length = 0;
        await activeSql`
            INSERT INTO menu_items (id, cafe_id, category_id, name, price, image_url, video_url, is_available)
            VALUES ('mi-up1', 'CAFE001', ${categoryId}, 'Cold Brew', 180, ${ownedImg1}, ${ownedVid1}, true)
        `;
        const itemId = 'mi-up1';

        const putRes = await updateMenuItemRoute(
            makeReq(`http://localhost:3000/api/menu-items/${itemId}`, {
                method: 'PUT',
                token: ownerToken,
                body: {
                    name: 'Cold Brew',
                    price: 180,
                    categoryId,
                    imageUrl: ownedImg2,
                    videoUrl: '',
                },
            }),
            { params: Promise.resolve({ id: String(itemId) }) }
        );
        const putBody = await putRes.json();
        expect(putRes.status, JSON.stringify(putBody)).toBe(200);
        expect(deletedBlobUrls).toContain(ownedImg1);
        expect(deletedBlobUrls).toContain(ownedVid1);
        expect(deletedBlobUrls).not.toContain(ownedImg2);

        // Even when Blob delete fails, DELETE /api/menu-items/[id] must succeed cleanly.
        deletedBlobUrls.length = 0;
        shouldDelThrow = true;
        const delRes = await deleteMenuItemRoute(
            makeReq(`http://localhost:3000/api/menu-items/${itemId}`, {
                method: 'DELETE',
                token: ownerToken,
            }),
            { params: Promise.resolve({ id: String(itemId) }) }
        );
        expect(delRes.status).toBe(200);

        shouldDelThrow = false;
        deletedBlobUrls.length = 0;
        const logo1 = 'https://store.public.blob.vercel-storage.com/logos/CAFE001/logo1.webp';
        const logo2 = 'https://store.public.blob.vercel-storage.com/logos/CAFE001/logo2.webp';
        const logoRes1 = await patchCafeSettingsRoute(
            makeReq('http://localhost:3000/api/cafe/settings', {
                method: 'PATCH',
                token: ownerToken,
                body: { logoUrl: logo1 },
            })
        );
        expect(logoRes1.status).toBe(200);
        expect(deletedBlobUrls).toEqual([]);

        const logoRes2 = await patchCafeSettingsRoute(
            makeReq('http://localhost:3000/api/cafe/settings', {
                method: 'PATCH',
                token: ownerToken,
                body: { logoUrl: logo2 },
            })
        );
        expect(logoRes2.status).toBe(200);
        expect(deletedBlobUrls).toEqual([logo1]);

        const logoRes3 = await patchCafeSettingsRoute(
            makeReq('http://localhost:3000/api/cafe/settings', {
                method: 'PATCH',
                token: ownerToken,
                body: { logoUrl: null },
            })
        );
        expect(logoRes3.status).toBe(200);
        expect(deletedBlobUrls).toEqual([logo1, logo2]);
    });
});
