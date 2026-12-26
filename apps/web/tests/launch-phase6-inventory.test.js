import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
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

const { POST: loginRoute } = await import('@/app/api/auth/login/route.js');
const { GET: getInventoryRoute, POST: postInventoryRoute } = await import('@/app/api/inventory/[cafeId]/route.js');
const { GET: exportInventoryCsvRoute } = await import('@/app/api/inventory/[cafeId]/export/route.js');
const { POST: placeCustomerOrder } = await import('@/app/api/orders/route.js');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const sql001 = fs.readFileSync(path.join(migrationsDir, '001_schema_and_indexes.sql'), 'utf8');
const sql003 = fs.readFileSync(path.join(migrationsDir, '003_cafe_users_and_roles.sql'), 'utf8');
const sql011 = fs.readFileSync(path.join(migrationsDir, '011_daily_inventory.sql'), 'utf8');

function extractCookieToken(res) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/token=([^;]+)/);
    return match ? match[1] : '';
}

function makeReq(url, { method = 'GET', token, body, ip = '198.51.100.120' } = {}) {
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

describe('Launch Fixes Phase 6: Daily Per-Cafe Inventory RBAC, Carry-Forward, Flags, CSV & No Order Deduction (PGlite)', () => {
    let pg;
    let ownerToken;
    let managerToken;
    let staffToken;

    beforeAll(async () => {
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        for (const sqlText of [sql001, sql003, sql011, sql011]) {
            for (const stmt of splitSqlStatements(sqlText)) {
                await activeSql.query(stmt);
            }
        }

        const ownerHash = bcrypt.hashSync('InvOwnerPass123!', 4);
        const mgrHash = bcrypt.hashSync('InvManagerPass123!', 4);
        const staffHash = bcrypt.hashSync('InvStaffPass123!', 4);

        await activeSql`
            INSERT INTO cafes (id, slug, name, password, token_version, order_code_enabled)
            VALUES ('cafe-inv', 'CAFE_INV', 'Inventory Cafe', ${ownerHash}, 1, false),
                   ('cafe-other', 'CAFE_OTHER', 'Other Cafe', ${ownerHash}, 1, false)
        `;
        await activeSql`
            INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, is_active, must_change_password, token_version)
            VALUES
                ('u-owner', 'CAFE_INV', 'Owner User', 'owner', ${ownerHash}, 'owner', true, false, 1),
                ('u-mgr', 'CAFE_INV', 'Manager User', 'manager1', ${mgrHash}, 'manager', true, false, 1),
                ('u-staff', 'CAFE_INV', 'Staff User', 'staff1', ${staffHash}, 'staff', true, false, 1)
        `;
        await activeSql`
            INSERT INTO cafe_tables (id, table_number, cafe_id, qr_code_data)
            VALUES ('tbl-inv-1', 'T1', 'CAFE_INV', 'qr')
        `;
        await activeSql`
            INSERT INTO categories (id, name, cafe_id)
            VALUES ('cat-inv-1', 'Beverages', 'CAFE_INV')
        `;
        await activeSql`
            INSERT INTO menu_items (id, name, price, category_id, cafe_id, is_available)
            VALUES ('item-inv-1', 'Milk Latte', 120, 'cat-inv-1', 'CAFE_INV', true)
        `;

        const [oLogin, mLogin, sLogin] = await Promise.all([
            loginRoute(makeReq('http://localhost:3000/api/auth/login', { method: 'POST', body: { cafeId: 'CAFE_INV', password: 'InvOwnerPass123!' } })),
            loginRoute(makeReq('http://localhost:3000/api/auth/login', { method: 'POST', body: { cafeId: 'CAFE_INV', username: 'manager1', password: 'InvManagerPass123!' } })),
            loginRoute(makeReq('http://localhost:3000/api/auth/login', { method: 'POST', body: { cafeId: 'CAFE_INV', username: 'staff1', password: 'InvStaffPass123!' } })),
        ]);
        ownerToken = extractCookieToken(oLogin);
        managerToken = extractCookieToken(mLogin);
        staffToken = extractCookieToken(sLogin);
    });

    afterAll(async () => {
        await pg?.close();
    });

    it('enforces owner & manager only access on server (staff=403, unauth=401, cross-cafe=403)', async () => {
        const unauthRes = await getInventoryRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_INV?date=2026-12-20'),
            { params: Promise.resolve({ cafeId: 'CAFE_INV' }) }
        );
        expect(unauthRes.status).toBe(401);

        const staffGet = await getInventoryRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_INV?date=2026-12-20', { token: staffToken }),
            { params: Promise.resolve({ cafeId: 'CAFE_INV' }) }
        );
        expect(staffGet.status).toBe(403);

        const staffPost = await postInventoryRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_INV', {
                method: 'POST',
                token: staffToken,
                body: { entryDate: '2026-12-20', itemName: 'Milk', unit: 'litre', openingStock: 10, closingStock: 4 },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_INV' }) }
        );
        expect(staffPost.status).toBe(403);

        const staffCsv = await exportInventoryCsvRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_INV/export', { token: staffToken }),
            { params: Promise.resolve({ cafeId: 'CAFE_INV' }) }
        );
        expect(staffCsv.status).toBe(403);

        const crossCafeRes = await getInventoryRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_OTHER?date=2026-12-20', { token: managerToken }),
            { params: Promise.resolve({ cafeId: 'CAFE_OTHER' }) }
        );
        expect(crossCafeRes.status).toBe(403);
    });

    it('blocks negative stock, defaults purchased to 0, computes used stock, carries forward next-day opening, flags closing > available, and exports formula-safe CSV without order auto-deduction', async () => {
        // Negative rejection
        const negRes = await postInventoryRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_INV', {
                method: 'POST',
                token: managerToken,
                body: { entryDate: '2026-12-20', itemName: 'Milk', unit: 'litre', openingStock: 5, purchasedStock: -1, closingStock: 3 },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_INV' }) }
        );
        expect(negRes.status).toBe(400);

        // Day 1 by Manager (purchased omitted -> defaults 0; 10 + 0 - 3.5 = 6.5 used)
        const day1Res = await postInventoryRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_INV', {
                method: 'POST',
                token: managerToken,
                body: { entryDate: '2026-12-20', itemName: 'Milk', unit: 'litre', openingStock: 10, closingStock: 3.5 },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_INV' }) }
        );
        expect(day1Res.status).toBe(201);
        const day1Json = await day1Res.json();
        expect(day1Json.entry.purchasedStock).toBe(0);
        expect(day1Json.entry.usedStock).toBe(6.5);
        expect(day1Json.entry.closingOverAvailable).toBe(false);

        // Customer order does NOT alter daily inventory numbers
        const custOrder = await placeCustomerOrder(
            makeReq('http://localhost:3000/api/orders', {
                method: 'POST',
                body: {
                    cafeId: 'CAFE_INV',
                    tableId: 'tbl-inv-1',
                    paymentMethod: 'counter',
                    items: [{ itemId: 'item-inv-1', quantity: 5 }],
                },
            })
        );
        expect(custOrder.status).toBe(201);

        // Day 2 GET suggests Milk with previous closing 3.5
        const day2Get = await getInventoryRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_INV?date=2026-12-21', { token: ownerToken }),
            { params: Promise.resolve({ cafeId: 'CAFE_INV' }) }
        );
        expect(day2Get.status).toBe(200);
        const day2GetJson = await day2Get.json();
        expect(day2GetJson.suggestedItems[0].previousClosingStock).toBe(3.5);

        // Day 2 POST omitting openingStock inherits Day 1 closing (3.5) + closing above available triggers warning flag
        const day2Post = await postInventoryRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_INV', {
                method: 'POST',
                token: ownerToken,
                body: { entryDate: '2026-12-21', itemName: '=MilkFormulaTest', unit: 'litre', purchasedStock: 2, closingStock: 8 },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_INV' }) }
        );
        expect(day2Post.status).toBe(201);

        const day2Milk = await postInventoryRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_INV', {
                method: 'POST',
                token: ownerToken,
                body: { entryDate: '2026-12-21', itemName: 'Milk', unit: 'litre', purchasedStock: 2, closingStock: 8 },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_INV' }) }
        );
        expect(day2Milk.status).toBe(201);
        const day2MilkJson = await day2Milk.json();
        expect(day2MilkJson.entry.openingStock).toBe(3.5);
        expect(day2MilkJson.entry.closingOverAvailable).toBe(true);
        expect(day2MilkJson.entry.usedStock).toBe(-2.5);
        expect(day2MilkJson.warning).toContain('exceeds');

        // CSV Export works for owner and neutralises leading '=' formula prefix
        const csvRes = await exportInventoryCsvRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_INV/export', { token: ownerToken }),
            { params: Promise.resolve({ cafeId: 'CAFE_INV' }) }
        );
        expect(csvRes.status).toBe(200);
        const csvText = await csvRes.text();
        expect(csvText).toContain('Date,Item,Unit,Opening Stock,Purchased,Closing Stock,Used,Flag,Updated By');
        expect(csvText).toContain("\"'=MilkFormulaTest\"");
        expect(csvText).toContain('Closing exceeds opening + purchased');
    });
});
