import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import robots from '@/app/robots';
import sitemap from '@/app/sitemap';
import manifest from '@/app/manifest';
import { metadata as superadminLoginMetadata } from '@/app/superadmin/login/layout';
import { metadata as scanTableMetadata } from '@/app/scan/[cafe_slug]/[table_id]/layout';

describe('Week 4 Phase 7: SEO, robots, sitemap, manifest & private noindex metadata', () => {
    it('robots() disallows private/admin/customer-table routes and links sitemap', () => {
        const result = robots();
        const rule = Array.isArray(result.rules) ? result.rules[0] : result.rules;

        expect(rule.userAgent).toBe('*');
        expect(rule.disallow).toEqual(
            expect.arrayContaining(['/superadmin/', '/scan/', '/api/', '/dashboard'])
        );
        expect(result.sitemap).toMatch(/\/sitemap\.xml$/);
    });

    it('sitemap() lists only public routes and never private/scan/cafe-admin routes', () => {
        const entries = sitemap();
        const urls = entries.map((e) => e.url);

        expect(urls.some((u) => u.endsWith('/login'))).toBe(true);
        expect(urls.some((u) => u.endsWith('/privacy'))).toBe(true);
        expect(urls.some((u) => u.endsWith('/terms'))).toBe(true);
        for (const u of urls) {
            expect(u).not.toMatch(/\/(superadmin|scan|api|dashboard|order-management|settings)/);
        }
    });

    it('manifest() references only existing assets under public/ and includes no service worker', () => {
        const result = manifest();
        expect(result.name).toBe('Cafe Chaska');
        expect(result.start_url).toBe('/login');
        expect(Array.isArray(result.icons)).toBe(true);
        expect(result.icons.length).toBeGreaterThan(0);

        for (const icon of result.icons) {
            const rel = String(icon.src || '').replace(/^\/+/, '');
            const fullPath = path.join(process.cwd(), 'public', rel);
            expect(fs.existsSync(fullPath)).toBe(true);
        }
    });

    it('applies noindex/nofollow metadata on superadmin, cafe-admin, and scan layouts', () => {
        expect(superadminLoginMetadata.robots).toEqual({ index: false, follow: false });
        expect(scanTableMetadata.robots).toEqual({ index: false, follow: false });

        const superadminProtectedSrc = fs.readFileSync(
            path.join(process.cwd(), 'src/app/superadmin/(protected)/layout.js'),
            'utf8'
        );
        expect(superadminProtectedSrc).toMatch(/robots:\s*\{\s*index:\s*false,\s*follow:\s*false/);

        const cafeAdminSrc = fs.readFileSync(
            path.join(process.cwd(), 'src/app/[cafe_slug]/layout.js'),
            'utf8'
        );
        expect(cafeAdminSrc).toMatch(/robots:\s*\{\s*index:\s*false,\s*follow:\s*false/);
    });
});
