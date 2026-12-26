import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { createInMemoryPostgres } from './helpers/pgliteAdapter.js';
import { selectPendingMigrations, splitSqlStatements } from '../scripts/migrate.mjs';

let activeSql;

vi.mock('@/lib/db', async () => {
    const actual = await vi.importActual('@/lib/db');
    return {
        ...actual,
        getSql: () => activeSql,
        ensureSchema: async () => undefined,
    };
});

const { setEmailProviderForTests, isEmailDeliveryConfigured } = await import('@/lib/emailProvider');
const { POST: loginRoute } = await import('@/app/api/auth/login/route.js');
const { POST: requestCodeRoute } = await import('@/app/api/cafe/contact/request-code/route.js');
const { POST: verifyCodeRoute } = await import('@/app/api/cafe/contact/verify-code/route.js');
const { POST: forgotPasswordRoute } = await import('@/app/api/auth/forgot-password/route.js');
const { POST: resetPasswordRoute } = await import('@/app/api/auth/reset-password/route.js');

function extractCookieToken(res) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/token=([^;]+)/);
    return match ? match[1] : '';
}

function makeReq(url, { method = 'POST', token, body, ip = '198.51.100.180' } = {}) {
    const headers = new Headers({
        origin: 'http://localhost:3000',
        'x-forwarded-for': ip,
    });
    if (token) headers.set('cookie', `token=${token}`);
    if (body !== undefined) headers.set('content-type', 'application/json');
    return new Request(url, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
}

describe('Resend Email Provider Integration (Mocked fetch, PGlite)', () => {
    let pg;
    let ownerToken;
    const savedKey = process.env.RESEND_API_KEY;
    const savedFrom = process.env.MAIL_FROM;
    const savedNodeEnv = process.env.NODE_ENV;

    beforeAll(async () => {
        setEmailProviderForTests(null);
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        const migrationsDir = path.resolve(process.cwd(), 'migrations');
        for (const filename of selectPendingMigrations(fs.readdirSync(migrationsDir))) {
            const sqlText = fs.readFileSync(path.join(migrationsDir, filename), 'utf8');
            for (const stmt of splitSqlStatements(sqlText)) {
                await activeSql.query(stmt);
            }
        }

        const hash = bcrypt.hashSync('ResendTestOwner123!', 4);
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, token_version)
            VALUES ('cafe-rs1', 'CAFE_RS1', 'Resend Cafe', ${hash}, 1)
        `;
        await activeSql`
            INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, is_active, must_change_password, token_version)
            VALUES ('u-rs1', 'CAFE_RS1', 'Owner RS1', 'owner', ${hash}, 'owner', true, false, 1)
        `;

        const loginRes = await loginRoute(
            makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'CAFE_RS1', password: 'ResendTestOwner123!' },
            })
        );
        ownerToken = extractCookieToken(loginRes);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        if (savedKey === undefined) delete process.env.RESEND_API_KEY;
        else process.env.RESEND_API_KEY = savedKey;
        if (savedFrom === undefined) delete process.env.MAIL_FROM;
        else process.env.MAIL_FROM = savedFrom;
        if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = savedNodeEnv;
    });

    afterAll(async () => {
        await pg?.close();
    });

    it('returns clear 503 when RESEND_API_KEY or MAIL_FROM is missing', async () => {
        delete process.env.RESEND_API_KEY;
        delete process.env.MAIL_FROM;
        expect(isEmailDeliveryConfigured()).toBe(false);

        const forgotRes = await forgotPasswordRoute(
            makeReq('http://localhost:3000/api/auth/forgot-password', {
                ip: '198.51.100.181',
                body: { cafeId: 'CAFE_RS1', email: 'owner@example.com' },
            })
        );
        expect(forgotRes.status).toBe(503);
        const forgotJson = await forgotRes.json();
        expect(forgotJson.code).toBe('EMAIL_NOT_CONFIGURED');
        expect(forgotJson.message).toMatch(/RESEND_API_KEY|MAIL_FROM/i);

        // Missing MAIL_FROM only -> still treated as unconfigured
        process.env.RESEND_API_KEY = 're_dummy_key_only';
        expect(isEmailDeliveryConfigured()).toBe(false);

        process.env.NODE_ENV = 'production';
        const reqCodeRes = await requestCodeRoute(
            makeReq('http://localhost:3000/api/cafe/contact/request-code', {
                token: ownerToken,
                ip: '198.51.100.182',
                body: { email: 'owner@example.com' },
            })
        );
        expect(reqCodeRes.status).toBe(503);
        const reqCodeJson = await reqCodeRes.json();
        expect(reqCodeJson.errorCode).toBe('missing_config');
        expect(reqCodeJson.delivered).toBe(false);
    });

    it('sends valid Resend payloads for verify-email OTP and forgot-password reset link', async () => {
        const dummyApiKey = 're_dummy_test_key_000000000000000';
        const sender = 'CafeChaska <onboarding@resend.dev>';
        process.env.RESEND_API_KEY = dummyApiKey;
        process.env.MAIL_FROM = sender;
        expect(isEmailDeliveryConfigured()).toBe(true);

        const capturedCalls = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url, init) => {
                capturedCalls.push({
                    url,
                    method: init?.method,
                    headers: init?.headers,
                    body: JSON.parse(String(init?.body || '{}')),
                });
                return new Response(JSON.stringify({ id: `resend_msg_${capturedCalls.length}` }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            })
        );

        // 1. Verify email OTP request
        const otpReqRes = await requestCodeRoute(
            makeReq('http://localhost:3000/api/cafe/contact/request-code', {
                token: ownerToken,
                ip: '198.51.100.183',
                body: { email: 'owner-live@example.com', phone: '9876543210' },
            })
        );
        expect(otpReqRes.status).toBe(200);
        expect(capturedCalls).toHaveLength(1);
        expect(capturedCalls[0].url).toBe('https://api.resend.com/emails');
        expect(capturedCalls[0].headers.Authorization).toBe(`Bearer ${dummyApiKey}`);
        expect(capturedCalls[0].body.from).toBe(sender);
        expect(capturedCalls[0].body.to).toEqual(['owner-live@example.com']);
        expect(capturedCalls[0].body.subject).toMatch(/Verify your Cafe Chaska owner email/i);
        const otpMatch = capturedCalls[0].body.text.match(/\b(\d{6})\b/);
        expect(otpMatch).toBeTruthy();

        const verifyRes = await verifyCodeRoute(
            makeReq('http://localhost:3000/api/cafe/contact/verify-code', {
                token: ownerToken,
                ip: '198.51.100.184',
                body: { code: otpMatch[1] },
            })
        );
        expect(verifyRes.status).toBe(200);

        // 2. Forgot password email
        const forgotRes = await forgotPasswordRoute(
            makeReq('http://localhost:3000/api/auth/forgot-password', {
                ip: '198.51.100.185',
                body: { cafeId: 'CAFE_RS1', email: 'owner-live@example.com' },
            })
        );
        expect(forgotRes.status).toBe(200);
        expect(capturedCalls).toHaveLength(2);
        expect(capturedCalls[1].body.from).toBe(sender);
        expect(capturedCalls[1].body.to).toEqual(['owner-live@example.com']);
        expect(capturedCalls[1].body.subject).toContain('Resend Cafe');
        const tokenMatch = capturedCalls[1].body.text.match(/\/reset-password\?token=([^\s]+)/);
        expect(tokenMatch).toBeTruthy();

        // 3. Complete reset + verify notice email sent
        const resetRes = await resetPasswordRoute(
            makeReq('http://localhost:3000/api/auth/reset-password', {
                ip: '198.51.100.186',
                body: {
                    token: decodeURIComponent(tokenMatch[1]),
                    newPassword: 'UpdatedResendPass123!',
                },
            })
        );
        expect(resetRes.status).toBe(200);
        expect(capturedCalls).toHaveLength(3);
        expect(capturedCalls[2].body.subject).toMatch(/password was changed/i);

        const outbox = await activeSql`
            SELECT template, status, provider_message_id
            FROM email_outbox
            WHERE cafe_slug = 'CAFE_RS1'
            ORDER BY created_at ASC
        `;
        expect(outbox.filter((r) => r.status === 'sent').length).toBeGreaterThanOrEqual(3);
    });

    it('handles Resend API rejection (403/500) cleanly without leaking API keys', async () => {
        const freshLoginRes = await loginRoute(
            makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'CAFE_RS1', password: 'UpdatedResendPass123!' },
            })
        );
        const freshToken = extractCookieToken(freshLoginRes);

        const dummyApiKey = 're_dummy_secret_should_never_leak';
        process.env.RESEND_API_KEY = dummyApiKey;
        process.env.MAIL_FROM = 'unverified@gmail.com';

        vi.stubGlobal(
            'fetch',
            vi.fn(async () =>
                new Response(
                    JSON.stringify({
                        statusCode: 403,
                        name: 'validation_error',
                        message: 'The gmail.com domain is not verified.',
                    }),
                    { status: 403, headers: { 'content-type': 'application/json' } }
                )
            )
        );

        const res = await requestCodeRoute(
            makeReq('http://localhost:3000/api/cafe/contact/request-code', {
                token: freshToken,
                ip: '198.51.100.187',
                body: { email: 'owner-live@example.com' },
            })
        );
        expect(res.status).toBe(502);
        const bodyText = await res.text();
        const body = JSON.parse(bodyText);
        expect(body.delivered).toBe(false);
        expect(body.deliveryStatus).toBe('failed');
        expect(body.errorCode).toBe('http_403');
        expect(bodyText).not.toContain(dummyApiKey);

        const latestOutbox = await activeSql`
            SELECT status, error_code
            FROM email_outbox
            WHERE cafe_slug = 'CAFE_RS1'
            ORDER BY created_at DESC
            LIMIT 1
        `;
        expect(latestOutbox[0]).toEqual({ status: 'failed', error_code: 'http_403' });
    });
});
