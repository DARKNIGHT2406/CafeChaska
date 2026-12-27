import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

const { POST: createOrder } = await import('@/app/api/orders/route.js');
const { POST: claimPayment } = await import('@/app/api/orders/public/[orderId]/claim-payment/route.js');

const migrationsDir = path.resolve(process.cwd(), 'migrations');

function makeRequest(url, { body, ip = '198.51.100.77', orderToken } = {}) {
    const headers = new Headers({
        origin: 'http://localhost:3000',
        'content-type': 'application/json',
        'x-vercel-forwarded-for': ip,
    });
    if (orderToken) headers.set('x-order-token', orderToken);
    return new Request(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
    });
}

function makeUtr(seq) {
    return String(510000000000 + seq).padStart(12, '0');
}

describe('Shared cafe WiFi rate limits (order-create-ip & utr-claim-ip) on PGlite', () => {
    let pg;

    beforeAll(async () => {
        const handle = await createInMemoryPostgres();
        pg = handle.pg;
        activeSql = handle.sql;

        const files = fs
            .readdirSync(migrationsDir)
            .filter((f) => f.endsWith('.sql') && !f.includes('foreign_keys'))
            .sort();

        for (const file of files) {
            const content = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
            for (const stmt of splitSqlStatements(content)) {
                await pg.exec(stmt);
            }
        }

        const dummyHash = '$2a$12$dummyhashvalue1234567890123456789012345678901234567890';
        for (const cafe of [
            { slug: 'CAFE_WIFI_A', name: 'Cafe WiFi A', upi: 'cafewifia@okaxis' },
            { slug: 'CAFE_WIFI_B', name: 'Cafe WiFi B', upi: 'cafewifib@okaxis' },
        ]) {
            await pg.query(
                `INSERT INTO cafes (id, slug, name, password, theme, upi_id, upi_payee_name, order_code_enabled)
                 VALUES ($1, $2, $3, $4, 'japandi', $5, $3, false)`,
                [crypto.randomUUID(), cafe.slug, cafe.name, dummyHash, cafe.upi]
            );
            await pg.query(
                `INSERT INTO categories (id, name, cafe_id) VALUES ($1, 'Coffee', $2)`,
                [`cat-${cafe.slug}`, cafe.slug]
            );
            await pg.query(
                `INSERT INTO menu_items (id, name, price, category_id, cafe_id, is_available)
                 VALUES ($1, 'Filter Coffee', 50, $2, $3, true)`,
                [`item-${cafe.slug}`, `cat-${cafe.slug}`, cafe.slug]
            );

            for (let t = 1; t <= 8; t++) {
                await pg.query(
                    `INSERT INTO cafe_tables (id, cafe_id, table_number, qr_code_data) VALUES ($1, $2, $3, 'qr')`,
                    [`tbl-${cafe.slug}-${t}`, cafe.slug, `T${t}`]
                );
            }
        }
    });

    beforeEach(async () => {
        await pg.exec('DELETE FROM rate_limits');
        await pg.exec('DELETE FROM payment_audit_logs');
        await pg.exec('DELETE FROM orders');
    });

    afterAll(async () => {
        await pg?.close();
    });

    it('allows 100 shared-WiFi customers to order and submit UTRs, blocks 151st with 429, isolates per cafe, and keeps table limit at 30', async () => {
        const sharedIp = '198.51.100.77';
        const createdOrders = [];

        // 100 customers spread across 6 tables (< 30 per table) on the same WiFi IP
        for (let i = 1; i <= 100; i++) {
            const tableNum = ((i - 1) % 6) + 1;
            const res = await createOrder(
                makeRequest('http://localhost:3000/api/orders', {
                    ip: sharedIp,
                    body: {
                        cafeId: 'CAFE_WIFI_A',
                        tableId: `tbl-CAFE_WIFI_A-${tableNum}`,
                        paymentMethod: 'upi',
                        items: [{ itemId: 'item-CAFE_WIFI_A', quantity: 1 }],
                    },
                })
            );
            expect(res.status).toBe(201);
            const data = await res.json();
            createdOrders.push({ id: data.id, token: data.paymentToken });
        }

        // All 100 customers submit UTRs from the same WiFi IP
        for (let i = 0; i < createdOrders.length; i++) {
            const { id, token } = createdOrders[i];
            const res = await claimPayment(
                makeRequest(`http://localhost:3000/api/orders/public/${id}/claim-payment`, {
                    ip: sharedIp,
                    orderToken: token,
                    body: { utr: makeUtr(i + 1) },
                }),
                { params: Promise.resolve({ orderId: id }) }
            );
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.order.paymentStatus).toBe('claimed');
        }

        // Push up to 150 orders (across tables 7 and 8) and 150 UTR claims
        for (let i = 101; i <= 150; i++) {
            const tableNum = i <= 125 ? 7 : 8;
            const orderRes = await createOrder(
                makeRequest('http://localhost:3000/api/orders', {
                    ip: sharedIp,
                    body: {
                        cafeId: 'CAFE_WIFI_A',
                        tableId: `tbl-CAFE_WIFI_A-${tableNum}`,
                        paymentMethod: 'upi',
                        items: [{ itemId: 'item-CAFE_WIFI_A', quantity: 1 }],
                    },
                })
            );
            expect(orderRes.status).toBe(201);
            const orderData = await orderRes.json();

            const claimRes = await claimPayment(
                makeRequest(`http://localhost:3000/api/orders/public/${orderData.id}/claim-payment`, {
                    ip: sharedIp,
                    orderToken: orderData.paymentToken,
                    body: { utr: makeUtr(i) },
                }),
                { params: Promise.resolve({ orderId: orderData.id }) }
            );
            expect(claimRes.status).toBe(200);
        }

        // 151st order from the same IP for CAFE_WIFI_A must hit 429
        const res151Order = await createOrder(
            makeRequest('http://localhost:3000/api/orders', {
                ip: sharedIp,
                body: {
                    cafeId: 'CAFE_WIFI_A',
                    tableId: 'tbl-CAFE_WIFI_A-8',
                    paymentMethod: 'upi',
                    items: [{ itemId: 'item-CAFE_WIFI_A', quantity: 1 }],
                },
            })
        );
        expect(res151Order.status).toBe(429);

        // Create a 151st order from another IP so we can verify 151st UTR claim on sharedIp hits 429
        const extraOrderRes = await createOrder(
            makeRequest('http://localhost:3000/api/orders', {
                ip: '198.51.100.88',
                body: {
                    cafeId: 'CAFE_WIFI_A',
                    tableId: 'tbl-CAFE_WIFI_A-8',
                    paymentMethod: 'upi',
                    items: [{ itemId: 'item-CAFE_WIFI_A', quantity: 1 }],
                },
            })
        );
        expect(extraOrderRes.status).toBe(201);
        const extraOrder = await extraOrderRes.json();

        // Attempt with spoofed client cafeId pointing at CAFE_WIFI_B must STILL derive cafe_id from orderRow -> 429!
        const res151Claim = await claimPayment(
            makeRequest(`http://localhost:3000/api/orders/public/${extraOrder.id}/claim-payment`, {
                ip: sharedIp,
                orderToken: extraOrder.paymentToken,
                body: { utr: makeUtr(151), cafeId: 'CAFE_WIFI_B' },
            }),
            { params: Promise.resolve({ orderId: extraOrder.id }) }
        );
        expect(res151Claim.status).toBe(429);

        // Cafe B on the EXACT same sharedIp is completely unaffected by Cafe A's exhaustion
        const cafeBOrderRes = await createOrder(
            makeRequest('http://localhost:3000/api/orders', {
                ip: sharedIp,
                body: {
                    cafeId: 'CAFE_WIFI_B',
                    tableId: 'tbl-CAFE_WIFI_B-1',
                    paymentMethod: 'upi',
                    items: [{ itemId: 'item-CAFE_WIFI_B', quantity: 1 }],
                },
            })
        );
        expect(cafeBOrderRes.status).toBe(201);
        const cafeBOrder = await cafeBOrderRes.json();

        const cafeBClaimRes = await claimPayment(
            makeRequest(`http://localhost:3000/api/orders/public/${cafeBOrder.id}/claim-payment`, {
                ip: sharedIp,
                orderToken: cafeBOrder.paymentToken,
                body: { utr: makeUtr(9001) },
            }),
            { params: Promise.resolve({ orderId: cafeBOrder.id }) }
        );
        expect(cafeBClaimRes.status).toBe(200);

        // Single table limit remains 30 per 5 min (verify on Cafe B table 2 with fresh IP)
        for (let i = 1; i <= 30; i++) {
            const r = await createOrder(
                makeRequest('http://localhost:3000/api/orders', {
                    ip: '198.51.100.99',
                    body: {
                        cafeId: 'CAFE_WIFI_B',
                        tableId: 'tbl-CAFE_WIFI_B-2',
                        paymentMethod: 'counter',
                        items: [{ itemId: 'item-CAFE_WIFI_B', quantity: 1 }],
                    },
                })
            );
            expect(r.status).toBe(201);
        }
        const table31Res = await createOrder(
            makeRequest('http://localhost:3000/api/orders', {
                ip: '198.51.100.99',
                body: {
                    cafeId: 'CAFE_WIFI_B',
                    tableId: 'tbl-CAFE_WIFI_B-2',
                    paymentMethod: 'counter',
                    items: [{ itemId: 'item-CAFE_WIFI_B', quantity: 1 }],
                },
            })
        );
        expect(table31Res.status).toBe(429);
    }, 60000);

    it('still triggers IP rate limit on repeated invalid tokens and non-existent order IDs, and keeps utr-claim-order at 10', async () => {
        const attackerIp = '203.0.113.55';
        const legitimateOrderRes = await createOrder(
            makeRequest('http://localhost:3000/api/orders', {
                ip: '203.0.113.10',
                body: {
                    cafeId: 'CAFE_WIFI_A',
                    tableId: 'tbl-CAFE_WIFI_A-1',
                    paymentMethod: 'upi',
                    items: [{ itemId: 'item-CAFE_WIFI_A', quantity: 1 }],
                },
            })
        );
        expect(legitimateOrderRes.status).toBe(201);
        const legitimateOrder = await legitimateOrderRes.json();

        // Wrong token on a single order hits utr-claim-order (10) on attempt 11
        for (let i = 1; i <= 10; i++) {
            const badTokenRes = await claimPayment(
                makeRequest(`http://localhost:3000/api/orders/public/${legitimateOrder.id}/claim-payment`, {
                    ip: '203.0.113.11',
                    orderToken: 'wrong-token-value',
                    body: { utr: makeUtr(500 + i) },
                }),
                { params: Promise.resolve({ orderId: legitimateOrder.id }) }
            );
            expect(badTokenRes.status).toBe(403);
        }
        const order11Res = await claimPayment(
            makeRequest(`http://localhost:3000/api/orders/public/${legitimateOrder.id}/claim-payment`, {
                ip: '203.0.113.12',
                orderToken: legitimateOrder.paymentToken,
                body: { utr: makeUtr(599) },
            }),
            { params: Promise.resolve({ orderId: legitimateOrder.id }) }
        );
        expect(order11Res.status).toBe(429);

        // Wrong-token attempts from attackerIp across multiple orders also count toward the IP invalid limit
        let orderForBadTokens = [];
        for (let o = 0; o < 2; o++) {
            const r = await createOrder(
                makeRequest('http://localhost:3000/api/orders', {
                    ip: '203.0.113.10',
                    body: {
                        cafeId: 'CAFE_WIFI_A',
                        tableId: 'tbl-CAFE_WIFI_A-1',
                        paymentMethod: 'upi',
                        items: [{ itemId: 'item-CAFE_WIFI_A', quantity: 1 }],
                    },
                })
            );
            expect(r.status).toBe(201);
            orderForBadTokens.push(await r.json());
        }

        // 15 invalid-token (403) attempts + 10 non-existent orderId (404) attempts = 25 invalid attempts from attackerIp
        for (let i = 1; i <= 15; i++) {
            const target = i <= 10 ? orderForBadTokens[0] : orderForBadTokens[1];
            const res = await claimPayment(
                makeRequest(`http://localhost:3000/api/orders/public/${target.id}/claim-payment`, {
                    ip: attackerIp,
                    orderToken: 'bad-token-attempt',
                    body: { utr: makeUtr(600 + i) },
                }),
                { params: Promise.resolve({ orderId: target.id }) }
            );
            expect(res.status).toBe(403);
        }

        for (let i = 16; i <= 25; i++) {
            const bogusId = crypto.randomUUID();
            const res = await claimPayment(
                makeRequest(`http://localhost:3000/api/orders/public/${bogusId}/claim-payment`, {
                    ip: attackerIp,
                    orderToken: 'some-bogus-token',
                    body: { utr: makeUtr(600 + i) },
                }),
                { params: Promise.resolve({ orderId: bogusId }) }
            );
            expect(res.status).toBe(404);
        }

        // 26th attempt (even with a valid order & token!) from attackerIp is blocked with 429
        const blocked26 = await claimPayment(
            makeRequest(`http://localhost:3000/api/orders/public/${orderForBadTokens[1].id}/claim-payment`, {
                ip: attackerIp,
                orderToken: orderForBadTokens[1].paymentToken,
                body: { utr: makeUtr(699) },
            }),
            { params: Promise.resolve({ orderId: orderForBadTokens[1].id }) }
        );
        expect(blocked26.status).toBe(429);
    }, 30000);
});
