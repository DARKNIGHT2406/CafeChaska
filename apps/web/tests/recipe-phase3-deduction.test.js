import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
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

const { deductOrderIngredients, reverseOrderIngredientDeduction } = await import('@/lib/recipeOrderDeduction');
const { getCafeBySlug } = await import('@/lib/cafeSettings.js');
const { POST: loginRoute } = await import('@/app/api/auth/login/route.js');
const { PATCH: patchSettingsRoute } = await import('@/app/api/cafe/settings/route.js');
const { GET: listIngredientsRoute, POST: createIngredientRoute } = await import('@/app/api/inventory/[cafeId]/ingredients/route.js');
const { POST: adjustIngredientRoute } = await import('@/app/api/inventory/[cafeId]/ingredients/[ingredientId]/route.js');
const { PUT: putRecipeRoute } = await import('@/app/api/inventory/[cafeId]/recipes/route.js');
const { POST: retrySyncFailureRoute } = await import('@/app/api/inventory/[cafeId]/sync-failures/[failureId]/retry/route.js');
const { POST: createOrderRoute } = await import('@/app/api/orders/route.js');
const { PATCH: updateOrderStatusRoute } = await import('@/app/api/orders/[cafeId]/[orderId]/status/route.js');

function extractCookieToken(res) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/token=([^;]+)/);
    return match ? match[1] : '';
}

