import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import nextConfig from '../next.config.mjs';

describe('Phase 4: Region pinning, maxDuration limits, security headers & security.txt', () => {
    it('vercel.json pins bom1 region and schedules daily cleanup cron', () => {
        const raw = fs.readFileSync(path.join(process.cwd(), 'vercel.json'), 'utf8');
        const parsed = JSON.parse(raw);
        expect(parsed.regions).toEqual(['bom1']);
        expect(parsed.crons).toEqual([
            { path: '/api/cron/cleanup', schedule: '0 3 * * *' },
        ]);
    });

    it('next.config.mjs includes HSTS, X-Content-Type-Options, Referrer-Policy while preserving CSP', async () => {
        const headerGroups = await nextConfig.headers();
        const rootHeaders = headerGroups.find((g) => g.source === '/(.*)')?.headers || [];
        const byKey = Object.fromEntries(rootHeaders.map((h) => [h.key, h.value]));

        expect(byKey['Strict-Transport-Security']).toBe('max-age=15552000');
        expect(byKey['X-Content-Type-Options']).toBe('nosniff');
        expect(byKey['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
        // CSP untouched for OCR/PDF compatibility and scoped CAPTCHA widget hosts
        expect(byKey['Content-Security-Policy']).toContain("'wasm-unsafe-eval'");
        expect(byKey['Content-Security-Policy']).toContain('https://challenges.cloudflare.com');
        expect(byKey['Content-Security-Policy']).toContain('https://js.hcaptcha.com');
        expect(byKey['Content-Security-Policy']).toContain('https://newassets.hcaptcha.com');
        expect(byKey['Content-Security-Policy']).toContain('https://www.google.com/recaptcha/');
        expect(byKey['Content-Security-Policy']).toContain('https://www.gstatic.com/recaptcha/');
        expect(byKey['Content-Security-Policy']).toContain('frame-src');
        expect(byKey['Content-Security-Policy']).not.toMatch(/script-src[^;]*\*/);
    });

    it('sets explicit maxDuration on long-running API routes without changing runtime behavior', async () => {
        const streamMod = await import('../src/app/api/orders/[cafeId]/stream/route.js');
        const aiMod = await import('../src/app/api/menu/ai-extract/route.js');
        const bulkMod = await import('../src/app/api/menu/bulk-import/route.js');
        const uploadMod = await import('../src/app/api/upload/route.js');

        expect(streamMod.maxDuration).toBeGreaterThan(45);
        expect(aiMod.maxDuration).toBeGreaterThanOrEqual(60);
        expect(bulkMod.maxDuration).toBeGreaterThanOrEqual(30);
        expect(uploadMod.maxDuration).toBeGreaterThanOrEqual(30);
    }, 15000);

    it('ships public/.well-known/security.txt with placeholder contact and expiry', () => {
        const secPath = path.join(process.cwd(), 'public', '.well-known', 'security.txt');
        const text = fs.readFileSync(secPath, 'utf8');
        expect(text).toContain('Contact:');
        expect(text).toContain('Expires:');
    });
});
