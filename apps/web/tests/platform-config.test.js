import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

describe('Group 5 hygiene: seed-neon credential redaction, CSPRNG keys & <32 JWT warnings', () => {
    const prevJwt = process.env.JWT_SECRET;
    const prevPlatformJwt = process.env.PLATFORM_JWT_SECRET;

    afterEach(() => {
        if (prevJwt === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = prevJwt;
        if (prevPlatformJwt === undefined) delete process.env.PLATFORM_JWT_SECRET;
        else process.env.PLATFORM_JWT_SECRET = prevPlatformJwt;
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('seed-neon redacts passwords from stdout by default and writes 0600 file only for external --out-file', async () => {
        const { parseSeedCliArgs, formatSeedOutputSummary } = await import('../scripts/seed-neon.mjs');
        expect(() =>
            parseSeedCliArgs(['node', 'seed-neon.mjs', '--out-file=seed-creds.ndjson'], process.cwd())
        ).toThrow(/inside the repository/i);

        const extPath = path.join(os.tmpdir(), `cafechaska-seed-test-${Date.now()}.ndjson`);
        try {
            const opts = parseSeedCliArgs(['node', 'seed-neon.mjs', `--out-file=${extPath}`]);
            const summary = formatSeedOutputSummary(
                [{ slug: 'CAFE001', password: 'SecretSeedPassword123!' }],
                opts
            );
            expect(summary.lines).toEqual(['CAFE001: [REDACTED]']);
            expect(fs.readFileSync(extPath, 'utf8')).toContain('SecretSeedPassword123!');
        } finally {
            if (fs.existsSync(extPath)) fs.unlinkSync(extPath);
        }
    });

    it('makeSubmissionKey uses crypto.getRandomValues fallback when randomUUID is absent', async () => {
        vi.stubGlobal('crypto', {
            getRandomValues(arr) {
                for (let i = 0; i < arr.length; i++) arr[i] = i + 1;
                return arr;
            },
        });
        const { makeSubmissionKey } = await import('../src/hooks/useTableScanOrders.js');
        const key = makeSubmissionKey();
        expect(key).toMatch(/^[0-9a-f]{32}$/);
    });

    it('accepts 16..31 char JWT secrets with a sanitized one-time warning and never logs the secret value', async () => {
        vi.resetModules();
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const shortSecret = 'sixteen_char_secret_1';
        const shortPlatformSecret = 'platform_short_16_chr';
        process.env.JWT_SECRET = shortSecret;
        process.env.PLATFORM_JWT_SECRET = shortPlatformSecret;

        const { getJwtSecret } = await import('../src/lib/serverAuth.js');
        const { getPlatformJwtSecret } = await import('../src/lib/platformAuth.ts');

        expect(getJwtSecret()).toBe(shortSecret);
        expect(getJwtSecret()).toBe(shortSecret);
        expect(getPlatformJwtSecret()).toBe(shortPlatformSecret);
        expect(getPlatformJwtSecret()).toBe(shortPlatformSecret);

        expect(warnSpy).toHaveBeenCalledTimes(2);
        const combined = warnSpy.mock.calls.flat().join(' ');
        expect(combined).not.toContain(shortSecret);
        expect(combined).not.toContain(shortPlatformSecret);
        expect(combined).toContain('shorter than 32 characters');
    });
});
