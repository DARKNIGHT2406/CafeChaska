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
const { GET: listIngredientsRoute, POST: createIngredientRoute } = await import('@/app/api/inventory/[cafeId]/ingredients/route.js');
const { POST: adjustIngredientRoute, DELETE: deleteIngredientRoute } = await import('@/app/api/inventory/[cafeId]/ingredients/[ingredientId]/route.js');
const { GET: getRecipesRoute, PUT: putRecipeRoute } = await import('@/app/api/inventory/[cafeId]/recipes/route.js');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const sql001 = fs.readFileSync(path.join(migrationsDir, '001_schema_and_indexes.sql'), 'utf8');
const sql003 = fs.readFileSync(path.join(migrationsDir, '003_cafe_users_and_roles.sql'), 'utf8');
const sql012 = fs.readFileSync(path.join(migrationsDir, '012_recipe_inventory.sql'), 'utf8');

function extractCookieToken(res) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/token=([^;]+)/);
    return match ? match[1] : '';
}

function makeReq(url, { method = 'GET', token, body, ip = '198.51.100.145' } = {}) {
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

describe('Recipe Inventory Phase 2: Admin Ingredients, Purchase Bills, Wastage, Variance & SOP RBAC (PGlite)', () => {
    let pg;
    let ownerToken;
    let managerToken;
    let staffToken;

    beforeAll(async () => {
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        for (const sqlText of [sql001, sql003, sql012]) {
            for (const stmt of splitSqlStatements(sqlText)) {
                await activeSql.query(stmt);
            }
        }

        const ownerHash = bcrypt.hashSync('RecP2Owner123!', 4);
        const mgrHash = bcrypt.hashSync('RecP2Mgr123!', 4);
        const staffHash = bcrypt.hashSync('RecP2Staff123!', 4);

        await activeSql`
            INSERT INTO cafes (id, slug, name, password, token_version, recipe_inventory_enabled)
            VALUES ('cafe-r2', 'CAFE_R2', 'Recipe Cafe 2', ${ownerHash}, 1, true),
                   ('cafe-r2b', 'CAFE_R2B', 'Other Cafe', ${ownerHash}, 1, false)
        `;
        await activeSql`
            INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, is_active, must_change_password, token_version)
            VALUES
                ('u-r2-o', 'CAFE_R2', 'Owner R2', 'owner', ${ownerHash}, 'owner', true, false, 1),
                ('u-r2-m', 'CAFE_R2', 'Mgr R2', 'mgr2', ${mgrHash}, 'manager', true, false, 1),
                ('u-r2-s', 'CAFE_R2', 'Staff R2', 'staff2', ${staffHash}, 'staff', true, false, 1)
        `;
        await activeSql`INSERT INTO categories (id, name, cafe_id) VALUES ('cat-r2', 'Coffee', 'CAFE_R2')`;
        await activeSql`
            INSERT INTO menu_items (id, name, price, category_id, cafe_id, is_available)
            VALUES ('item-r2-latte', 'Cappuccino', 150, 'cat-r2', 'CAFE_R2', true),
                   ('item-r2-other', 'Other Item', 100, 'cat-r2', 'CAFE_R2B', true)
        `;

        const [oL, mL, sL] = await Promise.all([
            loginRoute(makeReq('http://localhost:3000/api/auth/login', { method: 'POST', body: { cafeId: 'CAFE_R2', password: 'RecP2Owner123!' } })),
            loginRoute(makeReq('http://localhost:3000/api/auth/login', { method: 'POST', body: { cafeId: 'CAFE_R2', username: 'mgr2', password: 'RecP2Mgr123!' } })),
            loginRoute(makeReq('http://localhost:3000/api/auth/login', { method: 'POST', body: { cafeId: 'CAFE_R2', username: 'staff2', password: 'RecP2Staff123!' } })),
        ]);
        ownerToken = extractCookieToken(oL);
        managerToken = extractCookieToken(mL);
        staffToken = extractCookieToken(sL);
    });

    afterAll(async () => {
        await pg?.close();
    });

    it('blocks staff (403), unauthenticated (401), and cross-cafe (403) across ingredients and recipes', async () => {
        expect(
            (await listIngredientsRoute(
                makeReq('http://localhost:3000/api/inventory/CAFE_R2/ingredients'),
                { params: Promise.resolve({ cafeId: 'CAFE_R2' }) }
            )).status
        ).toBe(401);

        expect(
            (await listIngredientsRoute(
                makeReq('http://localhost:3000/api/inventory/CAFE_R2/ingredients', { token: staffToken }),
                { params: Promise.resolve({ cafeId: 'CAFE_R2' }) }
            )).status
        ).toBe(403);

        expect(
            (await createIngredientRoute(
                makeReq('http://localhost:3000/api/inventory/CAFE_R2/ingredients', {
                    method: 'POST',
                    token: staffToken,
                    body: { name: 'Milk', baseUnit: 'ml' },
                }),
                { params: Promise.resolve({ cafeId: 'CAFE_R2' }) }
            )).status
        ).toBe(403);

        expect(
            (await getRecipesRoute(
                makeReq('http://localhost:3000/api/inventory/CAFE_R2/recipes', { token: staffToken }),
                { params: Promise.resolve({ cafeId: 'CAFE_R2' }) }
            )).status
        ).toBe(403);

        expect(
            (await getRecipesRoute(
                makeReq('http://localhost:3000/api/inventory/CAFE_R2B/recipes', { token: ownerToken }),
                { params: Promise.resolve({ cafeId: 'CAFE_R2B' }) }
            )).status
        ).toBe(403);
    });

    it('handles ingredients CRUD, kg/litre purchase bill conversion, wastage, physical count variance, and SOP recipe mapping', async () => {
        // Manager creates Milk (base_unit ml) with 0 initial stock, then records a 5 litre purchase (+5000 ml)
        const milkRes = await createIngredientRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_R2/ingredients', {
                method: 'POST',
                token: managerToken,
                body: { name: 'Whole Milk', baseUnit: 'ml', lowStockThreshold: 1000 },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R2' }) }
        );
        expect(milkRes.status).toBe(201);
        const milk = (await milkRes.json()).ingredient;
        expect(milk.currentStock).toBe(0);

        const purchRes = await adjustIngredientRoute(
            makeReq(`http://localhost:3000/api/inventory/CAFE_R2/ingredients/${milk.id}`, {
                method: 'POST',
                token: managerToken,
                body: { action: 'purchase', quantity: 5, inputUnit: 'l', refId: 'BILL-101' },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R2', ingredientId: milk.id }) }
        );
        expect(purchRes.status).toBe(200);
        expect((await purchRes.json()).ingredient.currentStock).toBe(5000);

        // Record 200 ml wastage -> balance 4800 ml
        const wasteRes = await adjustIngredientRoute(
            makeReq(`http://localhost:3000/api/inventory/CAFE_R2/ingredients/${milk.id}`, {
                method: 'POST',
                token: ownerToken,
                body: { action: 'wastage', quantity: 200, inputUnit: 'ml', notes: 'Spilled batch' },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R2', ingredientId: milk.id }) }
        );
        expect(wasteRes.status).toBe(200);
        expect((await wasteRes.json()).ingredient.currentStock).toBe(4800);

        // Physical stock count in litres: 4.5 l (4500 ml) vs theoretical 4800 ml -> variance -300 ml
        const auditRes = await adjustIngredientRoute(
            makeReq(`http://localhost:3000/api/inventory/CAFE_R2/ingredients/${milk.id}`, {
                method: 'POST',
                token: ownerToken,
                body: { action: 'physical_count', actualStock: 4.5, inputUnit: 'l' },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R2', ingredientId: milk.id }) }
        );
        expect(auditRes.status).toBe(200);
        const auditJson = await auditRes.json();
        expect(auditJson.ingredient.currentStock).toBe(4500);
        expect(auditJson.variance).toEqual({
            theoreticalStock: 4800,
            actualStock: 4500,
            variance: -300,
            status: 'shortage',
        });

        // Map SOP: Cappuccino uses 180 ml Whole Milk per cup
        const putRec = await putRecipeRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_R2/recipes', {
                method: 'PUT',
                token: managerToken,
                body: {
                    menuItemId: 'item-r2-latte',
                    lines: [{ ingredientId: milk.id, quantityPerUnit: 180 }],
                },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R2' }) }
        );
        expect(putRec.status).toBe(200);
        expect((await putRec.json()).recipes).toHaveLength(1);

        // Cross-cafe menuItemId injection blocked
        const badMenuPut = await putRecipeRoute(
            makeReq('http://localhost:3000/api/inventory/CAFE_R2/recipes', {
                method: 'PUT',
                token: ownerToken,
                body: { menuItemId: 'item-r2-other', lines: [] },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R2' }) }
        );
        expect(badMenuPut.status).toBe(404);

        // Deleting ingredient referenced in recipe is blocked (409)
        const delBlocked = await deleteIngredientRoute(
            makeReq(`http://localhost:3000/api/inventory/CAFE_R2/ingredients/${milk.id}`, {
                method: 'DELETE',
                token: ownerToken,
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_R2', ingredientId: milk.id }) }
        );
        expect(delBlocked.status).toBe(409);

        // Verify ledger rows exist for purchase, wastage, and physical_adjustment
        const listJson = await (
            await listIngredientsRoute(
                makeReq('http://localhost:3000/api/inventory/CAFE_R2/ingredients', { token: ownerToken }),
                { params: Promise.resolve({ cafeId: 'CAFE_R2' }) }
            )
        ).json();
        const reasons = listJson.ledger.map((l) => l.reason);
        expect(reasons).toContain('purchase');
        expect(reasons).toContain('wastage');
        expect(reasons).toContain('physical_adjustment');
    });
});