function makeReq(url, { method = 'GET', token, body, ip = '198.51.100.160' } = {}) {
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

describe('Recipe Inventory Phase 3: Order Auto-Deduction, Idempotency & Cancel Reversal (PGlite)', () => {
    let pg;
    let ownerOnToken;
    let managerOnToken;
    let staffOnToken;
    let ownerOffToken;

    let beansId;
    let milkId;
    let cupsId;
    let offBeansId;

    beforeAll(async () => {
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        const migrationsDir = path.resolve(process.cwd(), 'migrations');
        const migrationFiles = selectPendingMigrations(fs.readdirSync(migrationsDir));
        for (const filename of migrationFiles) {
            const sqlText = fs.readFileSync(path.join(migrationsDir, filename), 'utf8');
            for (const stmt of splitSqlStatements(sqlText)) {
                await activeSql.query(stmt);
            }
        }

        const passHash = bcrypt.hashSync('RecP3Pass123!', 4);

        await activeSql`
            INSERT INTO cafes (id, slug, name, password, token_version, upi_id, upi_payee_name, recipe_inventory_enabled)
            VALUES
                ('cafe-r3-on', 'CAFE_R3_ON', 'Recipe Cafe On', ${passHash}, 1, 'recipecafe@okaxis', 'Recipe Cafe', false),
                ('cafe-r3-off', 'CAFE_R3_OFF', 'Recipe Cafe Off', ${passHash}, 1, NULL, NULL, false)
        `;

        await activeSql`
            INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, is_active, must_change_password, token_version)
            VALUES
                ('u-r3-on-o', 'CAFE_R3_ON', 'Owner On', 'owner', ${passHash}, 'owner', true, false, 1),
                ('u-r3-on-m', 'CAFE_R3_ON', 'Manager On', 'mgr3', ${passHash}, 'manager', true, false, 1),
                ('u-r3-on-s', 'CAFE_R3_ON', 'Staff On', 'staff3', ${passHash}, 'staff', true, false, 1),
                ('u-r3-off-o', 'CAFE_R3_OFF', 'Owner Off', 'owner', ${passHash}, 'owner', true, false, 1)
        `;

        await activeSql`
            INSERT INTO cafe_tables (id, cafe_id, table_number)
            VALUES
                ('tbl-r3-on-1', 'CAFE_R3_ON', 'T1'),
                ('tbl-r3-off-1', 'CAFE_R3_OFF', 'T1')
        `;

        await activeSql`
            INSERT INTO categories (id, name, cafe_id)
            VALUES ('cat-r3-on', 'Coffee', 'CAFE_R3_ON'),
                   ('cat-r3-off', 'Coffee', 'CAFE_R3_OFF')
        `;

        await activeSql`
            INSERT INTO menu_items (id, name, price, category_id, cafe_id, is_available)
            VALUES
                ('item-r3-cap', 'Cappuccino', 160, 'cat-r3-on', 'CAFE_R3_ON', true),
                ('item-r3-esp', 'Espresso', 110, 'cat-r3-on', 'CAFE_R3_ON', true),
                ('item-r3-off-cap', 'Cappuccino', 160, 'cat-r3-off', 'CAFE_R3_OFF', true)
        `;

        const [oOn, mOn, sOn, oOff] = await Promise.all([
            loginRoute(makeReq('http://localhost:3000/api/auth/login', { method: 'POST', body: { cafeId: 'CAFE_R3_ON', password: 'RecP3Pass123!' } })),
            loginRoute(makeReq('http://localhost:3000/api/auth/login', { method: 'POST', body: { cafeId: 'CAFE_R3_ON', username: 'mgr3', password: 'RecP3Pass123!' } })),
            loginRoute(makeReq('http://localhost:3000/api/auth/login', { method: 'POST', body: { cafeId: 'CAFE_R3_ON', username: 'staff3', password: 'RecP3Pass123!' } })),
            loginRoute(makeReq('http://localhost:3000/api/auth/login', { method: 'POST', body: { cafeId: 'CAFE_R3_OFF', password: 'RecP3Pass123!' } })),
        ]);
        ownerOnToken = extractCookieToken(oOn);
        managerOnToken = extractCookieToken(mOn);
        staffOnToken = extractCookieToken(sOn);
        ownerOffToken = extractCookieToken(oOff);
    });

    afterAll(async () => {
        await pg?.close();
    });

    it('keeps auto-deduction inactive when recipe_inventory_enabled is false (default OFF)', async () => {
        const ingRes = await createIngredientRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_R3_OFF/ingredients', {
                method: 'POST',
                token: ownerOffToken,
                body: { name: 'House Beans', baseUnit: 'g', initialStock: 500 },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_OFF' }) }
        );
        expect(ingRes.status).toBe(201);
        offBeansId = (await ingRes.json()).ingredient.id;

        const recipeRes = await putRecipeRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_R3_OFF/recipes', {
                method: 'PUT',
                token: ownerOffToken,
                body: {
                    menuItemId: 'item-r3-off-cap',
                    lines: [{ ingredientId: offBeansId, quantityPerUnit: 20 }],
                },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_OFF' }) }
        );
        expect(recipeRes.status).toBe(200);

        const orderRes = await createOrderRoute(
            makeReq('http://localhost:3000/api/orders', {
                method: 'POST',
                ip: '203.0.113.10',
                body: {
                    cafeId: 'CAFE_R3_OFF',
                    tableId: 'tbl-r3-off-1',
                    items: [{ itemId: 'item-r3-off-cap', quantity: 3 }],
                    paymentMethod: 'counter',
                },
            })
        );
        expect(orderRes.status).toBe(201);
        const order = await orderRes.json();

        const completeRes = await updateOrderStatusRoute(
            makeReq(`http://localhost:3000/api/orders/CAFE_R3_OFF/${order.id}/status`, {
                method: 'PATCH',
                token: ownerOffToken,
                body: { status: 'completed', paymentStatus: 'paid' },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_OFF', orderId: order.id }) }
        );
        expect(completeRes.status).toBe(200);

        const listRes = await listIngredientsRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_R3_OFF/ingredients', { token: ownerOffToken }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_OFF' }) }
        );
        const listBody = await listRes.json();
        expect(listBody.ingredients[0].currentStock).toBe(500);
        expect(listBody.ledger.filter((l) => l.reason === 'order_deduct')).toHaveLength(0);
    });

    it('sets up ingredients, purchase conversion, SOP mapping, blocks staff, and deducts once across paid -> completed', async () => {
        const enableRes = await patchSettingsRoute(
            makeReq('http://localhost:3000/api/cafe/settings', {
                method: 'PATCH',
                token: ownerOnToken,
                body: { recipeInventoryEnabled: true },
            })
        );
        expect(enableRes.status).toBe(200);
        expect((await enableRes.json()).cafe.recipeInventoryEnabled).toBe(true);

        const staffForbidden = await createIngredientRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients', {
                method: 'POST',
                token: staffOnToken,
                body: { name: 'Sugar', baseUnit: 'g' },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON' }) }
        );
        expect(staffForbidden.status).toBe(403);

        const [bRes, mRes, cRes] = await Promise.all([
            createIngredientRoute(
                makeReq('http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients', {
                    method: 'POST',
                    token: managerOnToken,
                    body: { name: 'Espresso Beans', baseUnit: 'g', lowStockThreshold: 200 },
                }),
                { params: Promise.resolve({ cafeId: 'CAFE_R3_ON' }) }
            ),
            createIngredientRoute(
                makeReq('http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients', {
                    method: 'POST',
                    token: managerOnToken,
                    body: { name: 'Whole Milk', baseUnit: 'ml', lowStockThreshold: 500 },
                }),
                { params: Promise.resolve({ cafeId: 'CAFE_R3_ON' }) }
            ),
            createIngredientRoute(
                makeReq('http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients', {
                    method: 'POST',
                    token: managerOnToken,
                    body: { name: 'Paper Cup', baseUnit: 'pcs', lowStockThreshold: 5 },
                }),
                { params: Promise.resolve({ cafeId: 'CAFE_R3_ON' }) }
            ),
        ]);
        expect(bRes.status).toBe(201);
        expect(mRes.status).toBe(201);
        expect(cRes.status).toBe(201);
        beansId = (await bRes.json()).ingredient.id;
        milkId = (await mRes.json()).ingredient.id;
        cupsId = (await cRes.json()).ingredient.id;

        const [pbRes, pmRes, pcRes] = await Promise.all([
            adjustIngredientRoute(
                makeReq(`http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients/${beansId}`, {
                    method: 'POST',
                    token: managerOnToken,
                    body: { action: 'purchase', quantity: 2, inputUnit: 'kg', notes: 'Bill #101' },
                }),
                { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', ingredientId: beansId }) }
            ),
            adjustIngredientRoute(
                makeReq(`http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients/${milkId}`, {
                    method: 'POST',
                    token: managerOnToken,
                    body: { action: 'purchase', quantity: 2, inputUnit: 'l', notes: 'Bill #102' },
                }),
                { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', ingredientId: milkId }) }
            ),
            adjustIngredientRoute(
                makeReq(`http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients/${cupsId}`, {
                    method: 'POST',
                    token: managerOnToken,
                    body: { action: 'purchase', quantity: 1, inputUnit: 'dozen', notes: 'Bill #103' },
                }),
                { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', ingredientId: cupsId }) }
            ),
        ]);
        expect((await pbRes.json()).ingredient.currentStock).toBe(2000);
        expect((await pmRes.json()).ingredient.currentStock).toBe(2000);
        expect((await pcRes.json()).ingredient.currentStock).toBe(12);

        const [rCap, rEsp] = await Promise.all([
            putRecipeRoute(
                makeReq('http://localhost:3000/api/inventory/CAFE_R3_ON/recipes', {
                    method: 'PUT',
                    token: managerOnToken,
                    body: {
                        menuItemId: 'item-r3-cap',
                        lines: [
                            { ingredientId: beansId, quantityPerUnit: 18 },
                            { ingredientId: milkId, quantityPerUnit: 150 },
                            { ingredientId: cupsId, quantityPerUnit: 1 },
                        ],
                    },
                }),
                { params: Promise.resolve({ cafeId: 'CAFE_R3_ON' }) }
            ),
            putRecipeRoute(
                makeReq('http://localhost:3000/api/inventory/CAFE_R3_ON/recipes', {
                    method: 'PUT',
                    token: managerOnToken,
                    body: {
                        menuItemId: 'item-r3-esp',
                        lines: [
                            { ingredientId: beansId, quantityPerUnit: 18 },
                            { ingredientId: cupsId, quantityPerUnit: 1 },
                        ],
                    },
                }),
                { params: Promise.resolve({ cafeId: 'CAFE_R3_ON' }) }
            ),
        ]);
        expect(rCap.status).toBe(200);
        expect(rEsp.status).toBe(200);

        const orderRes = await createOrderRoute(
            makeReq('http://localhost:3000/api/orders', {
                method: 'POST',
                ip: '203.0.113.20',
                body: {
                    cafeId: 'CAFE_R3_ON',
                    tableId: 'tbl-r3-on-1',
                    items: [
                        { itemId: 'item-r3-cap', quantity: 2 },
                        { itemId: 'item-r3-esp', quantity: 3 },
                    ],
                    paymentMethod: 'counter',
                },
            })
        );
        expect(orderRes.status).toBe(201);
        const order = await orderRes.json();

        // Pending order must NOT deduct stock yet
        let snapRes = await listIngredientsRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients', { token: ownerOnToken }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON' }) }
        );
        let snap = await snapRes.json();
        expect(snap.ingredients.find((i) => i.id === beansId).currentStock).toBe(2000);

        // Mark paid first -> deducts 90g beans, 300ml milk, 5 cups
        const payRes = await updateOrderStatusRoute(
            makeReq(`http://localhost:3000/api/orders/CAFE_R3_ON/${order.id}/status`, {
                method: 'PATCH',
                token: ownerOnToken,
                body: { paymentStatus: 'paid' },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', orderId: order.id }) }
        );
        expect(payRes.status).toBe(200);

        // Advance through preparing -> ready -> completed: must NOT double-deduct
        for (const nextStatus of ['preparing', 'ready', 'completed']) {
            const stepRes = await updateOrderStatusRoute(
                makeReq(`http://localhost:3000/api/orders/CAFE_R3_ON/${order.id}/status`, {
                    method: 'PATCH',
                    token: ownerOnToken,
                    body: { status: nextStatus },
                }),
                { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', orderId: order.id }) }
            );
            expect(stepRes.status).toBe(200);
        }

        // Direct duplicate call is also an idempotent no-op
        const dupResult = await deductOrderIngredients({
            sql: activeSql,
            cafeSlug: 'CAFE_R3_ON',
            order,
            actor: 'test',
        });
        expect(dupResult.deductedIngredients).toBe(0);

        snapRes = await listIngredientsRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients', { token: ownerOnToken }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON' }) }
        );
        snap = await snapRes.json();
        expect(snap.ingredients.find((i) => i.id === beansId).currentStock).toBe(1910);
        expect(snap.ingredients.find((i) => i.id === milkId).currentStock).toBe(1700);
        expect(snap.ingredients.find((i) => i.id === cupsId).currentStock).toBe(7);
        const deductEntries = snap.ledger.filter((l) => l.reason === 'order_deduct' && l.refId.startsWith(`${order.id}:`));
        expect(deductEntries).toHaveLength(3);
    });

    it('deducts on UPI payment approval and reverses stock cleanly on cancel, plus records physical audit variance', async () => {
        const upiOrderRes = await createOrderRoute(
            makeReq('http://localhost:3000/api/orders', {
                method: 'POST',
                ip: '203.0.113.30',
                body: {
                    cafeId: 'CAFE_R3_ON',
                    tableId: 'tbl-r3-on-1',
                    items: [{ itemId: 'item-r3-cap', quantity: 1 }],
                    paymentMethod: 'upi',
                },
            })
        );
        expect(upiOrderRes.status).toBe(201);
        const upiOrder = await upiOrderRes.json();

        const approveRes = await updateOrderStatusRoute(
            makeReq(`http://localhost:3000/api/orders/CAFE_R3_ON/${upiOrder.id}/status`, {
                method: 'PATCH',
                token: ownerOnToken,
                body: { action: 'approve_payment' },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', orderId: upiOrder.id }) }
        );
        expect(approveRes.status).toBe(200);

        let snapRes = await listIngredientsRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients', { token: ownerOnToken }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON' }) }
        );
        let snap = await snapRes.json();
        expect(snap.ingredients.find((i) => i.id === beansId).currentStock).toBe(1892);
        expect(snap.ingredients.find((i) => i.id === milkId).currentStock).toBe(1550);
        expect(snap.ingredients.find((i) => i.id === cupsId).currentStock).toBe(6);

        // Cancel order -> reverses exact deducted quantities once
        const cancelRes = await updateOrderStatusRoute(
            makeReq(`http://localhost:3000/api/orders/CAFE_R3_ON/${upiOrder.id}/status`, {
                method: 'PATCH',
                token: ownerOnToken,
                body: { status: 'cancelled' },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', orderId: upiOrder.id }) }
        );
        expect(cancelRes.status).toBe(200);

        // Repeat reversal is a safe no-op
        const dupRev = await reverseOrderIngredientDeduction({
            sql: activeSql,
            cafeSlug: 'CAFE_R3_ON',
            orderId: upiOrder.id,
            actor: 'test',
        });
        expect(dupRev.reversed).toBe(false);

        snapRes = await listIngredientsRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients', { token: ownerOnToken }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON' }) }
        );
        snap = await snapRes.json();
        expect(snap.ingredients.find((i) => i.id === beansId).currentStock).toBe(1910);
        expect(snap.ingredients.find((i) => i.id === milkId).currentStock).toBe(1700);
        expect(snap.ingredients.find((i) => i.id === cupsId).currentStock).toBe(7);
        expect(snap.ledger.filter((l) => l.reason === 'order_cancel_reversal')).toHaveLength(3);

        // Wastage & physical stock count variance check on milk
        const wasteRes = await adjustIngredientRoute(
            makeReq(`http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients/${milkId}`, {
                method: 'POST',
                token: managerOnToken,
                body: { action: 'wastage', quantity: 100, inputUnit: 'ml', notes: 'Spilled jug' },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', ingredientId: milkId }) }
        );
        expect(wasteRes.status).toBe(200);
        expect((await wasteRes.json()).ingredient.currentStock).toBe(1600);

        const countRes = await adjustIngredientRoute(
            makeReq(`http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients/${milkId}`, {
                method: 'POST',
                token: ownerOnToken,
                body: { action: 'physical_count', actualStock: 1550, inputUnit: 'ml', notes: 'Night closing audit' },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', ingredientId: milkId }) }
        );
        expect(countRes.status).toBe(200);
        const countBody = await countRes.json();
        expect(countBody.variance).toEqual({
            theoreticalStock: 1600,
            actualStock: 1550,
            variance: -50,
            status: 'shortage',
        });
        expect(countBody.ingredient.currentStock).toBe(1550);
    });

    it('prevents double-deduction under simultaneous updates and never creates reversals for un-deducted cancelled orders', async () => {
        // 1. Place order & run simultaneous paid + completed + direct deduct calls
        const orderRes = await createOrderRoute(
            makeReq('http://localhost:3000/api/orders', {
                method: 'POST',
                ip: '203.0.113.40',
                body: {
                    cafeId: 'CAFE_R3_ON',
                    tableId: 'tbl-r3-on-1',
                    items: [{ itemId: 'item-r3-esp', quantity: 1 }],
                    paymentMethod: 'counter',
                },
            })
        );
        expect(orderRes.status).toBe(201);
        const order = await orderRes.json();

        const [r1, r2, d1, d2] = await Promise.all([
            updateOrderStatusRoute(
                makeReq(`http://localhost:3000/api/orders/CAFE_R3_ON/${order.id}/status`, {
                    method: 'PATCH',
                    token: ownerOnToken,
                    body: { paymentStatus: 'paid' },
                }),
                { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', orderId: order.id }) }
            ),
            updateOrderStatusRoute(
                makeReq(`http://localhost:3000/api/orders/CAFE_R3_ON/${order.id}/status`, {
                    method: 'PATCH',
                    token: ownerOnToken,
                    body: { status: 'completed' },
                }),
                { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', orderId: order.id }) }
            ),
            deductOrderIngredients({
                sql: activeSql,
                cafeSlug: 'CAFE_R3_ON',
                order,
                actor: 'concurrent-test-1',
            }),
            deductOrderIngredients({
                sql: activeSql,
                cafeSlug: 'CAFE_R3_ON',
                order,
                actor: 'concurrent-test-2',
            }),
        ]);
        expect([200, 409]).toContain(r1.status);
        expect([200, 409]).toContain(r2.status);
        expect(r1.status === 200 || r2.status === 200).toBe(true);
        const totalConcurrentInserts = Number(d1.deductedIngredients || 0) + Number(d2.deductedIngredients || 0);
        expect(totalConcurrentInserts).toBeLessThanOrEqual(2);

        // 2. Place another pending order and cancel WITHOUT paying/completing first -> zero ledger rows created
        const unDeductedRes = await createOrderRoute(
            makeReq('http://localhost:3000/api/orders', {
                method: 'POST',
                ip: '203.0.113.41',
                body: {
                    cafeId: 'CAFE_R3_ON',
                    tableId: 'tbl-r3-on-1',
                    items: [{ itemId: 'item-r3-cap', quantity: 1 }],
                    paymentMethod: 'counter',
                },
            })
        );
        expect(unDeductedRes.status).toBe(201);
        const unDeductedOrder = await unDeductedRes.json();

        const cancelPendingRes = await updateOrderStatusRoute(
            makeReq(`http://localhost:3000/api/orders/CAFE_R3_ON/${unDeductedOrder.id}/status`, {
                method: 'PATCH',
                token: ownerOnToken,
                body: { status: 'cancelled' },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', orderId: unDeductedOrder.id }) }
        );
        expect(cancelPendingRes.status).toBe(200);

        const snapRes = await listIngredientsRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients', { token: ownerOnToken }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON' }) }
        );
        const snap = await snapRes.json();
        // Only 1 Espresso deducted: 1910 - 18 = 1892 beans, milk stays 1550, cups 7 - 1 = 6
        expect(snap.ingredients.find((i) => i.id === beansId).currentStock).toBe(1892);
        expect(snap.ingredients.find((i) => i.id === milkId).currentStock).toBe(1550);
        expect(snap.ingredients.find((i) => i.id === cupsId).currentStock).toBe(6);
        expect(snap.ledger.filter((l) => l.refId.startsWith(`${unDeductedOrder.id}:`))).toHaveLength(0);
    });

    it('falls back safely in getCafeBySlug when columns from 009 or 012 are missing (42703)', async () => {
        const savedSql = activeSql;
        try {
            let calls = 0;
            activeSql = async (...args) => {
                calls += 1;
                const queryText = String(args?.[0]?.join?.('') || '');
                if (queryText.includes('recipe_inventory_enabled') || queryText.includes('COALESCE(address')) {
                    const err = new Error('column does not exist');
                    err.code = '42703';
                    throw err;
                }
                return [
                    {
                        id: 'legacy-1',
                        slug: 'LEGACY_CAFE',
                        name: 'Legacy Cafe',
                        logo_url: null,
                        theme: 'japandi',
                        upi_id: '',
                        upi_payee_name: '',
                        order_code_enabled: false,
                        gst_enabled: false,
                        gstin: '',
                        gst_rate: 5,
                        created_at: new Date().toISOString(),
                    },
                ];
            };

            const cafe = await getCafeBySlug('LEGACY_CAFE');
            expect(cafe).not.toBeNull();
            expect(cafe.slug).toBe('LEGACY_CAFE');
            expect(cafe.address).toBe('');
            expect(cafe.recipeInventoryEnabled).toBe(false);
            expect(calls).toBeGreaterThanOrEqual(2);
        } finally {
            activeSql = savedSql;
        }
    });

    it('records failed deduction/reversal without failing order updates and allows idempotent owner/manager retry', async () => {
        const orderRes = await createOrderRoute(
            makeReq('http://localhost:3000/api/orders', {
                method: 'POST',
                ip: '203.0.113.50',
                body: {
                    cafeId: 'CAFE_R3_ON',
                    tableId: 'tbl-r3-on-1',
                    items: [{ itemId: 'item-r3-esp', quantity: 1 }],
                    paymentMethod: 'counter',
                },
            })
        );
        expect(orderRes.status).toBe(201);
        const order = await orderRes.json();

        // 1. Force transaction failure during stock deduction
        const origTx = activeSql.transaction;
        activeSql.transaction = async () => {
            const err = new Error('Simulated transient stock transaction failure');
            err.code = '40001';
            throw err;
        };
        try {
            const payRes = await updateOrderStatusRoute(
                makeReq(`http://localhost:3000/api/orders/CAFE_R3_ON/${order.id}/status`, {
                    method: 'PATCH',
                    token: ownerOnToken,
                    body: { paymentStatus: 'paid' },
                }),
                { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', orderId: order.id }) }
            );
            // Order status update MUST NOT fail because of stock failure
            expect(payRes.status).toBe(200);
            expect((await payRes.json()).paymentStatus).toBe('paid');
        } finally {
            activeSql.transaction = origTx;
        }

        let invRes = await listIngredientsRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients', { token: managerOnToken }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON' }) }
        );
        expect(invRes.status).toBe(200);
        let invBody = await invRes.json();
        const deductFail = invBody.syncFailures.find((f) => f.orderId === order.id && f.operation === 'deduct');
        expect(deductFail).toBeTruthy();
        expect(deductFail.status).toBe('pending');

        // Staff is forbidden (403) from retrying sync failures
        const staffRetry = await retrySyncFailureRoute(
            makeReq(`http://localhost:3000/api/inventory/CAFE_R3_ON/sync-failures/${deductFail.id}/retry`, {
                method: 'POST',
                token: staffOnToken,
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', failureId: deductFail.id }) }
        );
        expect(staffRetry.status).toBe(403);

        // Manager retries -> deducts stock cleanly and marks failure resolved
        const mgrRetry = await retrySyncFailureRoute(
            makeReq(`http://localhost:3000/api/inventory/CAFE_R3_ON/sync-failures/${deductFail.id}/retry`, {
                method: 'POST',
                token: managerOnToken,
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', failureId: deductFail.id }) }
        );
        expect(mgrRetry.status).toBe(200);
        const mgrRetryBody = await mgrRetry.json();
        expect(mgrRetryBody.resolved).toBe(true);
        expect(mgrRetryBody.result.affectedIngredients).toBe(2);

        // Repeat retry is idempotent (0 deductions)
        const repeatRetry = await retrySyncFailureRoute(
            makeReq(`http://localhost:3000/api/inventory/CAFE_R3_ON/sync-failures/${deductFail.id}/retry`, {
                method: 'POST',
                token: managerOnToken,
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', failureId: deductFail.id }) }
        );
        expect(repeatRetry.status).toBe(200);
        expect((await repeatRetry.json()).result.affectedIngredients).toBe(0);

        invRes = await listIngredientsRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients', { token: ownerOnToken }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON' }) }
        );
        invBody = await invRes.json();
        expect(invBody.syncFailures.filter((f) => f.orderId === order.id)).toHaveLength(0);
        expect(invBody.ingredients.find((i) => i.id === beansId).currentStock).toBe(1874);
        expect(invBody.ingredients.find((i) => i.id === cupsId).currentStock).toBe(5);

        // 2. Force transaction failure during cancel reversal -> order cancel still succeeds
        activeSql.transaction = async () => {
            const err = new Error('Simulated transient cancel reversal failure');
            err.code = '40001';
            throw err;
        };
        try {
            const cancelRes = await updateOrderStatusRoute(
                makeReq(`http://localhost:3000/api/orders/CAFE_R3_ON/${order.id}/status`, {
                    method: 'PATCH',
                    token: ownerOnToken,
                    body: { status: 'cancelled' },
                }),
                { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', orderId: order.id }) }
            );
            expect(cancelRes.status).toBe(200);
            expect((await cancelRes.json()).status).toBe('cancelled');
        } finally {
            activeSql.transaction = origTx;
        }

        invRes = await listIngredientsRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients', { token: ownerOnToken }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON' }) }
        );
        invBody = await invRes.json();
        const revFail = invBody.syncFailures.find((f) => f.orderId === order.id && f.operation === 'reverse');
        expect(revFail).toBeTruthy();

        const retryRev = await retrySyncFailureRoute(
            makeReq(`http://localhost:3000/api/inventory/CAFE_R3_ON/sync-failures/${revFail.id}/retry`, {
                method: 'POST',
                token: ownerOnToken,
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON', failureId: revFail.id }) }
        );
        expect(retryRev.status).toBe(200);
        expect((await retryRev.json()).resolved).toBe(true);

        invRes = await listIngredientsRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_R3_ON/ingredients', { token: ownerOnToken }),
            { params: Promise.resolve({ cafeId: 'CAFE_R3_ON' }) }
        );
        invBody = await invRes.json();
        expect(invBody.ingredients.find((i) => i.id === beansId).currentStock).toBe(1892);
        expect(invBody.ingredients.find((i) => i.id === cupsId).currentStock).toBe(6);
        expect(invBody.syncFailures).toHaveLength(0);
    });
});
