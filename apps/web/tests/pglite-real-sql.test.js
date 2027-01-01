import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { createInMemoryPostgres } from './helpers/pgliteAdapter.js';
import { splitSqlStatements } from '../scripts/migrate.mjs';
import { collectOrphanReport } from '../scripts/report-orphans.mjs';

let activeSql;

vi.mock('@/lib/db', async () => {
    const actual = await vi.importActual('@/lib/db');
    return {
        ...actual,
        getSql: () => activeSql,
        ensureSchema: async () => undefined,
    };
});

const { signCafeToken } = await import('@/lib/serverAuth.js');
const { deriveDailyOrderCode } = await import('@/lib/orderCode');
const { hashOrderToken } = await import('@/lib/paymentAudit.js');
const { selectUnemittedEvents, SSE_OVERLAP_LOOKBACK_SECONDS } = await import('@/lib/sseCursor');

const { POST: registerRoute } = await import('@/app/api/auth/register/route.js');
const { POST: loginRoute } = await import('@/app/api/auth/login/route.js');
const { POST: logoutRoute } = await import('@/app/api/auth/logout/route.js');
const { POST: createCategory } = await import('@/app/api/categories/route.js');
const { GET: listCategories, PUT: updateCategory, DELETE: deleteCategory } = await import('@/app/api/categories/[id]/route.js');
const { POST: createMenuItem } = await import('@/app/api/menu-items/route.js');
const { GET: listMenuItems, PUT: updateMenuItem, DELETE: deleteMenuItem } = await import('@/app/api/menu-items/[id]/route.js');
const { POST: bulkImportMenu } = await import('@/app/api/menu/bulk-import/route.js');
const { GET: listTables, POST: createTable, DELETE: deleteTable } = await import('@/app/api/tables/[id]/route.js');
const { GET: getPublicTable } = await import('@/app/api/tables/[id]/[tableId]/route.js');
const { POST: createOrder } = await import('@/app/api/orders/route.js');
const { GET: getPublicOrder } = await import('@/app/api/orders/public/[orderId]/route.js');
const { POST: claimPayment } = await import('@/app/api/orders/public/[orderId]/claim-payment/route.js');
const { GET: listOrders } = await import('@/app/api/orders/[cafeId]/route.js');
const { GET: streamOrders } = await import('@/app/api/orders/[cafeId]/stream/route.js');
const { PATCH: updateOrderStatus } = await import('@/app/api/orders/[cafeId]/[orderId]/status/route.js');
const { GET: getDashboard } = await import('@/app/api/dashboard/[cafeId]/route.js');
const { GET: getCafeSettings, PATCH: patchCafeSettings } = await import('@/app/api/cafe/settings/route.js');
const { GET: getCafeById, PATCH: patchCafeById } = await import('@/app/api/cafe/[cafeId]/route.js');
const { PATCH: patchCafeUpi } = await import('@/app/api/cafe/upi/route.js');
const { PATCH: patchCafePassword } = await import('@/app/api/cafe/password/route.js');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const sql001 = fs.readFileSync(path.join(migrationsDir, '001_schema_and_indexes.sql'), 'utf8');
const sql002 = fs.readFileSync(path.join(migrationsDir, '002_foreign_keys.sql'), 'utf8');
const sql017 = fs.readFileSync(path.join(migrationsDir, '017_batch1_hardening.sql'), 'utf8');

async function applySqlFile(sql, content) {
    for (const stmt of splitSqlStatements(content)) {
        await sql.query(stmt);
    }
}

