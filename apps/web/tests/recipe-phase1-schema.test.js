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

const {
    computeStockVariance,
    convertToBaseUnit,
    formatOrderLedgerRefId,
    normalizeBaseUnit,
} = await import('@/lib/recipeInventory');
const { POST: loginRoute } = await import('@/app/api/auth/login/route.js');
const { GET: getSettingsRoute, PATCH: patchSettingsRoute } = await import('@/app/api/cafe/settings/route.js');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const sql001 = fs.readFileSync(path.join(migrationsDir, '001_schema_and_indexes.sql'), 'utf8');
const sql003 = fs.readFileSync(path.join(migrationsDir, '003_cafe_users_and_roles.sql'), 'utf8');
const sql012 = fs.readFileSync(path.join(migrationsDir, '012_recipe_inventory.sql'), 'utf8');

function extractCookieToken(res) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/token=([^;]+)/);
    return match ? match[1] : '';
}

function makeReq(url, { method = 'GET', token, body, ip = '198.51.100.140' } = {}) {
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

describe('Recipe Inventory Phase 1: Schema 012, Unit Conversion, Variance & Cafe Toggle (PGlite)', () => {
    let pg;
    let ownerToken;

    beforeAll(async () => {
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        for (const sqlText of [sql001, sql003, sql012, sql012]) {
            for (const stmt of splitSqlStatements(sqlText)) {
                await activeSql.query(stmt);
            }
        }

        const hash = bcrypt.hashSync('RecipeP1Owner123!', 4);
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, token_version)
            VALUES ('cafe-r1', 'CAFE_R1', 'Recipe Cafe 1', ${hash}, 1)
        `;
        await activeSql`
            INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, is_active, must_change_password, token_version)
            VALUES ('owner-r1', 'CAFE_R1', 'Owner R1', 'owner', ${hash}, 'owner', true, false, 1)
        `;

        const loginRes = await loginRoute(
            makeReq('http://localhost:3000/api/auth/login', {
                method: 'POST',
                body: { cafeId: 'CAFE_R1', password: 'RecipeP1Owner123!' },
            })
        );
        ownerToken = extractCookieToken(loginRes);
    });

    afterAll(async () => {
        await pg?.close();
    });

    it('converts compatible units to base units (kg->g, l->ml, dozen->pcs) and blocks incompatible units', () => {
        expect(normalizeBaseUnit('g')).toBe('g');
        expect(normalizeBaseUnit('kg')).toBeNull();

        expect(convertToBaseUnit({ quantity: 2.5, inputUnit: 'kg', baseUnit: 'g' })).toEqual({
            valid: true,
            baseQuantity: 2500,
            multiplier: 1000,
            normalizedInputUnit: 'kg',
        });
        expect(convertToBaseUnit({ quantity: 1.25, inputUnit: 'l', baseUnit: 'ml' })).toEqual({
            valid: true,
            baseQuantity: 1250,
            multiplier: 1000,
            normalizedInputUnit: 'l',
        });
        expect(convertToBaseUnit({ quantity: 2, inputUnit: 'dozen', baseUnit: 'pcs' })).toEqual({
            valid: true,
            baseQuantity: 24,
            multiplier: 12,
            normalizedInputUnit: 'dozen',
        });

        const incompatible = convertToBaseUnit({ quantity: 1, inputUnit: 'kg', baseUnit: 'ml' });
        expect(incompatible.valid).toBe(false);

        const negative = convertToBaseUnit({ quantity: -5, inputUnit: 'g', baseUnit: 'g' });
        expect(negative.valid).toBe(false);

        expect(formatOrderLedgerRefId('ord-1', 'ing-2')).toBe('ord-1:ing-2');
        expect(computeStockVariance({ theoreticalStock: 1000, actualStock: 850 })).toEqual({
            theoreticalStock: 1000,
            actualStock: 850,
            variance: -150,
            status: 'shortage',
        });
    });

    it('defaults recipe_inventory_enabled to false and lets authenticated owner toggle it safely', async () => {
        const initialRes = await getSettingsRoute(
            makeReq('http://localhost:3000/api/cafe/settings', { token: ownerToken })
        );
        expect(initialRes.status).toBe(200);
        const initialJson = await initialRes.json();
        expect(initialJson.cafe.recipeInventoryEnabled).toBe(false);

        const enableRes = await patchSettingsRoute(
            makeReq('http://localhost:3000/api/cafe/settings', {
                method: 'PATCH',
                token: ownerToken,
                body: { cafeId: 'CAFE_R1', recipeInventoryEnabled: true },
            })
        );
        expect(enableRes.status).toBe(200);
        const enableJson = await enableRes.json();
        expect(enableJson.cafe.recipeInventoryEnabled).toBe(true);
    });
});
