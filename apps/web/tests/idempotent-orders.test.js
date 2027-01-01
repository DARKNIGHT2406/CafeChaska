import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { createMockDbState, createMockSql, seedTestCafe, buildRealDbModuleExports } from './helpers/mockDb.js';
import { createInMemoryPostgres } from './helpers/pgliteAdapter.js';
import { splitSqlStatements } from '../scripts/migrate.mjs';

let dbState;
let mockSql;
let useRealPg = false;
let pgSql;

vi.mock('@/lib/db', () => buildRealDbModuleExports(() => (useRealPg ? pgSql : mockSql)));

const { hashOrderToken } = await import('@/lib/paymentAudit.js');
const { POST: createOrder } = await import('@/app/api/orders/route.js');
const { GET: getPublicOrder } = await import('@/app/api/orders/public/[orderId]/route.js');

describe('3.1 DB-backed idempotent orders & HMAC order tokens', () => {
    beforeEach(() => {
        dbState = createMockDbState();
        mockSql = createMockSql(dbState);
        seedTestCafe(dbState, { slug: 'CAFE001', upiId: 'cafe1@okaxis' });
        dbState.menuItems.push({
            id: 'item-1',
            name: 'Cold Coffee',
            price: 120,
            category_id: 'cat-1',
            cafe_id: 'CAFE001',
            is_available: true,
        });
        dbState.tables.push(
            { id: 'tbl-1', table_number: 'T1', cafe_id: 'CAFE001' },
            { id: 'tbl-2', table_number: 'T2', cafe_id: 'CAFE001' }
        );
    });

    it('creates strictly one order row for two concurrent identical requests and returns matching valid paymentToken', async () => {
        const makeReq = () =>
            new Request('http://localhost:3000/api/orders', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.90' },
                body: JSON.stringify({
                    cafeId: 'CAFE001',
                    tableId: 'tbl-1',
                    paymentMethod: 'upi',
                    idempotencyKey: 'concurrent-key-abc',
                    items: [{ itemId: 'item-1', quantity: 2 }],
                }),
            });

        const [res1, res2] = await Promise.all([createOrder(makeReq()), createOrder(makeReq())]);
        expect(res1.status).toBe(201);
        expect([200, 201]).toContain(res2.status);

        const body1 = await res1.json();
        const body2 = await res2.json();

        expect(dbState.orders).toHaveLength(1);
        expect(body1.id).toBe(body2.id);
        expect(body1.paymentToken).toBeTruthy();
        expect(body2.paymentToken).toBe(body1.paymentToken);
        expect(body2.upi?.upiUri).toBeTruthy();

        // Returned token works against public status endpoint
        const statusRes = await getPublicOrder(
            new Request(`http://localhost:3000/api/orders/public/${body2.id}`, {
                headers: { 'x-order-token': body2.paymentToken },
            }),
            { params: Promise.resolve({ orderId: body2.id }) }
        );
        expect(statusRes.status).toBe(200);
    });

    it('continues to verify legacy random payment tokens stored only as SHA-256 hashes', async () => {
        const legacyRandomToken = crypto.randomBytes(24).toString('base64url');
        dbState.orders.push({
            id: 'legacy-order-1',
            cafe_id: 'CAFE001',
            table_id: 'tbl-1',
            table_number: 'T1',
            items: [{ itemId: 'item-1', name: 'Cold Coffee', price: 120, quantity: 1 }],
            total_amount: 120,
            payment_status: 'pending',
            payment_method: 'counter',
            payment_token_hash: hashOrderToken(legacyRandomToken),
            status: 'pending',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
        });

        const res = await getPublicOrder(
            new Request('http://localhost:3000/api/orders/public/legacy-order-1', {
                headers: { 'x-order-token': legacyRandomToken },
            }),
            { params: Promise.resolve({ orderId: 'legacy-order-1' }) }
        );
        expect(res.status).toBe(200);
    });

    it('rejects duplicate itemId cart lines exceeding 99, enforces 409 on payload mismatch, and omits paymentToken for weak or stale retries (PGlite)', async () => {
        const { pg, sql } = await createInMemoryPostgres();
        pgSql = sql;
        useRealPg = true;
        try {
            const migrationsDir = path.resolve(process.cwd(), 'migrations');
            for (const f of ['001_schema_and_indexes.sql', '003_cafe_users_and_roles.sql', '005_plans_subscriptions_and_onboarding.sql', '017_batch1_hardening.sql']) {
                for (const stmt of splitSqlStatements(fs.readFileSync(path.join(migrationsDir, f), 'utf8'))) {
                    await sql.query(stmt);
                }
            }
            const hash = bcrypt.hashSync('OrderPass1234!', 4);
            await sql`INSERT INTO cafes (id, slug, name, password, upi_id, token_version) VALUES ('c1', 'CAFE001', 'Cafe One', ${hash}, 'cafe1@okaxis', 1)`;
            await sql`INSERT INTO cafe_tables (id, table_number, cafe_id) VALUES ('tbl-1', 'T1', 'CAFE001')`;
            await sql`INSERT INTO categories (id, name, cafe_id) VALUES ('cat-1', 'Drinks', 'CAFE001')`;
            await sql`INSERT INTO menu_items (id, name, price, category_id, cafe_id, is_available) VALUES ('item-1', 'Cold Coffee', 120, 'cat-1', 'CAFE001', true)`;
            await sql`INSERT INTO menu_items (id, name, price, category_id, cafe_id, is_available) VALUES ('item-2', 'Masala Chai', 40, 'cat-1', 'CAFE001', true)`;

            // 1) Duplicate itemId exceeding MAX_ITEM_QUANTITY (99) rejected with 400
            const dupExceedRes = await createOrder(
                new Request('http://localhost:3000/api/orders', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.91' },
                    body: JSON.stringify({
                        cafeId: 'CAFE001',
                        tableId: 'tbl-1',
                        paymentMethod: 'counter',
                        items: [
                            { itemId: 'item-1', quantity: 60, notes: 'Less ice' },
                            { itemId: 'item-1', quantity: 40, notes: 'Extra sweet' },
                        ],
                    }),
                })
            );
            expect(dupExceedRes.status).toBe(400);

            // Distinct notes totaling <= 99 succeeds cleanly
            const dupOkRes = await createOrder(
                new Request('http://localhost:3000/api/orders', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.92' },
                    body: JSON.stringify({
                        cafeId: 'CAFE001',
                        tableId: 'tbl-1',
                        paymentMethod: 'counter',
                        items: [
                            { itemId: 'item-1', quantity: 2, notes: 'Less ice' },
                            { itemId: 'item-1', quantity: 3, notes: 'Extra sweet' },
                        ],
                    }),
                })
            );
            expect(dupOkRes.status).toBe(201);

            // 2) High-entropy key: matching retry returns paymentToken; mismatched payload returns 409; stale (>10m) omits paymentToken
            const strongKey = crypto.randomUUID();
            const firstRes = await createOrder(
                new Request('http://localhost:3000/api/orders', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.93' },
                    body: JSON.stringify({
                        cafeId: 'CAFE001',
                        tableId: 'tbl-1',
                        paymentMethod: 'upi',
                        customerName: 'Asha',
                        idempotencyKey: strongKey,
                        items: [{ itemId: 'item-1', quantity: 1 }],
                    }),
                })
            );
            expect(firstRes.status).toBe(201);
            const firstBody = await firstRes.json();
            expect(firstBody.paymentToken).toBeTruthy();

            const validRetry = await createOrder(
                new Request('http://localhost:3000/api/orders', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.93' },
                    body: JSON.stringify({
                        cafeId: 'CAFE001',
                        tableId: 'tbl-1',
                        paymentMethod: 'upi',
                        customerName: 'Asha',
                        idempotencyKey: strongKey,
                        items: [{ itemId: 'item-1', quantity: 1 }],
                    }),
                })
            );
            expect(validRetry.status).toBe(200);
            expect((await validRetry.json()).paymentToken).toBe(firstBody.paymentToken);

            const mismatchRetry = await createOrder(
                new Request('http://localhost:3000/api/orders', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.93' },
                    body: JSON.stringify({
                        cafeId: 'CAFE001',
                        tableId: 'tbl-1',
                        paymentMethod: 'upi',
                        customerName: 'Asha',
                        idempotencyKey: strongKey,
                        items: [{ itemId: 'item-2', quantity: 1 }],
                    }),
                })
            );
            expect(mismatchRetry.status).toBe(409);

            // Backdate created_at beyond 10-min retry window -> omits paymentToken
            await sql`UPDATE orders SET created_at = NOW() - INTERVAL '15 minutes' WHERE id = ${firstBody.id}`;
            const staleRetry = await createOrder(
                new Request('http://localhost:3000/api/orders', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.93' },
                    body: JSON.stringify({
                        cafeId: 'CAFE001',
                        tableId: 'tbl-1',
                        paymentMethod: 'upi',
                        customerName: 'Asha',
                        idempotencyKey: strongKey,
                        items: [{ itemId: 'item-1', quantity: 1 }],
                    }),
                })
            );
            expect(staleRetry.status).toBe(200);
            expect((await staleRetry.json()).paymentToken).toBeUndefined();

            // 3) Weak/short idempotencyKey never returns paymentToken on retry
            const weakRes = await createOrder(
                new Request('http://localhost:3000/api/orders', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.94' },
                    body: JSON.stringify({
                        cafeId: 'CAFE001',
                        tableId: 'tbl-1',
                        paymentMethod: 'upi',
                        idempotencyKey: 'short1',
                        items: [{ itemId: 'item-1', quantity: 1 }],
                    }),
                })
            );
            expect(weakRes.status).toBe(201);
            const weakRetry = await createOrder(
                new Request('http://localhost:3000/api/orders', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.94' },
                    body: JSON.stringify({
                        cafeId: 'CAFE001',
                        tableId: 'tbl-1',
                        paymentMethod: 'upi',
                        idempotencyKey: 'short1',
                        items: [{ itemId: 'item-1', quantity: 1 }],
                    }),
                })
            );
            expect(weakRetry.status).toBe(200);
            expect((await weakRetry.json()).paymentToken).toBeUndefined();
        } finally {
            useRealPg = false;
            await pg.close();
        }
    }, 30000);
});
