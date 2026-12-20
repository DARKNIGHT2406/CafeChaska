import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { splitSqlStatements } from '../scripts/migrate.mjs';

const state = vi.hoisted(() => ({
    sqlImpl: null,
}));

vi.mock('@/lib/db', async () => {
    const actual = await vi.importActual('../src/lib/db.js');
    return {
        ...actual,
        getSql: () => state.sqlImpl,
        ensureSchema: async () => undefined,
    };
});

function buildTaggedSql(pg) {
    function buildQuery(strings, values) {
        let text = '';
        const params = [];
        for (let i = 0; i < strings.length; i++) {
            text += strings[i];
            if (i < values.length) {
                const v = values[i];
                params.push(v === undefined ? null : v instanceof Date ? v.toISOString() : v);
                text += `$${params.length}`;
            }
        }
        return { text, params };
    }

    async function sql(strings, ...values) {
        const { text, params } = buildQuery(strings, values);
        const res = await pg.query(text, params);
        return res.rows;
    }

    sql.transaction = async (callback) => {
        const queued = [];
        const tx = (strings, ...values) => {
            queued.push(buildQuery(strings, values));
            return queued.length - 1;
        };
        await pg.exec('BEGIN');
        try {
            callback(tx);
            const results = [];
            for (const q of queued) {
                const res = await pg.query(q.text, q.params);
                results.push(res.rows);
            }
            await pg.exec('COMMIT');
            return results;
        } catch (err) {
            await pg.exec('ROLLBACK');
            throw err;
        }
    };

    return sql;
}

import { POST as signupPost } from '../src/app/api/auth/signup/route.js';
import { POST as createOrder, getOrderTableRateLimitMax } from '../src/app/api/orders/route.js';
import { deriveDailyOrderCode, getIstDateKey, verifyDailyOrderCode } from '../src/lib/orderCode';

let pg;

beforeAll(async () => {
    pg = new PGlite();
    state.sqlImpl = buildTaggedSql(pg);

    const migrationsDir = path.join(process.cwd(), 'migrations');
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

    // Seed pre-existing legacy cafe with order_code_enabled = false
    const hash = '$2a$10$dummyhashvalue1234567890123456789012345678901234567890';
    await pg.query(
        `INSERT INTO cafes (id, slug, name, password, theme, order_code_enabled) VALUES ($1, 'EXISTING01', 'Existing Cafe', $2, 'japandi', false)`,
        [crypto.randomUUID(), hash]
    );
    await pg.query(
        `INSERT INTO categories (id, name, cafe_id) VALUES ('cat-ex', 'Drinks', 'EXISTING01')`
    );
    await pg.query(
        `INSERT INTO menu_items (id, name, price, category_id, cafe_id, is_available) VALUES ('item-ex', 'Tea', 25, 'cat-ex', 'EXISTING01', true)`
    );
    await pg.query(
        `INSERT INTO cafe_tables (id, table_number, cafe_id) VALUES ('tbl-ex', 'T1', 'EXISTING01')`
    );
}, 25000);

beforeEach(async () => {
    delete process.env.ORDER_CODE_SECRET;
    delete process.env.ORDER_RATE_LIMIT_TABLE_MAX;
    process.env.SIGNUP_ENABLED = 'true';
    await pg.exec('DELETE FROM rate_limits');
    await pg.exec('DELETE FROM orders');
});

describe('Week 4 Phase 3: Fake-order protection defaults & env overrides (PGlite)', () => {
    it('enables order_code_enabled by default for new signup cafes while leaving existing cafes untouched', async () => {
        const res = await signupPost(
            new Request('http://localhost/api/auth/signup', {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'http://localhost',
                    'x-forwarded-for': '203.0.113.55',
                },
                body: JSON.stringify({
                    cafeName: 'Fresh Order Code Cafe',
                    ownerName: 'Aarav Sharma',
                    email: 'aarav.ordercode@example.com',
                    phone: '+919876501234',
                    password: 'strong pass phrase 2026!',
                    acceptTerms: true,
                }),
            })
        );
        expect(res.status).toBe(201);
        const body = await res.json();
        expect(body.cafe.orderCodeEnabled).toBe(true);

        const newCafeRows = await pg.query(`SELECT order_code_enabled FROM cafes WHERE slug = $1`, [body.cafe.slug]);
        expect(newCafeRows.rows[0].order_code_enabled).toBe(true);

        const existingRows = await pg.query(`SELECT order_code_enabled FROM cafes WHERE slug = 'EXISTING01'`);
        expect(existingRows.rows[0].order_code_enabled).toBe(false);
    }, 15000);

    it('derives identical 4-digit daily code when ORDER_CODE_SECRET is unset and changes only when set', () => {
        const fixedDate = new Date('2026-12-20T10:00:00.000Z');
        const dateKey = getIstDateKey(fixedDate);
        const expectedLegacy = (() => {
            const h = crypto
                .createHmac('sha256', `${process.env.JWT_SECRET}:daily-order-code`)
                .update(`EXISTING01:${dateKey}`, 'utf8')
                .digest();
            return String(h.readUInt32BE(0) % 10000).padStart(4, '0');
        })();

        // Unset ORDER_CODE_SECRET -> identical to legacy JWT_SECRET derivation
        const codeDefault = deriveDailyOrderCode('EXISTING01', fixedDate);
        expect(codeDefault).toBe(expectedLegacy);
        expect(codeDefault).toMatch(/^\d{4}$/);
        expect(verifyDailyOrderCode('EXISTING01', codeDefault, fixedDate)).toBe(true);

        // Set ORDER_CODE_SECRET -> switches derivation cleanly without changing format
        process.env.ORDER_CODE_SECRET = 'dedicated-order-code-secret-for-rotation';
        const codeCustom = deriveDailyOrderCode('EXISTING01', fixedDate);
        expect(codeCustom).toMatch(/^\d{4}$/);
        expect(verifyDailyOrderCode('EXISTING01', codeCustom, fixedDate)).toBe(true);
        expect(verifyDailyOrderCode('EXISTING01', codeDefault, fixedDate)).toBe(codeCustom === codeDefault);
    });

    it('honors ORDER_RATE_LIMIT_TABLE_MAX env override while preserving default of 30', async () => {
        expect(getOrderTableRateLimitMax()).toBe(30);

        process.env.ORDER_RATE_LIMIT_TABLE_MAX = '2';
        expect(getOrderTableRateLimitMax()).toBe(2);

        const makeReq = () =>
            new Request('http://localhost/api/orders', {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-forwarded-for': '198.51.100.88',
                },
                body: JSON.stringify({
                    cafeId: 'EXISTING01',
                    tableId: 'tbl-ex',
                    paymentMethod: 'counter',
                    items: [{ itemId: 'item-ex', quantity: 1 }],
                }),
            });

        const r1 = await createOrder(makeReq());
        const r2 = await createOrder(makeReq());
        const r3 = await createOrder(makeReq());
        expect(r1.status).toBe(201);
        expect(r2.status).toBe(201);
        expect(r3.status).toBe(429);
    });
});
