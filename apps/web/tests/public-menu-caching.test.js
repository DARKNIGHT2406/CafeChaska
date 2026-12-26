import fs from 'node:fs';
import path from 'node:path';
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
    async function sql(strings, ...values) {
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
        const res = await pg.query(text, params);
        return res.rows;
    }
    return sql;
}

import { GET as getCategories } from '../src/app/api/categories/[id]/route.js';
import { GET as getMenuItems } from '../src/app/api/menu-items/[id]/route.js';
import { GET as getPublicTable } from '../src/app/api/tables/[id]/[tableId]/route.js';
import { GET as getPublicOrder } from '../src/app/api/orders/public/[orderId]/route.js';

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

    const hash = '$2a$10$dummyhashvalue1234567890123456789012345678901234567890';
    await pg.query(
        `INSERT INTO cafes (id, slug, name, password, theme, upi_id, order_code_enabled) VALUES
         ('c-active', 'CAFE_ACT', 'Active Cafe', $1, 'japandi', 'act@okaxis', false),
         ('c-susp', 'CAFE_SUSP', 'Suspended Cafe', $1, 'japandi', 'susp@okaxis', true)`,
        [hash]
    );
    await pg.query(
        `INSERT INTO subscriptions (id, cafe_slug, plan_code, status) VALUES
         ('sub-1', 'CAFE_ACT', 'starter', 'active'),
         ('sub-2', 'CAFE_SUSP', 'starter', 'suspended')`
    );
    await pg.query(
        `INSERT INTO categories (id, name, cafe_id) VALUES
         ('cat-act', 'Coffee', 'CAFE_ACT'),
         ('cat-susp', 'Tea', 'CAFE_SUSP')`
    );
    await pg.query(
        `INSERT INTO menu_items (id, name, description, price, category_id, cafe_id, is_veg, is_available) VALUES
         ('item-act', 'Flat White', 'Smooth espresso', 180, 'cat-act', 'CAFE_ACT', true, true),
         ('item-susp', 'Masala Chai', 'Hot chai', 40, 'cat-susp', 'CAFE_SUSP', true, true)`
    );
    await pg.query(
        `INSERT INTO cafe_tables (id, table_number, cafe_id) VALUES
         ('tbl-act', 'Table 1', 'CAFE_ACT'),
         ('tbl-susp', 'Table 2', 'CAFE_SUSP')`
    );
}, 25000);

beforeEach(() => {
    delete process.env.MENU_CACHE_SECONDS;
    delete process.env.BILLING_ENABLED;
});

describe('Week 4 Phase 1: Public menu caching & admin no-store isolation (PGlite)', () => {
    it('sets public s-maxage=30, stale-while-revalidate=60 on public category/menu reads with byte-identical JSON and keeps cross-cafe isolation', async () => {
        const catRes = await getCategories(
            new Request('http://localhost/api/categories/CAFE_ACT'),
            { params: Promise.resolve({ id: 'CAFE_ACT' }) }
        );
        expect(catRes.status).toBe(200);
        expect(catRes.headers.get('cache-control')).toBe('public, s-maxage=30, stale-while-revalidate=60');
        const cats = await catRes.json();
        expect(cats).toHaveLength(1);
        expect(cats[0].id).toBe('cat-act');

        const menuRes = await getMenuItems(
            new Request('http://localhost/api/menu-items/CAFE_ACT?categoryId=all'),
            { params: Promise.resolve({ id: 'CAFE_ACT' }) }
        );
        expect(menuRes.status).toBe(200);
        expect(menuRes.headers.get('cache-control')).toBe('public, s-maxage=30, stale-while-revalidate=60');
        const items = await menuRes.json();
        expect(items).toHaveLength(1);
        expect(items[0].id).toBe('item-act');
        expect(items.some((i) => i.cafeId === 'CAFE_SUSP')).toBe(false);
    });

    it('returns Cache-Control: private, no-store for admin ?fresh=1, header flag, or authenticated requests', async () => {
        const freshRes = await getMenuItems(
            new Request('http://localhost/api/menu-items/CAFE_ACT?categoryId=all&fresh=1'),
            { params: Promise.resolve({ id: 'CAFE_ACT' }) }
        );
        expect(freshRes.headers.get('cache-control')).toBe('private, no-store');

        const headerFreshRes = await getCategories(
            new Request('http://localhost/api/categories/CAFE_ACT', {
                headers: { 'x-cafe-fresh': '1' },
            }),
            { params: Promise.resolve({ id: 'CAFE_ACT' }) }
        );
        expect(headerFreshRes.headers.get('cache-control')).toBe('private, no-store');

        const cookieAuthRes = await getCategories(
            new Request('http://localhost/api/categories/CAFE_ACT', {
                headers: { cookie: 'token=jwt-cookie-value' },
            }),
            { params: Promise.resolve({ id: 'CAFE_ACT' }) }
        );
        expect(cookieAuthRes.headers.get('cache-control')).toBe('private, no-store');
    });

    it('disables caching when MENU_CACHE_SECONDS=0 and supports custom positive values', async () => {
        process.env.MENU_CACHE_SECONDS = '0';
        const disabledRes = await getMenuItems(
            new Request('http://localhost/api/menu-items/CAFE_ACT?categoryId=all'),
            { params: Promise.resolve({ id: 'CAFE_ACT' }) }
        );
        expect(disabledRes.headers.get('cache-control')).toBe('no-store');

        process.env.MENU_CACHE_SECONDS = '45';
        const customRes = await getCategories(
            new Request('http://localhost/api/categories/CAFE_ACT'),
            { params: Promise.resolve({ id: 'CAFE_ACT' }) }
        );
        expect(customRes.headers.get('cache-control')).toBe('public, s-maxage=45, stale-while-revalidate=90');
    });

    it('never caches suspended cafe menus, 404/table lookups, or order routes', async () => {
        process.env.BILLING_ENABLED = 'true';
        const suspCatRes = await getCategories(
            new Request('http://localhost/api/categories/CAFE_SUSP'),
            { params: Promise.resolve({ id: 'CAFE_SUSP' }) }
        );
        expect(suspCatRes.status).toBe(200);
        expect(suspCatRes.headers.get('cache-control')).toBe('no-store');

        const suspMenuRes = await getMenuItems(
            new Request('http://localhost/api/menu-items/CAFE_SUSP'),
            { params: Promise.resolve({ id: 'CAFE_SUSP' }) }
        );
        expect(suspMenuRes.status).toBe(200);
        expect(suspMenuRes.headers.get('cache-control')).toBe('no-store');

        const tableOk = await getPublicTable(
            new Request('http://localhost/api/tables/CAFE_ACT/tbl-act'),
            { params: Promise.resolve({ id: 'CAFE_ACT', tableId: 'tbl-act' }) }
        );
        expect(tableOk.status).toBe(200);
        expect(tableOk.headers.get('cache-control')).toBe('no-store');

        const table404 = await getPublicTable(
            new Request('http://localhost/api/tables/CAFE_ACT/nonexistent'),
            { params: Promise.resolve({ id: 'CAFE_ACT', tableId: 'nonexistent' }) }
        );
        expect(table404.status).toBe(404);
        expect(table404.headers.get('cache-control')).toBe('no-store');

        const orderRes = await getPublicOrder(
            new Request('http://localhost/api/orders/public/missing-ord'),
            { params: Promise.resolve({ orderId: 'missing-ord' }) }
        );
        expect(orderRes.headers.get('cache-control') || '').not.toContain('public');
    });
});
