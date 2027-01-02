import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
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

const { buildUpiAppUris, detectClientDevicePlatform } = await import('@/lib/upi');
const {
    getRazorpayTransport,
    isRazorpayConfigured,
    RazorpayGatewayError,
    resolveRazorpayPlanId,
    setRazorpayTransportForTests,
} = await import('@/lib/razorpay');
const { POST: loginRoute } = await import('@/app/api/auth/login/route.js');
const { POST: placeCustomerOrder } = await import('@/app/api/orders/route.js');
const { POST: claimPayment } = await import('@/app/api/orders/public/[orderId]/claim-payment/route.js');
const { PATCH: adminOrderStatus } = await import('@/app/api/orders/[cafeId]/[orderId]/status/route.js');
const { GET: billingStatus } = await import('@/app/api/billing/status/route.js');
const { POST: subscribeRoute } = await import('@/app/api/billing/subscribe/route.js');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const sql001 = fs.readFileSync(path.join(migrationsDir, '001_schema_and_indexes.sql'), 'utf8');
const sql003 = fs.readFileSync(path.join(migrationsDir, '003_cafe_users_and_roles.sql'), 'utf8');
const sql004 = fs.readFileSync(path.join(migrationsDir, '004_owner_contact_and_reset_tokens.sql'), 'utf8');
const sql005 = fs.readFileSync(path.join(migrationsDir, '005_plans_subscriptions_and_onboarding.sql'), 'utf8');

function extractCookieToken(res) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/token=([^;]+)/);
    return match ? match[1] : '';
}

