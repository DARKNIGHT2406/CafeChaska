import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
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

const { setEmailProviderForTests } = await import('@/lib/emailProvider');
const { setRazorpayTransportForTests } = await import('@/lib/razorpay');
const { deriveDailyOrderCode } = await import('@/lib/orderCode');
const { POST: loginRoute } = await import('@/app/api/auth/login/route.js');
const { GET: meRoute } = await import('@/app/api/auth/me/route.js');
const { POST: signupRoute, GET: signupStatusRoute } = await import('@/app/api/auth/signup/route.js');
const { POST: verifyContactCodeRoute } = await import('@/app/api/cafe/contact/verify-code/route.js');
const { POST: createCategory } = await import('@/app/api/categories/route.js');
const { GET: listOrders } = await import('@/app/api/orders/[cafeId]/route.js');
const { POST: placeCustomerOrder } = await import('@/app/api/orders/route.js');
const { GET: billingStatus } = await import('@/app/api/billing/status/route.js');
const { POST: subscribeRoute } = await import('@/app/api/billing/subscribe/route.js');
const { POST: webhookRoute } = await import('@/app/api/billing/webhook/route.js');
const { POST: cancelBillingRoute } = await import('@/app/api/billing/cancel/route.js');
const { GET: exportCafeRoute } = await import('@/app/api/cafe/export/route.js');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const sql001 = fs.readFileSync(path.join(migrationsDir, '001_schema_and_indexes.sql'), 'utf8');
const sql003 = fs.readFileSync(path.join(migrationsDir, '003_cafe_users_and_roles.sql'), 'utf8');
const sql004 = fs.readFileSync(path.join(migrationsDir, '004_owner_contact_and_reset_tokens.sql'), 'utf8');
const sql005 = fs.readFileSync(path.join(migrationsDir, '005_plans_subscriptions_and_onboarding.sql'), 'utf8');
const sql007 = fs.readFileSync(path.join(migrationsDir, '007_signup_and_verification_guards.sql'), 'utf8');

function extractCookieToken(res) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/token=([^;]+)/);
    return match ? match[1] : '';
}

function makeReq(url, { method = 'POST', token, body, ip = '203.0.113.55', headers: extra = {} } = {}) {
    const headers = new Headers({
        origin: 'http://localhost:3000',
        'x-forwarded-for': ip,
        ...extra,
    });
    if (token) headers.set('cookie', `token=${token}`);
    if (body !== undefined && typeof body !== 'string') {
        headers.set('content-type', 'application/json');
    }
    return new Request(url, {
        method,
        headers,
        ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
    });
}

