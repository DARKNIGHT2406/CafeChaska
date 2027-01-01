import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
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

const {
    deductOrderIngredients,
    reverseOrderIngredientDeduction,
    retryFailedRecipeSync,
    syncRecipeInventoryOnOrderUpdate,
} = await import('@/lib/recipeOrderDeduction');
const { POST: loginRoute } = await import('@/app/api/auth/login/route.js');
const { POST: adjustIngredientRoute } = await import('@/app/api/inventory/[cafeId]/ingredients/[ingredientId]/route.js');
const { POST: retrySyncRoute } = await import('@/app/api/inventory/[cafeId]/sync-failures/[failureId]/retry/route.js');

function extractCookieToken(res) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/token=([^;]+)/);
    return match ? match[1] : '';
}

function makeReq(url, { method = 'POST', token, body, origin = 'http://localhost:3000', ip = '203.0.113.60' } = {}) {
    const headers = new Headers({
        origin,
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

describe('P1-12: Recipe stock concurrency, sync-failure idempotency & retry locking (PGlite)', () => {
    let pg;
    let ownerToken;
    let staffToken;
    let otherCafeOwnerToken;

    beforeAll(async () => {
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        const migrationsDir = path.resolve(process.cwd(), 'migrations');
        const files = fs
            .readdirSync(migrationsDir)
            .filter((f) => f.endsWith('.sql') && !f.includes('foreign_keys'))
            .sort();
        for (const f of files) {
            for (const stmt of splitSqlStatements(fs.readFileSync(path.join(migrationsDir, f), 'utf8'))) {
                await activeSql.query(stmt);
            }
        }

        const passHash = bcrypt.hashSync('RecipeHardPass123!', 4);
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, recipe_inventory_enabled, token_version)
            VALUES
                ('c-r1', 'REC1', 'Recipe Cafe', ${passHash}, true, 1),
                ('c-r2', 'REC2', 'Other Recipe Cafe', ${passHash}, false, 1)
        `;
        await activeSql`
            INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, is_active, token_version)
            VALUES
                ('u-r1-own', 'REC1', 'Owner 1', 'owner', ${passHash}, 'owner', true, 1),
                ('u-r1-stf', 'REC1', 'Staff 1', 'staff1', ${passHash}, 'staff', true, 1),
                ('u-r2-own', 'REC2', 'Owner 2', 'owner', ${passHash}, 'owner', true, 1)
        `;
        await activeSql`INSERT INTO categories (id, name, cafe_id) VALUES ('cat-r1', 'Coffee', 'REC1')`;
        await activeSql`INSERT INTO menu_items (id, name, price, category_id, cafe_id) VALUES ('mi-latte', 'Latte', 120, 'cat-r1', 'REC1')`;
        await activeSql`INSERT INTO ingredients (id, cafe_id, name, name_key, base_unit, current_stock, low_stock_threshold) VALUES ('ing-milk', 'REC1', 'Milk', 'milk', 'ml', 1000, 100)`;
        await activeSql`INSERT INTO menu_item_recipes (id, cafe_id, menu_item_id, ingredient_id, quantity_per_unit) VALUES ('rec-1', 'REC1', 'mi-latte', 'ing-milk', 200)`;

        await activeSql`INSERT INTO categories (id, name, cafe_id) VALUES ('cat-r2', 'Tea', 'REC2')`;
        await activeSql`INSERT INTO menu_items (id, name, price, category_id, cafe_id) VALUES ('mi-tea', 'Chai', 40, 'cat-r2', 'REC2')`;
        await activeSql`INSERT INTO ingredients (id, cafe_id, name, name_key, base_unit, current_stock, low_stock_threshold) VALUES ('ing-tea', 'REC2', 'Tea Leaves', 'tea leaves', 'g', 500, 50)`;
        await activeSql`INSERT INTO menu_item_recipes (id, cafe_id, menu_item_id, ingredient_id, quantity_per_unit) VALUES ('rec-2', 'REC2', 'mi-tea', 'ing-tea', 10)`;

        ownerToken = extractCookieToken(
            await loginRoute(makeReq('http://localhost:3000/api/auth/login', { body: { cafeId: 'REC1', password: 'RecipeHardPass123!' } }))
        );
        staffToken = extractCookieToken(
            await loginRoute(makeReq('http://localhost:3000/api/auth/login', { body: { cafeId: 'REC1', username: 'staff1', password: 'RecipeHardPass123!' } }))
        );
        otherCafeOwnerToken = extractCookieToken(
            await loginRoute(makeReq('http://localhost:3000/api/auth/login', { body: { cafeId: 'REC2', password: 'RecipeHardPass123!' } }))
        );
    }, 30000);

    afterAll(async () => {
        await pg?.close();
    });

    it('keeps recipe_inventory_enabled=false as a zero-change no-op', async () => {
        await activeSql`
            INSERT INTO orders (id, cafe_id, table_id, items, total_amount, payment_status, status)
            VALUES ('ord-off-1', 'REC2', 't1', ${JSON.stringify([{ itemId: 'mi-tea', quantity: 2 }])}::jsonb, 80, 'paid', 'confirmed')
        `;
        await syncRecipeInventoryOnOrderUpdate({
            sql: activeSql,
            cafeSlug: 'REC2',
            order: { id: 'ord-off-1', paymentStatus: 'paid', status: 'confirmed', items: [{ itemId: 'mi-tea', quantity: 2 }] },
            actor: 'owner',
        });
        const [ing] = await activeSql`SELECT current_stock FROM ingredients WHERE id = 'ing-tea'`;
        expect(Number(ing.current_stock)).toBe(500);
    });

    it('serializes physical_count against concurrent purchase/deduction so stock_ledger sum matches current_stock', async () => {
        await activeSql`UPDATE ingredients SET current_stock = 1000 WHERE id = 'ing-milk'`;
        await activeSql`DELETE FROM stock_ledger WHERE cafe_id = 'REC1'`;

        // Seed opening ledger equivalent so SUM(change_qty) from 0 matches final stock
        await activeSql`
            INSERT INTO stock_ledger (id, cafe_id, ingredient_id, change_qty, balance_after, reason, notes, created_by)
            VALUES ('open-milk', 'REC1', 'ing-milk', 1000, 1000, 'purchase', 'Opening seed', 'owner')
        `;

        // Concurrent physical_count (set to 850) + purchase (+300)
        const [countRes, purchaseRes] = await Promise.all([
            adjustIngredientRoute(
                makeReq('http://localhost:3000/api/inventory/REC1/ingredients/ing-milk', {
                    token: ownerToken,
                    body: { action: 'physical_count', actualStock: 850, inputUnit: 'ml' },
                }),
                { params: Promise.resolve({ cafeId: 'REC1', ingredientId: 'ing-milk' }) }
            ),
            adjustIngredientRoute(
                makeReq('http://localhost:3000/api/inventory/REC1/ingredients/ing-milk', {
                    token: ownerToken,
                    body: { action: 'purchase', quantity: 300, inputUnit: 'ml' },
                }),
                { params: Promise.resolve({ cafeId: 'REC1', ingredientId: 'ing-milk' }) }
            ),
        ]);
        expect(countRes.status).toBe(200);
        expect(purchaseRes.status).toBe(200);

        const [ingAfter] = await activeSql`SELECT current_stock FROM ingredients WHERE id = 'ing-milk'`;
        const [ledgerSum] = await activeSql`
            SELECT ROUND(SUM(change_qty)::numeric, 3) AS total
            FROM stock_ledger
            WHERE cafe_id = 'REC1' AND ingredient_id = 'ing-milk'
        `;
        // Regardless of which serialized first, SUM(change_qty) MUST equal current_stock cleanly (zero lost-update drift)
        expect(Number(ledgerSum.total)).toBe(Number(ingAfter.current_stock));
    });

    it('never leaves a cancelled order deducted without reversal under concurrent deduct-vs-cancel', async () => {
        await activeSql`UPDATE ingredients SET current_stock = 1000 WHERE id = 'ing-milk'`;
        await activeSql`
            INSERT INTO orders (id, cafe_id, table_id, items, total_amount, payment_status, status)
            VALUES ('ord-race-inv', 'REC1', 't1', ${JSON.stringify([{ itemId: 'mi-latte', quantity: 2 }])}::jsonb, 240, 'paid', 'confirmed')
        `;

        // Race: deduct runs while order transitions to cancelled & calls reverseOrderIngredientDeduction
        await Promise.all([
            deductOrderIngredients({
                sql: activeSql,
                cafeSlug: 'REC1',
                order: { id: 'ord-race-inv', items: [{ itemId: 'mi-latte', quantity: 2 }] },
                actor: 'staff',
            }),
            (async () => {
                await activeSql`UPDATE orders SET status = 'cancelled' WHERE id = 'ord-race-inv'`;
                await reverseOrderIngredientDeduction({
                    sql: activeSql,
                    cafeSlug: 'REC1',
                    orderId: 'ord-race-inv',
                    actor: 'owner',
                });
            })(),
        ]);

        // Even if deduct committed first and cancel ran after, OR cancel committed first and deduct saw cancelled:
        // Final stock MUST be 1000 (either 0 net rows or deduct -400 + reversal +400)!
        // Note: if deduct ran AFTER cancel set status='cancelled', deduct saw status='cancelled' and skipped;
        // if deduct committed BEFORE reverse ran, reverse saw order_deduct and reversed it cleanly.
        const [ing] = await activeSql`SELECT current_stock FROM ingredients WHERE id = 'ing-milk'`;
        expect(Number(ing.current_stock)).toBe(1000);
    });

    it('never reopens resolved failures, avoids duplicate reverse failures on cancelled deduct retry, enforces 403/origin & serializes double retry', async () => {
        // 1) Resolved failure must NOT reopen on subsequent record failure
        await activeSql`
            INSERT INTO orders (id, cafe_id, table_id, items, total_amount, payment_status, status)
            VALUES ('ord-fail-1', 'REC1', 't1', ${JSON.stringify([{ itemId: 'mi-latte', quantity: 1 }])}::jsonb, 120, 'paid', 'confirmed')
        `;
        await activeSql`
            INSERT INTO recipe_sync_failures (id, cafe_id, order_id, operation, status, error_code, error_message, attempts)
            VALUES ('fail-resolved-1', 'REC1', 'ord-fail-1', 'deduct', 'resolved', 'err', 'old err', 1)
        `;
        // Simulate another error hitting deduct on ord-fail-1 by temporarily throwing inside sql.transaction
        const origQuery = pg.query.bind(pg);
        pg.query = async (text, params) => {
            if (typeof text === 'string' && text.includes('INSERT INTO stock_ledger')) {
                throw new Error('Transient lock failure');
            }
            return origQuery(text, params);
        };
        try {
            await deductOrderIngredients({
                sql: activeSql,
                cafeSlug: 'REC1',
                order: { id: 'ord-fail-1', items: [{ itemId: 'mi-latte', quantity: 1 }] },
                actor: 'owner',
            });
        } finally {
            pg.query = origQuery;
        }
        const [stillResolved] = await activeSql`SELECT status, attempts FROM recipe_sync_failures WHERE id = 'fail-resolved-1'`;
        expect(stillResolved.status).toBe('resolved');
        expect(stillResolved.attempts).toBe(1);

        // 2) Retrying a cancelled order's failed deduct that encounters an error must NOT insert a second 'reverse' failure row
        await activeSql`
            INSERT INTO orders (id, cafe_id, table_id, items, total_amount, payment_status, status)
            VALUES ('ord-fail-cancel', 'REC1', 't1', ${JSON.stringify([{ itemId: 'mi-latte', quantity: 1 }])}::jsonb, 120, 'paid', 'cancelled')
        `;
        await activeSql`
            INSERT INTO recipe_sync_failures (id, cafe_id, order_id, operation, status, error_code, error_message, attempts)
            VALUES ('fail-deduct-cancel', 'REC1', 'ord-fail-cancel', 'deduct', 'pending', 'deadlock', 'failed earlier', 1)
        `;
        pg.query = async (text, params) => {
            if (typeof text === 'string' && text.includes('locked_order')) {
                throw new Error('Simulated reversal failure');
            }
            return origQuery(text, params);
        };
        try {
            const failRetryRes = await retrySyncRoute(
                makeReq('http://localhost:3000/api/inventory/REC1/sync-failures/fail-deduct-cancel/retry', { token: ownerToken }),
                { params: Promise.resolve({ cafeId: 'REC1', failureId: 'fail-deduct-cancel' }) }
            );
            expect(failRetryRes.status).toBe(502);
        } finally {
            pg.query = origQuery;
        }
        const rowsForOrder = await activeSql`SELECT operation, status, attempts FROM recipe_sync_failures WHERE cafe_id = 'REC1' AND order_id = 'ord-fail-cancel'`;
        expect(rowsForOrder).toHaveLength(1);
        expect(rowsForOrder[0].operation).toBe('deduct');
        expect(rowsForOrder[0].attempts).toBe(2);

        // 3) Strict RBAC: staff 403, cross-tenant 403, cross-origin 403
        expect(
            (await retrySyncRoute(
                makeReq('http://localhost:3000/api/inventory/REC1/sync-failures/fail-deduct-cancel/retry', { token: staffToken }),
                { params: Promise.resolve({ cafeId: 'REC1', failureId: 'fail-deduct-cancel' }) }
            )).status
        ).toBe(403);
        expect(
            (await retrySyncRoute(
                makeReq('http://localhost:3000/api/inventory/REC1/sync-failures/fail-deduct-cancel/retry', { token: otherCafeOwnerToken }),
                { params: Promise.resolve({ cafeId: 'REC1', failureId: 'fail-deduct-cancel' }) }
            )).status
        ).toBe(403);
        expect(
            (await retrySyncRoute(
                makeReq('http://localhost:3000/api/inventory/REC1/sync-failures/fail-deduct-cancel/retry', {
                    token: ownerToken,
                    origin: 'https://evil.example',
                }),
                { params: Promise.resolve({ cafeId: 'REC1', failureId: 'fail-deduct-cancel' }) }
            )).status
        ).toBe(403);

        // 4) Concurrent double-retry serializes: create a pending deduct failure, fire two concurrent retries
        await activeSql`UPDATE ingredients SET current_stock = 1000 WHERE id = 'ing-milk'`;
        await activeSql`
            INSERT INTO orders (id, cafe_id, table_id, items, total_amount, payment_status, status)
            VALUES ('ord-fail-double', 'REC1', 't1', ${JSON.stringify([{ itemId: 'mi-latte', quantity: 1 }])}::jsonb, 120, 'paid', 'confirmed')
        `;
        await activeSql`
            INSERT INTO recipe_sync_failures (id, cafe_id, order_id, operation, status, error_code, error_message, attempts)
            VALUES ('fail-double-1', 'REC1', 'ord-fail-double', 'deduct', 'pending', 'err', 'needs retry', 1)
        `;

        const [r1, r2] = await Promise.all([
            retrySyncRoute(
                makeReq('http://localhost:3000/api/inventory/REC1/sync-failures/fail-double-1/retry', { token: ownerToken }),
                { params: Promise.resolve({ cafeId: 'REC1', failureId: 'fail-double-1' }) }
            ),
            retrySyncRoute(
                makeReq('http://localhost:3000/api/inventory/REC1/sync-failures/fail-double-1/retry', { token: ownerToken }),
                { params: Promise.resolve({ cafeId: 'REC1', failureId: 'fail-double-1' }) }
            ),
        ]);
        const statuses = [r1.status, r2.status].sort();
        expect(statuses).toEqual([200, 409]);

        // Stock deducted strictly once (-200 -> 800)!
        const [finalMilk] = await activeSql`SELECT current_stock FROM ingredients WHERE id = 'ing-milk'`;
        expect(Number(finalMilk.current_stock)).toBe(800);

        const [resolvedRow] = await activeSql`SELECT status, retry_locked_until FROM recipe_sync_failures WHERE id = 'fail-double-1'`;
        expect(resolvedRow.status).toBe('resolved');
        expect(resolvedRow.retry_locked_until).toBeNull();
    });
});