function makeReq(url, { method = 'POST', token, orderToken, body, ip = '203.0.113.80' } = {}) {
    const headers = new Headers({
        origin: 'http://localhost:3000',
        'x-forwarded-for': ip,
    });
    if (token) headers.set('cookie', `token=${token}`);
    if (orderToken) headers.set('x-order-token', orderToken);
    if (body !== undefined) headers.set('content-type', 'application/json');
    return new Request(url, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
}

describe('Launch Fixes Phase 1: UPI cross-platform helpers, staff-only paid guarantee & Razorpay error handling', () => {
    let pg;
    let ownerToken;
    const savedEnv = {};

    beforeAll(async () => {
        savedEnv.BILLING_ENABLED = process.env.BILLING_ENABLED;
        savedEnv.RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID;
        savedEnv.RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;
        savedEnv.RAZORPAY_PLAN_ID_STARTER = process.env.RAZORPAY_PLAN_ID_STARTER;

        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        for (const sqlText of [sql001, sql003, sql004, sql005]) {
            for (const stmt of splitSqlStatements(sqlText)) {
                await activeSql.query(stmt);
            }
        }

        const hash = bcrypt.hashSync('Phase1OwnerPass123!', 4);
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, token_version, upi_id, upi_payee_name, order_code_enabled)
            VALUES ('cafe-p1', 'CAFE_P1', 'Phase 1 Cafe', ${hash}, 1, 'cafe1@okaxis', 'Phase 1 Cafe', false)
        `;
        await activeSql`
            INSERT INTO cafe_users (id, cafe_id, name, username, email, email_verified_at, password_hash, role, is_active, token_version)
            VALUES ('owner-p1', 'CAFE_P1', 'Owner P1', 'owner', 'owner@p1.example', NOW(), ${hash}, 'owner', true, 1)
        `;
        await activeSql`
            INSERT INTO cafe_tables (id, table_number, cafe_id, qr_code_data)
            VALUES ('tbl-p1', 'T1', 'CAFE_P1', 'qr')
        `;
        await activeSql`
            INSERT INTO categories (id, name, cafe_id)
            VALUES ('cat-p1', 'Coffee', 'CAFE_P1')
        `;
        await activeSql`
            INSERT INTO menu_items (id, name, price, category_id, cafe_id, is_available)
            VALUES ('item-p1', 'Flat White', 160, 'cat-p1', 'CAFE_P1', true)
        `;

        const loginRes = await loginRoute(
            makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'CAFE_P1', password: 'Phase1OwnerPass123!' },
            })
        );
        expect(loginRes.status).toBe(200);
        ownerToken = extractCookieToken(loginRes);
    });

    afterEach(() => {
        setRazorpayTransportForTests(null);
        for (const [k, v] of Object.entries(savedEnv)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    });

    afterAll(async () => {
        await pg?.close();
    });

    it('detects Android/iOS/Desktop cleanly and builds app-specific UPI deep links from NPCI uri', () => {
        expect(detectClientDevicePlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8)', 5)).toBe('android');
        expect(detectClientDevicePlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', 5)).toBe('ios');
        expect(detectClientDevicePlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('ios');
        expect(detectClientDevicePlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 0)).toBe('desktop');

        const rawWithExtras = 'upi://pay?pa=cafe1%40okaxis&pn=Phase%201%20Cafe&am=160.00&cu=INR&tr=CC12345&mc=5812&tn=Order%20CC12345&url=https://cafe.test';
        const uris = buildUpiAppUris(rawWithExtras);
        expect(uris.upiUri).toBe('upi://pay?pa=cafe1%40okaxis&pn=Phase%201%20Cafe&am=160.00&cu=INR');
        expect(uris.gpayUri).toBe('tez://upi/pay?pa=cafe1%40okaxis&pn=Phase%201%20Cafe&am=160.00&cu=INR');
        expect(uris.phonepeUri).toBe('phonepe://pay?pa=cafe1%40okaxis&pn=Phase%201%20Cafe&am=160.00&cu=INR');
        expect(uris.paytmUri).toBe('paytmmp://pay?pa=cafe1%40okaxis&pn=Phase%201%20Cafe&am=160.00&cu=INR');
        expect(uris.upiUri).not.toContain('&tr=');
        expect(uris.upiUri).not.toContain('&mc=');
        expect(uris.upiUri).not.toContain('&tn=');
        expect(uris.upiUri).not.toContain('&url=');
        expect(buildUpiAppUris('https://evil.example').gpayUri).toBeNull();
    });

    it('never marks an order paid on customer checkout or UTR claim; only staff approval sets paid', async () => {
        const orderRes = await placeCustomerOrder(
            makeReq('http://localhost:3000/api/orders', {
                body: {
                    cafeId: 'CAFE_P1',
                    tableId: 'tbl-p1',
                    paymentMethod: 'upi',
                    paymentStatus: 'paid',
                    totalAmount: 1,
                    items: [{ itemId: 'item-p1', quantity: 2, price: 1 }],
                },
            })
        );
        expect(orderRes.status).toBe(201);
        const orderBody = await orderRes.json();
        expect(orderBody.totalAmount).toBe(320);
        expect(orderBody.paymentStatus).toBe('pending');
        expect(orderBody.upi?.upiUri).toBe('upi://pay?pa=cafe1%40okaxis&pn=Phase%201%20Cafe&am=320.00&cu=INR');
        expect(orderBody.upi?.upiUri).not.toContain('&tn=');
        expect(orderBody.upi?.upiUri).not.toContain('&tr=');
        expect(orderBody.upi?.upiUri).not.toContain('&mc=');

        const claimRes = await claimPayment(
            makeReq(`http://localhost:3000/api/orders/public/${orderBody.id}/claim-payment`, {
                orderToken: orderBody.paymentToken,
                body: { utr: '512345678901', paymentStatus: 'paid' },
            }),
            { params: Promise.resolve({ orderId: orderBody.id }) }
        );
        expect(claimRes.status).toBe(200);
        const claimed = await claimRes.json();
        expect(claimed.order.paymentStatus).toBe('claimed');
        expect(claimed.order.paymentStatus).not.toBe('paid');

        // Kitchen advance blocked until staff approves payment
        const prepBlocked = await adminOrderStatus(
            makeReq(`http://localhost:3000/api/orders/CAFE_P1/${orderBody.id}/status`, {
                method: 'PATCH',
                token: ownerToken,
                body: { status: 'preparing' },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_P1', orderId: orderBody.id }) }
        );
        expect(prepBlocked.status).toBe(400);

        const approveRes = await adminOrderStatus(
            makeReq(`http://localhost:3000/api/orders/CAFE_P1/${orderBody.id}/status`, {
                method: 'PATCH',
                token: ownerToken,
                body: { action: 'approve_payment' },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_P1', orderId: orderBody.id }) }
        );
        expect(approveRes.status).toBe(200);
        expect((await approveRes.json()).paymentStatus).toBe('paid');
    });

    it('reports Razorpay config readiness, supports RAZORPAY_PLAN_ID_<CODE> fallback, and returns 503/502 cleanly on gateway errors', async () => {
        process.env.BILLING_ENABLED = 'true';
        delete process.env.RAZORPAY_KEY_ID;
        delete process.env.RAZORPAY_KEY_SECRET;
        delete process.env.RAZORPAY_PLAN_ID_STARTER;

        expect(isRazorpayConfigured()).toBe(false);
        expect(resolveRazorpayPlanId('starter', '')).toBe('');

        const unconfiguredStatus = await billingStatus(
            makeReq('http://localhost:3000/api/billing/status', { method: 'GET', token: ownerToken })
        );
        expect(unconfiguredStatus.status).toBe(200);
        const statusJson1 = await unconfiguredStatus.json();
        expect(statusJson1.razorpayConfigured).toBe(false);
        const starter1 = statusJson1.plans.find((p) => p.code === 'starter');
        expect(starter1.hasRazorpayPlan).toBe(false);

        // 503 when plan ID missing
        const noPlanRes = await subscribeRoute(
            makeReq('http://localhost:3000/api/billing/subscribe', {
                token: ownerToken,
                body: { planCode: 'starter' },
            })
        );
        expect(noPlanRes.status).toBe(503);

        // Provide plan ID via env fallback, verify missing Razorpay keys return 503 (not 500)
        process.env.RAZORPAY_PLAN_ID_STARTER = 'plan_env_starter_123';
        const statusRes2 = await billingStatus(
            makeReq('http://localhost:3000/api/billing/status', { method: 'GET', token: ownerToken })
        );
        const statusJson2 = await statusRes2.json();
        expect(statusJson2.plans.find((p) => p.code === 'starter').hasRazorpayPlan).toBe(true);

        const noKeyRes = await subscribeRoute(
            makeReq('http://localhost:3000/api/billing/subscribe', {
                token: ownerToken,
                body: { planCode: 'starter' },
            })
        );
        expect(noKeyRes.status).toBe(503);

        // Simulated upstream Razorpay error -> 502
        setRazorpayTransportForTests({
            async createSubscription() {
                throw new RazorpayGatewayError('Upstream card/plan timeout', { status: 502, code: 'RAZORPAY_UPSTREAM_ERROR' });
            },
            async cancelSubscription() {
                return { status: 'cancelled' };
            },
        });
        const upstreamErrRes = await subscribeRoute(
            makeReq('http://localhost:3000/api/billing/subscribe', {
                token: ownerToken,
                body: { planCode: 'starter' },
            })
        );
        expect(upstreamErrRes.status).toBe(502);

        // Successful subscribe via env fallback plan ID
        process.env.RAZORPAY_KEY_ID = 'rzp_test_123';
        process.env.RAZORPAY_KEY_SECRET = 'rzp_secret_123';
        let capturedSubParams = null;
        setRazorpayTransportForTests({
            async createSubscription(params) {
                capturedSubParams = params;
                return {
                    id: 'sub_test_999',
                    shortUrl: 'https://rzp.io/i/sub_test_999',
                    customerId: 'cust_999',
                    status: 'created',
                };
            },
            async cancelSubscription() {
                return { status: 'cancelled' };
            },
        });
        const okRes = await subscribeRoute(
            makeReq('http://localhost:3000/api/billing/subscribe', {
                token: ownerToken,
                body: { planCode: 'starter' },
            })
        );
        expect(okRes.status).toBe(200);
        const okBody = await okRes.json();
        expect(capturedSubParams?.planId).toBe('plan_env_starter_123');
        expect(capturedSubParams?.cafeId).toBe('cafe-p1');
        expect(capturedSubParams?.cafeSlug).toBe('CAFE_P1');
        expect(okBody.checkoutUrl).toBe('https://rzp.io/i/sub_test_999');

        // Default transport emits both notes.cafe_id and notes.cafe_slug to Razorpay API
        setRazorpayTransportForTests(null);
        const origFetch = globalThis.fetch;
        let sentRzpBody = null;
        globalThis.fetch = vi.fn(async (_url, init) => {
            sentRzpBody = JSON.parse(String(init?.body || '{}'));
            return new Response(
                JSON.stringify({ id: 'sub_live_fmt', short_url: 'https://rzp.io/i/sub_live_fmt', customer_id: 'cust_2', status: 'created' }),
                { status: 200 }
            );
        });
        try {
            const subRes = await getRazorpayTransport().createSubscription({
                planId: 'plan_env_starter_123',
                totalCount: 120,
                cafeId: 'cafe-p1',
                cafeSlug: 'CAFE_P1',
                planCode: 'starter',
            });
            expect(subRes.id).toBe('sub_live_fmt');
            expect(sentRzpBody?.notes?.cafe_id).toBe('cafe-p1');
            expect(sentRzpBody?.notes?.cafe_slug).toBe('CAFE_P1');
        } finally {
            globalThis.fetch = origFetch;
        }
    });
});
