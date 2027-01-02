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
const { POST: platformLogin } = await import('@/app/api/superadmin/login/route.js');
const { GET: exportCafeRoute } = await import('@/app/api/cafe/export/route.js');
const { GET: exportInventoryRoute } = await import('@/app/api/inventory/[cafeId]/export/route.js');
const { GET: superReportsRoute } = await import('@/app/api/superadmin/cafes/[slug]/reports/route.js');

function extractCookie(res, name) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(new RegExp(`${name}=([^;]+)`));
    return match ? match[1] : '';
}

function makeReq(url, { method = 'GET', token, platformToken, body, ip = '198.51.100.210' } = {}) {
    const headers = new Headers({ origin: 'http://localhost:3000', 'x-forwarded-for': ip });
    if (token) headers.set('cookie', `token=${token}`);
    if (platformToken) headers.set('cookie', `platform_token=${platformToken}`);
    if (body !== undefined) headers.set('content-type', 'application/json');
    return new Request(url, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
}

describe('P2-6: Bounded export pagination & explicit truncation metadata (PGlite)', () => {
    let pg;
    let ownerToken;
    let platformToken;

    beforeAll(async () => {
        process.env.JWT_SECRET = 'export_test_jwt_secret_min_32_chars!';
        process.env.PLATFORM_JWT_SECRET = 'export_test_platform_secret_min_32!';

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

        const hash = bcrypt.hashSync('ExportPass!123', 4);
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, token_version)
            VALUES ('c-exp1', 'EXPCAFE', 'Export Cafe', ${hash}, 1)
        `;
        await activeSql`
            INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, is_active, token_version)
            VALUES ('u-exp-own', 'EXPCAFE', 'Export Owner', 'owner', ${hash}, 'owner', true, 1)
        `;
        await activeSql`
            INSERT INTO platform_admins (id, email, name, password_hash, role, is_active, token_version)
            VALUES ('pa-exp', 'export@cafechaska.test', 'Export Admin', ${hash}, 'super_admin', true, 1)
        `;

        await activeSql`INSERT INTO cafe_tables (id, cafe_id, table_number) VALUES ('t-exp1', 'EXPCAFE', 'T1')`;
        for (let i = 1; i <= 5; i++) {
            await activeSql`
                INSERT INTO orders (id, cafe_id, table_id, table_number, items, total_amount, payment_method, payment_status, status, created_at)
                VALUES (
                    ${`ord-exp-${i}`},
                    'EXPCAFE',
                    't-exp1',
                    'T1',
                    ${JSON.stringify([{ itemId: 'mi1', name: 'Tea', price: 50, quantity: 1 }])}::jsonb,
                    50,
                    'counter',
                    'paid',
                    'completed',
                    NOW() - (${i} * INTERVAL '1 minute')
                )
            `;
            const entryDate = `2026-12-0${i}`;
            await activeSql`
                INSERT INTO daily_inventory (id, cafe_id, entry_date, item_name, item_key, unit, opening_stock, purchased_stock, closing_stock, used_stock)
                VALUES (
                    ${`inv-exp-${i}`},
                    'EXPCAFE',
                    ${entryDate}::date,
                    'Milk',
                    'milk',
                    'l',
                    10,
                    0,
                    8,
                    2
                )
            `;
        }

        const cafeLogin = await loginRoute(
            makeReq('http://localhost:3000/api/auth/login', {
                method: 'POST',
                body: { cafeId: 'EXPCAFE', password: 'ExportPass!123' },
            })
        );
        ownerToken = extractCookie(cafeLogin, 'token');

        const pLogin = await platformLogin(
            makeReq('http://localhost:3000/api/superadmin/login', {
                method: 'POST',
                body: { email: 'export@cafechaska.test', password: 'ExportPass!123' },
            })
        );
        platformToken = extractCookie(pLogin, 'platform_token');
    }, 30000);

    afterAll(async () => {
        await pg?.close();
    });

    it('paginates /api/cafe/export orders cleanly and emits X-Orders-Truncated metadata', async () => {
        const page1Res = await exportCafeRoute(
            makeReq('http://localhost:3000/api/cafe/export?ordersLimit=3&ordersOffset=0', { token: ownerToken })
        );
        expect(page1Res.status).toBe(200);
        expect(page1Res.headers.get('cache-control')).toBe('private, no-store');
        expect(page1Res.headers.get('x-orders-truncated')).toBe('true');
        expect(page1Res.headers.get('x-orders-next-offset')).toBe('3');
        const page1 = await page1Res.json();
        expect(page1.orders).toHaveLength(3);
        expect(page1.pagination.orders).toEqual({
            limit: 3,
            offset: 0,
            returned: 3,
            hasMore: true,
            truncated: true,
            nextOffset: 3,
        });

        const page2Res = await exportCafeRoute(
            makeReq('http://localhost:3000/api/cafe/export?ordersLimit=3&ordersOffset=3', { token: ownerToken })
        );
        expect(page2Res.status).toBe(200);
        expect(page2Res.headers.get('x-orders-truncated')).toBe('false');
        expect(page2Res.headers.get('x-orders-next-offset')).toBeNull();
        const page2 = await page2Res.json();
        expect(page2.orders).toHaveLength(2);
        const ids1 = new Set(page1.orders.map((o) => o.id));
        expect(page2.orders.some((o) => ids1.has(o.id))).toBe(false);
    });

    it('paginates /api/inventory/[cafeId]/export CSV cleanly with truncation headers', async () => {
        const res1 = await exportInventoryRoute(
            makeReq('http://localhost:3000/api/inventory/EXPCAFE/export?limit=2&offset=0', { token: ownerToken }),
            { params: Promise.resolve({ cafeId: 'EXPCAFE' }) }
        );
        expect(res1.status).toBe(200);
        expect(res1.headers.get('cache-control')).toBe('private, no-store');
        expect(res1.headers.get('x-export-truncated')).toBe('true');
        expect(res1.headers.get('x-export-returned')).toBe('2');
        expect(res1.headers.get('x-export-next-offset')).toBe('2');
        const csv1 = await res1.text();
        expect(csv1.trim().split('\n')).toHaveLength(3); // header + 2 rows

        const res3 = await exportInventoryRoute(
            makeReq('http://localhost:3000/api/inventory/EXPCAFE/export?limit=2&offset=4', { token: ownerToken }),
            { params: Promise.resolve({ cafeId: 'EXPCAFE' }) }
        );
        expect(res3.status).toBe(200);
        expect(res3.headers.get('x-export-truncated')).toBe('false');
        expect(res3.headers.get('x-export-returned')).toBe('1');
        expect(res3.headers.get('x-export-next-offset')).toBeNull();
    });

    it('paginates /api/superadmin/cafes/[slug]/reports across preview and CSV with truncation metadata', async () => {
        const prevRes = await superReportsRoute(
            makeReq('http://localhost:3000/api/superadmin/cafes/EXPCAFE/reports?reportType=orders&format=preview&limit=2&offset=0', {
                platformToken,
            }),
            { params: Promise.resolve({ slug: 'EXPCAFE' }) }
        );
        expect(prevRes.status).toBe(200);
        expect(prevRes.headers.get('cache-control')).toBe('private, no-store');
        expect(prevRes.headers.get('x-report-truncated')).toBe('true');
        expect(prevRes.headers.get('x-report-next-offset')).toBe('2');
        const prevJson = await prevRes.json();
        expect(prevJson.rows).toHaveLength(2);
        expect(prevJson.pagination.truncated).toBe(true);
        expect(prevJson.pagination.nextOffset).toBe(2);

        const csvRes = await superReportsRoute(
            makeReq('http://localhost:3000/api/superadmin/cafes/EXPCAFE/reports?reportType=orders&format=csv&limit=2&offset=4', {
                platformToken,
            }),
            { params: Promise.resolve({ slug: 'EXPCAFE' }) }
        );
        expect(csvRes.status).toBe(200);
        expect(csvRes.headers.get('x-report-truncated')).toBe('false');
        expect(csvRes.headers.get('x-report-returned')).toBe('1');
    });
});