function makeReq(url, { method = 'GET', token, body, headers = {} } = {}) {
    const reqHeaders = new Headers({
        origin: 'http://localhost:3000',
        ...headers,
    });
    if (token) reqHeaders.set('cookie', `token=${token}`);
    if (body !== undefined) reqHeaders.set('content-type', 'application/json');
    return new Request(url, {
        method,
        headers: reqHeaders,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
}

describe('PGlite real PostgreSQL migrations & full API SQL verification', () => {
    it('(a) applies 001 twice (idempotent) then 002 cleanly on an empty database', async () => {
        const { pg, sql } = await createInMemoryPostgres();
        try {
            await applySqlFile(sql, sql001);
            await applySqlFile(sql, sql001);
            await applySqlFile(sql, sql002);
            await applySqlFile(sql, sql017);

            const tables = await sql`
                SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename
            `;
            const names = tables.map((r) => r.tablename);
            expect(names).toEqual(
                expect.arrayContaining(['cafes', 'categories', 'menu_items', 'cafe_tables', 'orders', 'rate_limits'])
            );
        } finally {
            await pg.close();
        }
    }, 25000);

    it('(b) upgrades OLD main schema + legacy data + orphans: 001 runs twice safely, report-orphans detects orphans, 002 blocks until clean, then ON DELETE SET NULL works', async () => {
        const { pg, sql } = await createInMemoryPostgres();
        try {
            // Exact schema from main:apps/web/src/lib/db.js
            await pg.exec(`
                CREATE TABLE cafes (
                    id TEXT PRIMARY KEY,
                    slug TEXT UNIQUE NOT NULL,
                    name TEXT NOT NULL,
                    password TEXT NOT NULL,
                    theme TEXT DEFAULT 'japandi',
                    logo_url TEXT,
                    upi_id TEXT DEFAULT '',
                    upi_payee_name TEXT DEFAULT '',
                    token_version INTEGER NOT NULL DEFAULT 1,
                    created_at TIMESTAMPTZ DEFAULT NOW()
                );
                CREATE TABLE categories (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    cafe_id TEXT NOT NULL,
                    created_at TIMESTAMPTZ DEFAULT NOW()
                );
                CREATE TABLE menu_items (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    description TEXT DEFAULT '',
                    price NUMERIC NOT NULL,
                    image_url TEXT DEFAULT '',
                    images JSONB DEFAULT '[]'::jsonb,
                    video_url TEXT DEFAULT '',
                    ingredients JSONB DEFAULT '[]'::jsonb,
                    category_id TEXT NOT NULL,
                    cafe_id TEXT NOT NULL,
                    is_veg BOOLEAN,
                    is_available BOOLEAN DEFAULT true,
                    created_at TIMESTAMPTZ DEFAULT NOW()
                );
                CREATE TABLE cafe_tables (
                    id TEXT PRIMARY KEY,
                    table_number TEXT NOT NULL,
                    cafe_id TEXT NOT NULL,
                    qr_code_data TEXT DEFAULT '',
                    created_at TIMESTAMPTZ DEFAULT NOW(),
                    UNIQUE (cafe_id, table_number)
                );
                CREATE TABLE orders (
                    id TEXT PRIMARY KEY,
                    cafe_id TEXT NOT NULL,
                    table_id TEXT NOT NULL,
                    table_number TEXT DEFAULT '',
                    items JSONB NOT NULL,
                    total_amount NUMERIC NOT NULL,
                    payment_status TEXT DEFAULT 'pending',
                    payment_method TEXT NOT NULL DEFAULT 'counter',
                    payment_utr TEXT,
                    payment_reference TEXT DEFAULT '',
                    payment_claimed_at TIMESTAMPTZ,
                    payment_verified_at TIMESTAMPTZ,
                    payment_verified_by TEXT DEFAULT '',
                    payment_token_hash TEXT DEFAULT '',
                    expires_at TIMESTAMPTZ,
                    status TEXT DEFAULT 'pending',
                    notes TEXT DEFAULT '',
                    customer_name TEXT DEFAULT 'Guest',
                    created_at TIMESTAMPTZ DEFAULT NOW(),
                    updated_at TIMESTAMPTZ DEFAULT NOW()
                );
            `);

            const legacyPassHash = bcrypt.hashSync('LegacyStrongPass123!', 4);
            const legacyToken = 'legacy-random-token-123';
            const legacyTokenHash = hashOrderToken(legacyToken);

            await sql`INSERT INTO cafes (id, slug, name, password, upi_id) VALUES ('c1', 'CAFE001', 'Legacy Cafe', ${legacyPassHash}, 'cafe1@okaxis')`;
            await sql`INSERT INTO categories (id, name, cafe_id) VALUES ('cat1', 'Drinks', 'CAFE001')`;
            await sql`
                INSERT INTO menu_items (id, name, price, image_url, category_id, cafe_id)
                VALUES ('item1', 'Masala Chai', 40, 'data:image/png;base64,iVBORw0KGgo=', 'cat1', 'CAFE001')
            `;
            await sql`INSERT INTO cafe_tables (id, table_number, cafe_id) VALUES ('tbl1', 'T1', 'CAFE001')`;
            await sql`
                INSERT INTO orders (id, cafe_id, table_id, table_number, items, total_amount, payment_token_hash)
                VALUES ('ord-legacy', 'CAFE001', 'tbl1', 'T1', '[{"itemId":"item1","name":"Masala Chai","price":40,"quantity":1}]'::jsonb, 40, ${legacyTokenHash})
            `;

            // Insert orphan rows across every relation
            await sql`INSERT INTO categories (id, name, cafe_id) VALUES ('cat-orphan', 'Ghost', 'MISSING_CAFE')`;
            await sql`INSERT INTO menu_items (id, name, price, category_id, cafe_id) VALUES ('item-orphan-cat', 'Orphan Dish', 50, 'missing-cat', 'CAFE001')`;
            await sql`INSERT INTO orders (id, cafe_id, table_id, table_number, items, total_amount) VALUES ('ord-orphan-tbl', 'CAFE001', 'deleted-tbl', 'T99', '[]'::jsonb, 20)`;

            // Apply 001 twice safely
            await applySqlFile(sql, sql001);
            await applySqlFile(sql, sql001);

            // Check report-orphans script directly against PGlite
            const orphanSummary = await collectOrphanReport(sql);
            expect(orphanSummary.report.categories_without_cafe).toBe(1);
            expect(orphanSummary.report.menu_items_without_matching_category).toBe(1);
            expect(orphanSummary.report.orders_with_deleted_table_id).toBe(1);
            expect(orphanSummary.totalOrphans).toBe(3);

            // 002 must fail while orphans exist
            await expect(applySqlFile(sql, sql002)).rejects.toThrow();

            // Clean orphans safely (null deleted table_id to preserve historical order)
            await sql`DELETE FROM categories WHERE id = 'cat-orphan'`;
            await sql`DELETE FROM menu_items WHERE id = 'item-orphan-cat'`;
            await sql`UPDATE orders SET table_id = NULL WHERE id = 'ord-orphan-tbl'`;

            // Now 002 succeeds
            await applySqlFile(sql, sql002);

            // Verify legacy order token still works & deleting table sets table_id = NULL without breaking order history
            activeSql = sql;
            const pubRes = await getPublicOrder(
                makeReq('http://localhost:3000/api/orders/public/ord-legacy', { headers: { 'x-order-token': legacyToken } }),
                { params: Promise.resolve({ orderId: 'ord-legacy' }) }
            );
            expect(pubRes.status).toBe(200);

            const tblRows = await sql`DELETE FROM cafe_tables WHERE id = 'tbl1' RETURNING id`;
            expect(tblRows).toHaveLength(1);
            const postDeleteOrder = await sql`SELECT table_id, total_amount FROM orders WHERE id = 'ord-legacy'`;
            expect(postDeleteOrder[0].table_id).toBeNull();
            expect(Number(postDeleteOrder[0].total_amount)).toBe(40);
        } finally {
            await pg.close();
        }
    }, 25000);

    it('runs EVERY API route real SQL against PGlite end-to-end', async () => {
        const { pg, sql } = await createInMemoryPostgres();
        activeSql = sql;
        try {
            await applySqlFile(sql, sql001);
            await applySqlFile(sql, sql002);
            await applySqlFile(sql, sql017);

            // 1. Register + Login + Logout
            const regRes = await registerRoute(
                makeReq('http://localhost:3000/api/auth/register', {
                    method: 'POST',
                    headers: { 'x-registration-secret': process.env.REGISTRATION_SECRET },
                    body: { slug: 'REALCAFE1', name: 'Real Cafe', password: 'StrongCafePassword123!' },
                })
            );
            expect(regRes.status).toBe(201);

            const loginRes = await loginRoute(
                makeReq('http://localhost:3000/api/auth/login', {
                    method: 'POST',
                    body: { cafeId: 'REALCAFE1', password: 'StrongCafePassword123!' },
                })
            );
            expect(loginRes.status).toBe(200);
            const loginData = await loginRes.json();
            let adminToken = signCafeToken({ id: loginData.cafe.id, slug: 'REALCAFE1', tokenVersion: 1 });

            const logoutRes = await logoutRoute(makeReq('http://localhost:3000/api/auth/logout', { method: 'POST', token: adminToken }));
            expect(logoutRes.status).toBe(200);

            // 2. Categories + Menu Items + Sold out + Bulk Import SQL transaction
            const catRes = await createCategory(makeReq('http://localhost:3000/api/categories', { method: 'POST', token: adminToken, body: { name: 'Beverages' } }));
            expect(catRes.status).toBe(201);
            const cat = await catRes.json();

            const putCatRes = await updateCategory(
                makeReq(`http://localhost:3000/api/categories/${cat.id}`, { method: 'PUT', token: adminToken, body: { name: 'Hot Beverages' } }),
                { params: Promise.resolve({ id: cat.id }) }
            );
            expect(putCatRes.status).toBe(200);

            const itemRes = await createMenuItem(
                makeReq('http://localhost:3000/api/menu-items', {
                    method: 'POST',
                    token: adminToken,
                    body: { name: 'Cold Coffee', price: 105, categoryId: cat.id, isAvailable: true, imageUrl: 'data:image/png;base64,iVBORw0KGgo=' },
                })
            );
            expect(itemRes.status).toBe(201);
            const item = await itemRes.json();

            // Category delete blocked while item exists
            const blockedDelCat = await deleteCategory(
                makeReq(`http://localhost:3000/api/categories/${cat.id}`, { method: 'DELETE', token: adminToken }),
                { params: Promise.resolve({ id: cat.id }) }
            );
            expect(blockedDelCat.status).toBe(409);

            // Bulk import transaction
            const bulkRes = await bulkImportMenu(
                makeReq('http://localhost:3000/api/menu/bulk-import', {
                    method: 'POST',
                    token: adminToken,
                    body: {
                        items: [
                            { category: 'Snacks', name: 'Veg Sandwich', price: 90, isVeg: true },
                        ],
                    },
                })
            );
            expect(bulkRes.status).toBe(201);

            const listCatsRes = await listCategories(makeReq('http://localhost:3000/api/categories/REALCAFE1'), { params: Promise.resolve({ id: 'REALCAFE1' }) });
            expect((await listCatsRes.json()).length).toBe(2);

            const listItemsRes = await listMenuItems(makeReq('http://localhost:3000/api/menu-items/REALCAFE1'), { params: Promise.resolve({ id: 'REALCAFE1' }) });
            expect((await listItemsRes.json()).length).toBe(2);

            // Toggle sold out off & back on
            const soldOutRes = await updateMenuItem(
                makeReq(`http://localhost:3000/api/menu-items/${item.id}`, { method: 'PUT', token: adminToken, body: { isAvailable: false } }),
                { params: Promise.resolve({ id: item.id }) }
            );
            expect((await soldOutRes.json()).isAvailable).toBe(false);

            await updateMenuItem(
                makeReq(`http://localhost:3000/api/menu-items/${item.id}`, { method: 'PUT', token: adminToken, body: { isAvailable: true } }),
                { params: Promise.resolve({ id: item.id }) }
            );

            // 3. Tables (POST, GET admin, GET public, DELETE on another temp table)
            const tblRes = await createTable(
                makeReq('http://localhost:3000/api/tables/REALCAFE1', { method: 'POST', token: adminToken, body: { tableNumber: 'T1' } }),
                { params: Promise.resolve({ id: 'REALCAFE1' }) }
            );
            expect(tblRes.status).toBe(201);
            const tbl = await tblRes.json();

            const listTblRes = await listTables(makeReq('http://localhost:3000/api/tables/REALCAFE1', { token: adminToken }), { params: Promise.resolve({ id: 'REALCAFE1' }) });
            expect((await listTblRes.json()).length).toBe(1);

            const pubTblRes = await getPublicTable(makeReq(`http://localhost:3000/api/tables/REALCAFE1/${tbl.id}`), { params: Promise.resolve({ id: 'REALCAFE1', tableId: tbl.id }) });
            expect(pubTblRes.status).toBe(200);

            // 4. Settings (UPI, GST, daily order code, branding)
            const upiRes = await patchCafeUpi(
                makeReq('http://localhost:3000/api/cafe/upi', {
                    method: 'PATCH',
                    token: adminToken,
                    body: { cafeId: 'REALCAFE1', upiId: 'realcafe@okaxis', upiPayeeName: 'Real Cafe', currentPassword: 'StrongCafePassword123!' },
                })
            );
            expect(upiRes.status).toBe(200);

            const settingsRes = await patchCafeSettings(
                makeReq('http://localhost:3000/api/cafe/settings', {
                    method: 'PATCH',
                    token: adminToken,
                    body: { name: 'Real Cafe Brew', orderCodeEnabled: true, gstEnabled: true, gstin: '29ABCDE1234F1Z5', gstRate: 5 },
                })
            );
            expect(settingsRes.status).toBe(200);
            expect((await getCafeSettings(makeReq('http://localhost:3000/api/cafe/settings', { token: adminToken }))).status).toBe(200);
            expect((await getCafeById(makeReq('http://localhost:3000/api/cafe/REALCAFE1', { token: adminToken }), { params: Promise.resolve({ cafeId: 'REALCAFE1' }) })).status).toBe(200);
            expect((await patchCafeById(makeReq('http://localhost:3000/api/cafe/REALCAFE1', { method: 'PATCH', token: adminToken, body: { name: 'Real Cafe Brew' } }), { params: Promise.resolve({ cafeId: 'REALCAFE1' }) })).status).toBe(200);

            // 5. Orders: Counter with daily order code + GST + Concurrent Idempotency
            const todayCode = deriveDailyOrderCode('REALCAFE1');
            const idempKey = crypto.randomUUID();
            const [ordResA, ordResB] = await Promise.all([
                createOrder(makeReq('http://localhost:3000/api/orders', {
                    method: 'POST',
                    body: {
                        cafeId: 'REALCAFE1',
                        tableId: tbl.id,
                        paymentMethod: 'counter',
                        orderCode: todayCode,
                        idempotencyKey: idempKey,
                        items: [{ itemId: item.id, quantity: 2 }],
                    },
                })),
                createOrder(makeReq('http://localhost:3000/api/orders', {
                    method: 'POST',
                    body: {
                        cafeId: 'REALCAFE1',
                        tableId: tbl.id,
                        paymentMethod: 'counter',
                        orderCode: todayCode,
                        idempotencyKey: idempKey,
                        items: [{ itemId: item.id, quantity: 2 }],
                    },
                })),
            ]);
            expect([200, 201]).toContain(ordResA.status);
            expect([200, 201]).toContain(ordResB.status);
            const ordA = await ordResA.json();
            const ordB = await ordResB.json();
            expect(ordA.id).toBe(ordB.id);
            expect(ordA.paymentToken).toBe(ordB.paymentToken);
            expect(ordA.gstBreakdown.taxableAmount).toBe(200);

            // 6. Orders: UPI + Claim UTR + Duplicate UTR block + Approve payment + Kitchen transitions
            const upiOrdRes = await createOrder(makeReq('http://localhost:3000/api/orders', {
                method: 'POST',
                body: { cafeId: 'REALCAFE1', tableId: tbl.id, paymentMethod: 'upi', items: [{ itemId: item.id, quantity: 1 }] },
            }));
            expect(upiOrdRes.status).toBe(201);
            const upiOrd = await upiOrdRes.json();

            const claimRes = await claimPayment(
                makeReq(`http://localhost:3000/api/orders/public/${upiOrd.id}/claim-payment`, {
                    method: 'POST',
                    headers: { 'x-order-token': upiOrd.paymentToken },
                    body: { utr: '512345678901' },
                }),
                { params: Promise.resolve({ orderId: upiOrd.id }) }
            );
            expect(claimRes.status).toBe(200);

            const approveRes = await updateOrderStatus(
                makeReq(`http://localhost:3000/api/orders/REALCAFE1/${upiOrd.id}/status`, {
                    method: 'PATCH',
                    token: adminToken,
                    body: { action: 'approve_payment' },
                }),
                { params: Promise.resolve({ cafeId: 'REALCAFE1', orderId: upiOrd.id }) }
            );
            expect(approveRes.status).toBe(200);

            const listOrdRes = await listOrders(makeReq('http://localhost:3000/api/orders/REALCAFE1', { token: adminToken }), { params: Promise.resolve({ cafeId: 'REALCAFE1' }) });
            expect((await listOrdRes.json()).length).toBe(2);

            const pendingSummaryRes = await listOrders(
                makeReq('http://localhost:3000/api/orders/REALCAFE1?summary=pendingCount', { token: adminToken }),
                { params: Promise.resolve({ cafeId: 'REALCAFE1' }) }
            );
            expect((await pendingSummaryRes.json()).pendingCount).toBe(2);

            // 7. Actual stream/route.js GET + SSE cursor SQL query against PGlite
            const streamAbort = new AbortController();
            const sseReq = new Request('http://localhost:3000/api/orders/REALCAFE1/stream', {
                headers: { cookie: `token=${adminToken}` },
                signal: streamAbort.signal,
            });
            const sseRes = await streamOrders(sseReq, { params: Promise.resolve({ cafeId: 'REALCAFE1' }) });
            expect(sseRes.status).toBe(200);
            const reader = sseRes.body.getReader();
            const firstChunk = await reader.read();
            const connectedText = new TextDecoder().decode(firstChunk.value);
            expect(connectedText).toContain('event: connected');
            streamAbort.abort();

            const nowRows = await sql`SELECT NOW()::text AS cursor_ts`;
            const cursorTs = nowRows[0].cursor_ts;
            const sseRows = await sql`
                SELECT *,
                       updated_at::text AS updated_at_raw,
                       (EXTRACT(EPOCH FROM (updated_at - created_at)) * 1000) AS update_delta_ms
                FROM orders
                WHERE cafe_id = ${'REALCAFE1'}
                  AND updated_at >= (${cursorTs}::timestamptz - (${SSE_OVERLAP_LOOKBACK_SECONDS} * INTERVAL '1 second'))
                ORDER BY updated_at ASC, id ASC
            `;
            const sseEvents = selectUnemittedEvents(sseRows, new Map(), (r) => ({ id: r.id, status: r.status }));
            expect(sseEvents.length).toBe(2);

            // 8. Dashboard real Postgres KPI aggregation SQL across ranges
            const dashRes = await getDashboard(
                makeReq('http://localhost:3000/api/dashboard/REALCAFE1?range=today', { token: adminToken }),
                { params: Promise.resolve({ cafeId: 'REALCAFE1' }) }
            );
            expect(dashRes.status).toBe(200);
            const dash = await dashRes.json();
            expect(dash.kpis.totalOrders).toBe(2);
            expect(dash.kpis.validOrderCount).toBe(1);
            expect(dash.kpis.totalRevenue).toBe(105);

            for (const r of ['7d', '30d', 'all']) {
                const resRange = await getDashboard(
                    makeReq(`http://localhost:3000/api/dashboard/REALCAFE1?range=${r}`, { token: adminToken }),
                    { params: Promise.resolve({ cafeId: 'REALCAFE1' }) }
                );
                expect(resRange.status).toBe(200);
            }

            // 9. Password change & token_version revocation
            const passRes = await patchCafePassword(
                makeReq('http://localhost:3000/api/cafe/password', {
                    method: 'PATCH',
                    token: adminToken,
                    body: { currentPassword: 'StrongCafePassword123!', newPassword: 'BrandNewCafePass456!' },
                })
            );
            expect(passRes.status).toBe(200);
            const staleDash = await getDashboard(
                makeReq('http://localhost:3000/api/dashboard/REALCAFE1?range=today', { token: adminToken }),
                { params: Promise.resolve({ cafeId: 'REALCAFE1' }) }
            );
            expect(staleDash.status).toBe(401);

            // Cleanup item + table deletes work cleanly in Postgres
            const freshToken = signCafeToken({ id: loginData.cafe.id, slug: 'REALCAFE1', tokenVersion: 2 });
            expect((await deleteMenuItem(makeReq(`http://localhost:3000/api/menu-items/${item.id}`, { method: 'DELETE', token: freshToken }), { params: Promise.resolve({ id: item.id }) })).status).toBe(200);
            expect((await deleteTable(makeReq(`http://localhost:3000/api/tables/${tbl.id}`, { method: 'DELETE', token: freshToken }), { params: Promise.resolve({ id: tbl.id }) })).status).toBe(200);
        } finally {
            await pg.close();
        }
    }, 25000);
});
