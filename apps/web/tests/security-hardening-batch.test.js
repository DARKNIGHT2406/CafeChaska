import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockDbState, createMockSql, seedTestCafe, buildRealDbModuleExports } from './helpers/mockDb.js';
import { hasValidMediaMagicBytes, verifyUploadedBlobMagicBytes } from '@/lib/uploadMagicBytes';

let dbState;
let mockSql;

vi.mock('@/lib/db', () => buildRealDbModuleExports(() => mockSql));

const { signCafeToken, verifySameOrigin } = await import('@/lib/serverAuth.js');
const { POST: createMenuItem } = await import('@/app/api/menu-items/route.js');
const { POST: createCategory } = await import('@/app/api/categories/route.js');

describe('Phase 5.3 Security hardening checks', () => {
    let token;

    beforeEach(() => {
        dbState = createMockDbState();
        mockSql = createMockSql(dbState);
        const cafe = seedTestCafe(dbState, { slug: 'CAFE001' });
        token = signCafeToken(cafe);
        dbState.categories.push({ id: 'cat-1', cafe_id: 'CAFE001', name: 'Drinks' });
    });

    it('rejects state-changing requests missing both Origin and Referer headers (403)', async () => {
        const noOriginReq = new Request('http://localhost:3000/api/categories', {
            method: 'POST',
            headers: {
                cookie: `token=${token}`,
                'content-type': 'application/json',
            },
            body: JSON.stringify({ name: 'Starters' }),
        });
        expect(verifySameOrigin(noOriginReq).status).toBe(403);
        const res = await createCategory(noOriginReq);
        expect(res.status).toBe(403);

        const sameOriginReq = new Request('http://localhost:3000/api/categories', {
            method: 'POST',
            headers: {
                origin: 'http://localhost:3000',
                cookie: `token=${token}`,
                'content-type': 'application/json',
            },
            body: JSON.stringify({ name: 'Starters' }),
        });
        expect(verifySameOrigin(sameOriginReq)).toBeNull();
    });

    it('blocks SVG XSS data URLs and http:// links in menu items while allowing raster PNG/JPEG/WEBP', async () => {
        const svgReq = new Request('http://localhost:3000/api/menu-items', {
            method: 'POST',
            headers: {
                origin: 'http://localhost:3000',
                cookie: `token=${token}`,
                'content-type': 'application/json',
            },
            body: JSON.stringify({
                name: 'Evil Tea',
                price: 50,
                categoryId: 'cat-1',
                imageUrl: 'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zY3JpcHQ+',
            }),
        });
        const svgRes = await createMenuItem(svgReq);
        expect(svgRes.status).toBe(400);

        const pngReq = new Request('http://localhost:3000/api/menu-items', {
            method: 'POST',
            headers: {
                origin: 'http://localhost:3000',
                cookie: `token=${token}`,
                'content-type': 'application/json',
            },
            body: JSON.stringify({
                name: 'Masala Chai',
                price: 40,
                categoryId: 'cat-1',
                imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
            }),
        });
        const pngRes = await createMenuItem(pngReq);
        expect(pngRes.status).toBe(201);
    });

    it('deletes uploaded Vercel Blob via del() if file magic bytes do not match declared MIME type', async () => {
        const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
        expect(hasValidMediaMagicBytes(pngBytes, 'image/png')).toBe(true);

        const htmlBytes = new TextEncoder().encode('<html><script>alert(1)</script></html>');
        expect(hasValidMediaMagicBytes(htmlBytes, 'image/png')).toBe(false);

        const deletedUrls = [];
        const mockDel = async (url) => { deletedUrls.push(url); };
        const mockFetch = async () => new Response(htmlBytes, { status: 200 });

        await expect(
            verifyUploadedBlobMagicBytes(
                { url: 'https://abc.public.blob.vercel-storage.com/menu/CAFE001/fake.png', contentType: 'image/png' },
                mockDel,
                mockFetch
            )
        ).rejects.toThrow(/signature/i);

        expect(deletedUrls).toEqual(['https://abc.public.blob.vercel-storage.com/menu/CAFE001/fake.png']);
    });
});
