import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { createInMemoryPostgres } from './helpers/pgliteAdapter.js';
import { splitSqlStatements } from '../scripts/migrate.mjs';

let activeSql;

vi.mock('@/lib/db', async () => {
    const actual = await vi.importActual('@/lib/db');
    return {
        ...actual,
        getSql: () => activeSql,
        ensureSchema: async () => undefined,
    };
});

const { evaluateClientCaptchaSubmission, getServerSignupCaptchaConfig } = await import('@/lib/signupCaptcha');
const { setEmailProviderForTests } = await import('@/lib/emailProvider');
const { GET: signupGet, POST: signupPost } = await import('@/app/api/auth/signup/route.js');

describe('P1-2: /signup CAPTCHA configuration, client readiness & server verification', () => {
    let pg;
    const origFetch = globalThis.fetch;

    beforeAll(async () => {
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        const migrationsDir = path.resolve(process.cwd(), 'migrations');
        for (const f of [
            '001_schema_and_indexes.sql',
            '003_cafe_users_and_roles.sql',
            '004_owner_contact_and_reset_tokens.sql',
            '005_plans_subscriptions_and_onboarding.sql',
            '007_signup_and_verification_guards.sql',
        ]) {
            for (const stmt of splitSqlStatements(fs.readFileSync(path.join(migrationsDir, f), 'utf8'))) {
                await activeSql.query(stmt);
            }
        }
        setEmailProviderForTests(async () => ({ ok: true, provider: 'fake', status: 'sent', messageId: 'm1' }));
    }, 30000);

    afterEach(() => {
        globalThis.fetch = origFetch;
        delete process.env.SIGNUP_ENABLED;
        delete process.env.CAPTCHA_SECRET_KEY;
        delete process.env.CAPTCHA_VERIFY_URL;
        delete process.env.NEXT_PUBLIC_CAPTCHA_SITE_KEY;
        delete process.env.NEXT_PUBLIC_CAPTCHA_PROVIDER;
    });

    afterAll(async () => {
        setEmailProviderForTests(null);
        await pg?.close();
    });

    it('exposes non-secret captchaRequired flag accurately and fails loudly when site key is missing', async () => {
        process.env.SIGNUP_ENABLED = 'true';

        // 1) CAPTCHA disabled when CAPTCHA_SECRET_KEY is unset
        const offRes = await signupGet();
        expect(offRes.status).toBe(200);
        const offBody = await offRes.json();
        expect(offBody.captchaRequired).toBe(false);
        expect(offBody.captchaEnabled).toBe(false);
        expect(offBody.captchaMisconfigured).toBe(false);
        expect(offBody.captchaSiteKey).toBe('');

        expect(
            evaluateClientCaptchaSubmission({
                captchaRequired: false,
                captchaSiteKey: '',
                captchaMisconfigured: false,
                captchaToken: '',
            })
        ).toEqual({ ok: true, token: '' });

        // 2) CAPTCHA enabled on server but site key missing -> flagged loudly as misconfigured
        process.env.CAPTCHA_SECRET_KEY = 'super-secret-do-not-expose';
        process.env.CAPTCHA_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
        const missingSiteKeyRes = await signupGet();
        const missingSiteKeyBody = await missingSiteKeyRes.json();
        expect(missingSiteKeyBody.captchaRequired).toBe(true);
        expect(missingSiteKeyBody.captchaMisconfigured).toBe(true);
        expect(JSON.stringify(missingSiteKeyBody)).not.toContain('super-secret-do-not-expose');

        const blockedMissingSiteKey = evaluateClientCaptchaSubmission({
            captchaRequired: missingSiteKeyBody.captchaRequired,
            captchaSiteKey: missingSiteKeyBody.captchaSiteKey,
            captchaMisconfigured: missingSiteKeyBody.captchaMisconfigured,
            captchaToken: 'tok-123',
        });
        expect(blockedMissingSiteKey.ok).toBe(false);
        expect(blockedMissingSiteKey.message).toMatch(/site key|missing/i);

        // 3) Properly configured with site key -> ready, requires non-empty token, exposes public site key only
        process.env.NEXT_PUBLIC_CAPTCHA_SITE_KEY = '0x4AAAAAA_PUBLIC_KEY';
        const readyRes = await signupGet();
        const readyBody = await readyRes.json();
        expect(readyBody.captchaRequired).toBe(true);
        expect(readyBody.captchaMisconfigured).toBe(false);
        expect(readyBody.captchaSiteKey).toBe('0x4AAAAAA_PUBLIC_KEY');
        expect(readyBody.captchaProvider).toBe('turnstile');
        expect(JSON.stringify(readyBody)).not.toContain('super-secret-do-not-expose');

        const missingToken = evaluateClientCaptchaSubmission({
            captchaRequired: readyBody.captchaRequired,
            captchaSiteKey: readyBody.captchaSiteKey,
            captchaMisconfigured: readyBody.captchaMisconfigured,
            captchaToken: '',
        });
        expect(missingToken.ok).toBe(false);
        expect(missingToken.message).toMatch(/complete the security verification challenge/i);

        const cfg = getServerSignupCaptchaConfig({
            CAPTCHA_SECRET_KEY: 's',
            CAPTCHA_VERIFY_URL: 'https://api.hcaptcha.com/siteverify',
            NEXT_PUBLIC_CAPTCHA_SITE_KEY: 'site-1',
        });
        expect(cfg.captchaProvider).toBe('hcaptcha');
    });

    it('verifies CAPTCHA token via configured endpoint (pass creates cafe; failure returns 400)', async () => {
        process.env.SIGNUP_ENABLED = 'true';
        process.env.CAPTCHA_SECRET_KEY = 'turnstile-secret-123';
        process.env.CAPTCHA_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
        process.env.NEXT_PUBLIC_CAPTCHA_SITE_KEY = 'site-key-123';

        globalThis.fetch = vi.fn(async (_url, init) => {
            const payload = JSON.parse(init.body);
            const ok = payload.response === 'valid-captcha-token';
            return new Response(JSON.stringify({ success: ok }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });

        const failRes = await signupPost(
            new Request('http://localhost:3000/api/auth/signup', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.1' },
                body: JSON.stringify({
                    cafeName: 'Captcha Fail Cafe',
                    ownerName: 'Owner',
                    email: 'capfail@example.com',
                    phone: '+91 9810000001',
                    password: 'StrongPassphraseForCafe9',
                    acceptTerms: true,
                    captchaToken: 'bad-token',
                }),
            })
        );
        expect(failRes.status).toBe(400);

        const okRes = await signupPost(
            new Request('http://localhost:3000/api/auth/signup', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.2' },
                body: JSON.stringify({
                    cafeName: 'Captcha Pass Cafe',
                    ownerName: 'Owner',
                    email: 'cappass@example.com',
                    phone: '+91 9810000002',
                    password: 'StrongPassphraseForCafe9',
                    acceptTerms: true,
                    captchaToken: 'valid-captcha-token',
                }),
            })
        );
        expect(okRes.status).toBe(201);
        expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    }, 15000);
});