function signWebhook(rawBody, secret) {
    return crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

describe('Phase 3: Self-serve onboarding, Razorpay webhooks, and subscription entitlements (PGlite)', () => {
    let pg;
    let legacyOwnerToken;
    let sentEmails = [];
    const WEBHOOK_SECRET = 'rzp_webhook_test_secret_12345';

    beforeAll(async () => {
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        for (const stmt of splitSqlStatements(sql001)) await activeSql.query(stmt);

        const legacyHash = bcrypt.hashSync('LegacyOwnerPass123!', 4);
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, token_version)
            VALUES ('cafe-legacy', 'LEGACY1', 'Legacy Cafe', ${legacyHash}, 1)
        `;
        await activeSql`
            INSERT INTO cafe_tables (id, table_number, cafe_id, qr_code_data)
            VALUES ('table-leg-1', '1', 'LEGACY1', 'qr')
        `;
        await activeSql`
            INSERT INTO categories (id, name, cafe_id)
            VALUES ('cat-leg-1', 'Tea', 'LEGACY1')
        `;
        await activeSql`
            INSERT INTO menu_items (id, name, price, category_id, cafe_id, is_available)
            VALUES ('item-leg-1', 'Masala Chai', 40, 'cat-leg-1', 'LEGACY1', true)
        `;

        for (const stmt of splitSqlStatements(sql003)) await activeSql.query(stmt);
        for (const stmt of splitSqlStatements(sql004)) await activeSql.query(stmt);
        for (const stmt of splitSqlStatements(sql005)) await activeSql.query(stmt);
        for (const stmt of splitSqlStatements(sql005)) await activeSql.query(stmt); // idempotent rerun
        for (const stmt of splitSqlStatements(sql007)) await activeSql.query(stmt);
        for (const stmt of splitSqlStatements(sql007)) await activeSql.query(stmt); // idempotent rerun

        await activeSql`
            UPDATE plans SET razorpay_plan_id = 'plan_rzp_starter_1' WHERE code = 'starter'
        `;

        setEmailProviderForTests(async (msg) => {
            sentEmails.push(msg);
            return { sent: true, provider: 'fake-test', providerMessageId: `msg-${sentEmails.length}` };
        });

        setRazorpayTransportForTests({
            async createSubscription({ cafeSlug }) {
                return {
                    id: `sub_${cafeSlug.toLowerCase()}`,
                    customerId: `cust_${cafeSlug.toLowerCase()}`,
                    shortUrl: `https://rzp.io/i/${cafeSlug}`,
                };
            },
            async cancelSubscription({ subscriptionId }) {
                return { id: subscriptionId, status: 'active', cancelAtPeriodEnd: true };
            },
        });

        const loginRes = await loginRoute(
            makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'LEGACY1', password: 'LegacyOwnerPass123!' },
            })
        );
        expect(loginRes.status).toBe(200);
        legacyOwnerToken = extractCookieToken(loginRes);
    }, 30_000);

    afterEach(() => {
        delete process.env.SIGNUP_ENABLED;
        delete process.env.BILLING_ENABLED;
        delete process.env.RAZORPAY_WEBHOOK_SECRET;
        delete process.env.CAPTCHA_SECRET_KEY;
        delete process.env.CAPTCHA_VERIFY_URL;
        sentEmails = [];
    });

    afterAll(async () => {
        setEmailProviderForTests(null);
        setRazorpayTransportForTests(null);
        await pg?.close();
    });

    it('flags OFF by default preserve legacy login, writes, and customer ordering identically', async () => {
        const statusRes = await signupStatusRoute();
        const statusData = await statusRes.json();
        expect(statusData.signupEnabled).toBe(false);

        const blockedSignup = await signupRoute(
            makeReq('http://localhost:3000/api/auth/signup', {
                body: {
                    cafeName: 'Blocked Signup',
                    ownerName: 'A',
                    email: 'a@example.com',
                    phone: '+919999999999',
                    password: 'LongSafePassword123',
                    acceptTerms: true,
                },
            })
        );
        expect(blockedSignup.status).toBe(403);

        const catRes = await createCategory(
            makeReq('http://localhost:3000/api/categories', {
                token: legacyOwnerToken,
                body: { name: 'Snacks' },
            })
        );
        expect(catRes.status).toBe(201);

        const orderRes = await placeCustomerOrder(
            makeReq('http://localhost:3000/api/orders', {
                body: {
                    cafeId: 'LEGACY1',
                    tableId: 'table-leg-1',
                    customerName: 'Test Guest',
                    paymentMethod: 'counter',
                    items: [{ itemId: 'item-leg-1', quantity: 1 }],
                },
            })
        );
        expect(orderRes.status).toBe(201);
    });

    it('self-serve signup creates collision-safe slugs, 14-day trial, ToS acceptance, and billing lifecycle works end-to-end', async () => {
        process.env.SIGNUP_ENABLED = 'true';
        process.env.BILLING_ENABLED = 'true';
        process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;

        const firstSignup = await signupRoute(
            makeReq('http://localhost:3000/api/auth/signup', {
                body: {
                    cafeName: 'Brew & Bites',
                    ownerName: 'Aarav',
                    email: 'aarav@brewandbites.in',
                    phone: '+91 9811111111',
                    password: 'StrongPassphraseForCafe1',
                    acceptTerms: true,
                },
            })
        );
        expect(firstSignup.status).toBe(201);
        const firstData = await firstSignup.json();
        expect(firstData.cafe.slug).toBe('BREW-BITES');
        expect(firstData.verificationRequired).toBe(true);
        const subInitRows = await activeSql`
            SELECT status, trial_ends_at FROM subscriptions WHERE cafe_slug = 'BREW-BITES'
        `;
        expect(subInitRows.length).toBe(1);
        expect(subInitRows[0].status).toBe('trialing');
        expect(subInitRows[0].trial_ends_at).toBeTruthy();
        const ownerToken = extractCookieToken(firstSignup);
        expect(ownerToken).toBeTruthy();
        expect(sentEmails.length).toBe(1);
        expect(sentEmails[0].template).toBe('welcome_and_verify');
        const codeMatch = String(sentEmails[0].text || '').match(/\b(\d{6})\b/);
        expect(codeMatch).toBeTruthy();

        // While email is unverified, admin features beyond /me and email verification are blocked (403)
        const unverifiedMe = await meRoute(
            makeReq('http://localhost:3000/api/auth/me', { method: 'GET', token: ownerToken })
        );
        expect(unverifiedMe.status).toBe(200);
        expect((await unverifiedMe.json()).user.emailVerificationRequired).toBe(true);

        const unverifiedCat = await createCategory(
            makeReq('http://localhost:3000/api/categories', {
                token: ownerToken,
                body: { name: 'Blocked Before Verify' },
            })
        );
        expect(unverifiedCat.status).toBe(403);
        expect((await unverifiedCat.json()).emailVerificationRequired).toBe(true);

        const unverifiedOrdersRead = await listOrders(
            makeReq('http://localhost:3000/api/orders/BREW-BITES', { method: 'GET', token: ownerToken }),
            { params: Promise.resolve({ cafeId: 'BREW-BITES' }) }
        );
        expect(unverifiedOrdersRead.status).toBe(403);

        const verifyEmailRes = await verifyContactCodeRoute(
            makeReq('http://localhost:3000/api/cafe/contact/verify-code', {
                token: ownerToken,
                body: { code: codeMatch[1] },
            })
        );
        expect(verifyEmailRes.status).toBe(200);

        // Collision-safe second signup with the exact same cafe name
        const secondSignup = await signupRoute(
            makeReq('http://localhost:3000/api/auth/signup', {
                ip: '203.0.113.56',
                body: {
                    cafeName: 'Brew & Bites',
                    ownerName: 'Riya',
                    email: 'riya@brewandbites.in',
                    phone: '+91 9822222222',
                    password: 'StrongPassphraseForCafe2',
                    acceptTerms: true,
                },
            })
        );
        expect(secondSignup.status).toBe(201);
        const secondData = await secondSignup.json();
        expect(secondData.cafe.slug).not.toBe('BREW-BITES');
        expect(secondData.cafe.slug.startsWith('BREW-BITES-')).toBe(true);

        // Verify Terms & Privacy acceptances stored
        const tosRows = await activeSql`
            SELECT cafe_slug, document, version FROM tos_acceptances WHERE cafe_slug = 'BREW-BITES'
        `;
        expect(tosRows.map((r) => r.document).sort()).toEqual(['privacy', 'terms']);

        // Add table + menu item while trialing
        await activeSql`
            INSERT INTO cafe_tables (id, table_number, cafe_id, qr_code_data)
            VALUES ('table-brew-1', '1', 'BREW-BITES', 'qr')
        `;
        const catRes = await createCategory(
            makeReq('http://localhost:3000/api/categories', {
                token: ownerToken,
                body: { name: 'Coffee' },
            })
        );
        expect(catRes.status).toBe(201);
        const catJson = await catRes.json();
        await activeSql`
            INSERT INTO menu_items (id, name, price, category_id, cafe_id, is_available)
            VALUES ('item-brew-1', 'Cold Coffee', 120, ${catJson.id}, 'BREW-BITES', true)
        `;

        // Expire trial without payment -> admin becomes read-only (402), customer orders blocked (403), reads & export allowed
        await activeSql`
            UPDATE subscriptions
            SET trial_ends_at = NOW() - INTERVAL '2 days'
            WHERE cafe_slug = 'BREW-BITES'
        `;

        const blockedCat = await createCategory(
            makeReq('http://localhost:3000/api/categories', {
                token: ownerToken,
                body: { name: 'Blocked' },
            })
        );
        expect(blockedCat.status).toBe(402);

        const blockedOrder = await placeCustomerOrder(
            makeReq('http://localhost:3000/api/orders', {
                body: {
                    cafeId: 'BREW-BITES',
                    tableId: 'table-brew-1',
                    customerName: 'Guest',
                    paymentMethod: 'counter',
                    items: [{ itemId: 'item-brew-1', quantity: 1 }],
                },
            })
        );
        expect(blockedOrder.status).toBe(403);
        const blockedOrderJson = await blockedOrder.json();
        expect(blockedOrderJson.message).toBe('This cafe is temporarily unable to take online orders');

        const ordersRead = await listOrders(
            makeReq('http://localhost:3000/api/orders/BREW-BITES', { method: 'GET', token: ownerToken }),
            { params: Promise.resolve({ cafeId: 'BREW-BITES' }) }
        );
        expect(ordersRead.status).toBe(200);

        const exportRes = await exportCafeRoute(
            makeReq('http://localhost:3000/api/cafe/export', { method: 'GET', token: ownerToken })
        );
        expect(exportRes.status).toBe(200);

        // Grandfathered legacy cafe is NEVER locked out even when BILLING_ENABLED=true
        const legacyCat = await createCategory(
            makeReq('http://localhost:3000/api/categories', {
                token: legacyOwnerToken,
                body: { name: 'Legacy Dessert' },
            })
        );
        expect(legacyCat.status).toBe(201);

        // Subscribe to starter plan (creates subscription record referencing razorpay_subscription_id)
        const subRes = await subscribeRoute(
            makeReq('http://localhost:3000/api/billing/subscribe', {
                token: ownerToken,
                body: { planCode: 'starter' },
            })
        );
        expect(subRes.status).toBe(200);

        // Webhook signature failure -> 401
        const badBody = JSON.stringify({ event: 'subscription.activated', created_at: Math.floor(Date.now() / 1000) });
        const badSigRes = await webhookRoute(
            makeReq('http://localhost:3000/api/billing/webhook', {
                body: badBody,
                headers: { 'content-type': 'application/json', 'x-razorpay-signature': '0000' },
            })
        );
        expect(badSigRes.status).toBe(401);

        // Stale webhook (> 24h old) -> 400
        const staleBody = JSON.stringify({
            event: 'subscription.activated',
            created_at: Math.floor(Date.now() / 1000) - 90_000,
        });
        const staleRes = await webhookRoute(
            makeReq('http://localhost:3000/api/billing/webhook', {
                body: staleBody,
                headers: {
                    'content-type': 'application/json',
                    'x-razorpay-signature': signWebhook(staleBody, WEBHOOK_SECRET),
                },
            })
        );
        expect(staleRes.status).toBe(400);

        // Valid activation webhook reactivates subscription automatically
        const nowSec = Math.floor(Date.now() / 1000);
        const activeBody = JSON.stringify({
            event: 'subscription.activated',
            created_at: nowSec,
            payload: {
                subscription: {
                    entity: {
                        id: 'sub_brew-bites',
                        customer_id: 'cust_brew-bites',
                        current_end: nowSec + 30 * 86400,
                        notes: { cafe_slug: 'BREW-BITES' },
                    },
                },
            },
        });
        const activeSig = signWebhook(activeBody, WEBHOOK_SECRET);
        const activeRes = await webhookRoute(
            makeReq('http://localhost:3000/api/billing/webhook', {
                body: activeBody,
                headers: {
                    'content-type': 'application/json',
                    'x-razorpay-signature': activeSig,
                    'x-razorpay-event-id': 'evt_activate_1',
                },
            })
        );
        expect(activeRes.status).toBe(200);
        const activeJson = await activeRes.json();
        expect(activeJson.status).toBe('active');

        // Replay same event id -> deduplicated
        const replayRes = await webhookRoute(
            makeReq('http://localhost:3000/api/billing/webhook', {
                body: activeBody,
                headers: {
                    'content-type': 'application/json',
                    'x-razorpay-signature': activeSig,
                    'x-razorpay-event-id': 'evt_activate_1',
                },
            })
        );
        expect(replayRes.status).toBe(200);
        expect((await replayRes.json()).deduplicated).toBe(true);

        // Out-of-order older halted webhook is ignored (does NOT re-suspend)
        const olderHaltedBody = JSON.stringify({
            event: 'subscription.halted',
            created_at: nowSec - 600,
            payload: {
                subscription: {
                    entity: {
                        id: 'sub_brew-bites',
                        notes: { cafe_slug: 'BREW-BITES' },
                    },
                },
            },
        });
        const olderRes = await webhookRoute(
            makeReq('http://localhost:3000/api/billing/webhook', {
                body: olderHaltedBody,
                headers: {
                    'content-type': 'application/json',
                    'x-razorpay-signature': signWebhook(olderHaltedBody, WEBHOOK_SECRET),
                    'x-razorpay-event-id': 'evt_old_halt_1',
                },
            })
        );
        expect(olderRes.status).toBe(200);
        expect((await olderRes.json()).outOfOrderIgnored).toBe(true);

        // Cafe is active again -> admin writes and customer orders both succeed
        const restoredOrder = await placeCustomerOrder(
            makeReq('http://localhost:3000/api/orders', {
                body: {
                    cafeId: 'BREW-BITES',
                    tableId: 'table-brew-1',
                    customerName: 'Guest 2',
                    paymentMethod: 'counter',
                    orderCode: deriveDailyOrderCode('BREW-BITES'),
                    items: [{ itemId: 'item-brew-1', quantity: 1 }],
                },
            })
        );
        expect(restoredOrder.status).toBe(201);

        // Billing status + cancel at period end
        const bStatusRes = await billingStatus(
            makeReq('http://localhost:3000/api/billing/status', { method: 'GET', token: ownerToken })
        );
        expect(bStatusRes.status).toBe(200);
        const bStatusJson = await bStatusRes.json();
        expect(bStatusJson.entitlement.effectiveStatus).toBe('active');

        const cancelRes = await cancelBillingRoute(
            makeReq('http://localhost:3000/api/billing/cancel', { token: ownerToken, body: {} })
        );
        expect(cancelRes.status).toBe(200);

        // Staff role cannot access owner billing APIs (403)
        await activeSql`
            INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, is_active, token_version)
            VALUES ('staff-brew-1', 'BREW-BITES', 'Staff', 'staff1', ${bcrypt.hashSync('StaffPassword123!', 4)}, 'staff', true, 1)
        `;
        const staffLogin = await loginRoute(
            makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'BREW-BITES', username: 'staff1', password: 'StaffPassword123!' },
            })
        );
        const staffToken = extractCookieToken(staffLogin);
        const staffBilling = await billingStatus(
            makeReq('http://localhost:3000/api/billing/status', { method: 'GET', token: staffToken })
        );
        expect(staffBilling.status).toBe(403);
    });

    it('prevents trial abuse (duplicate email/phone), fails closed on CAPTCHA misconfig, and rolls back failed transactions atomically', async () => {
        process.env.SIGNUP_ENABLED = 'true';
        process.env.BILLING_ENABLED = 'true';
        process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;

        // 1) CAPTCHA fail-closed when CAPTCHA_SECRET_KEY is set without valid CAPTCHA_VERIFY_URL
        process.env.CAPTCHA_SECRET_KEY = 'secret-configured-without-url';
        const missingUrlRes = await signupRoute(
            makeReq('http://localhost:3000/api/auth/signup', {
                ip: '203.0.113.71',
                body: {
                    cafeName: 'Captcha Misconfig 1',
                    ownerName: 'Test',
                    email: 'cap1@example.com',
                    phone: '+91 9877777701',
                    password: 'StrongPassphraseForCafe9',
                    acceptTerms: true,
                    captchaToken: 'dummy-token',
                },
            })
        );
        expect(missingUrlRes.status).toBe(503);

        process.env.CAPTCHA_VERIFY_URL = 'ftp://invalid-scheme.example.com/verify';
        const badUrlRes = await signupRoute(
            makeReq('http://localhost:3000/api/auth/signup', {
                ip: '203.0.113.72',
                body: {
                    cafeName: 'Captcha Misconfig 2',
                    ownerName: 'Test',
                    email: 'cap2@example.com',
                    phone: '+91 9877777702',
                    password: 'StrongPassphraseForCafe9',
                    acceptTerms: true,
                    captchaToken: 'dummy-token',
                },
            })
        );
        expect(badUrlRes.status).toBe(503);
        delete process.env.CAPTCHA_SECRET_KEY;
        delete process.env.CAPTCHA_VERIFY_URL;

        // 2) Duplicate email / formatted duplicate phone blocked (409)
        const dupEmailRes = await signupRoute(
            makeReq('http://localhost:3000/api/auth/signup', {
                ip: '203.0.113.73',
                body: {
                    cafeName: 'Trial Farmer Email',
                    ownerName: 'Aarav Clone',
                    email: 'aarav@brewandbites.in',
                    phone: '+91 9833333333',
                    password: 'StrongPassphraseForCafe9',
                    acceptTerms: true,
                },
            })
        );
        expect(dupEmailRes.status).toBe(409);

        const dupPhoneRes = await signupRoute(
            makeReq('http://localhost:3000/api/auth/signup', {
                ip: '203.0.113.74',
                body: {
                    cafeName: 'Trial Farmer Phone',
                    ownerName: 'Phone Clone',
                    email: 'phoneclone@example.com',
                    phone: '09811111111',
                    password: 'StrongPassphraseForCafe9',
                    acceptTerms: true,
                },
            })
        );
        expect(dupPhoneRes.status).toBe(409);

        // 3) Signup mid-transaction failure rolls back cafes, cafe_users, subscriptions, tos_acceptances, and trial_claims
        const origPgQuery = pg.query.bind(pg);
        pg.query = async (text, params) => {
            if (typeof text === 'string' && text.includes('INSERT INTO tos_acceptances')) {
                throw new Error('Simulated mid-signup DB failure');
            }
            return origPgQuery(text, params);
        };
        let failedSignupRes;
        try {
            failedSignupRes = await signupRoute(
                makeReq('http://localhost:3000/api/auth/signup', {
                    ip: '203.0.113.75',
                    body: {
                        cafeName: 'MidFail Cafe',
                        ownerName: 'MidFail Owner',
                        email: 'midfail@example.com',
                        phone: '+91 9866666666',
                        password: 'StrongPassphraseForCafe9',
                        acceptTerms: true,
                    },
                })
            );
        } finally {
            pg.query = origPgQuery;
        }
        expect(failedSignupRes.status).toBe(500);

        const rolledBackCafes = await activeSql`SELECT id FROM cafes WHERE name = 'MidFail Cafe'`;
        const rolledBackUsers = await activeSql`SELECT id FROM cafe_users WHERE email = 'midfail@example.com'`;
        const rolledBackSubs = await activeSql`SELECT id FROM subscriptions WHERE cafe_slug = 'MIDFAIL-CAFE'`;
        const rolledBackClaims = await activeSql`SELECT id FROM trial_claims WHERE email_normalized = 'midfail@example.com'`;
        expect(rolledBackCafes.length).toBe(0);
        expect(rolledBackUsers.length).toBe(0);
        expect(rolledBackSubs.length).toBe(0);
        expect(rolledBackClaims.length).toBe(0);

        // 4) Billing webhook failure AFTER inserting billing_events rolls back so retry succeeds
        const retrySec = Math.floor(Date.now() / 1000) + 10;
        const retryBody = JSON.stringify({
            event: 'subscription.pending',
            created_at: retrySec,
            payload: {
                subscription: {
                    entity: {
                        id: 'sub_brew-bites',
                        notes: { cafe_slug: 'BREW-BITES' },
                    },
                },
            },
        });
        const retrySig = signWebhook(retryBody, WEBHOOK_SECRET);

        pg.query = async (text, params) => {
            if (typeof text === 'string' && text.includes('UPDATE subscriptions')) {
                throw new Error('Simulated failure after billing_events insert');
            }
            return origPgQuery(text, params);
        };
        let failWebhookRes;
        try {
            failWebhookRes = await webhookRoute(
                makeReq('http://localhost:3000/api/billing/webhook', {
                    body: retryBody,
                    headers: {
                        'content-type': 'application/json',
                        'x-razorpay-signature': retrySig,
                        'x-razorpay-event-id': 'evt_tx_fail_1',
                    },
                })
            );
        } finally {
            pg.query = origPgQuery;
        }
        expect(failWebhookRes.status).toBe(500);

        // Prove billing_events was rolled back and NOT recorded
        const unrecordedEvents = await activeSql`
            SELECT id FROM billing_events WHERE provider_event_id = 'evt_tx_fail_1'
        `;
        expect(unrecordedEvents.length).toBe(0);

        // Razorpay retries same event ID -> now succeeds cleanly and applies past_due status
        const retrySuccessRes = await webhookRoute(
            makeReq('http://localhost:3000/api/billing/webhook', {
                body: retryBody,
                headers: {
                    'content-type': 'application/json',
                    'x-razorpay-signature': retrySig,
                    'x-razorpay-event-id': 'evt_tx_fail_1',
                },
            })
        );
        expect(retrySuccessRes.status).toBe(200);
        const retryJson = await retrySuccessRes.json();
        expect(retryJson.deduplicated).toBeUndefined();
        expect(retryJson.status).toBe('past_due');

        const recordedEvents = await activeSql`
            SELECT id FROM billing_events WHERE provider_event_id = 'evt_tx_fail_1'
        `;
        expect(recordedEvents.length).toBe(1);
    });
});
