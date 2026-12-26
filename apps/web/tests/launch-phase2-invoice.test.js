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
const { PATCH: patchSettingsRoute, GET: getSettingsRoute } = await import('@/app/api/cafe/settings/route.js');
const { GET: getPublicTableRoute } = await import('@/app/api/tables/[id]/[tableId]/route.js');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const sql001 = fs.readFileSync(path.join(migrationsDir, '001_schema_and_indexes.sql'), 'utf8');
const sql003 = fs.readFileSync(path.join(migrationsDir, '003_cafe_users_and_roles.sql'), 'utf8');
const sql004 = fs.readFileSync(path.join(migrationsDir, '004_owner_contact_and_reset_tokens.sql'), 'utf8');
const sql009 = fs.readFileSync(path.join(migrationsDir, '009_cafe_address.sql'), 'utf8');

function extractCookieToken(res) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/token=([^;]+)/);
    return match ? match[1] : '';
}

function makeReq(url, { method = 'POST', token, body, ip = '203.0.113.82' } = {}) {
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

describe('Launch Fixes Phase 2: Cafe address migration 009 & thermal print stylesheet guards', () => {
    let pg;
    let ownerToken;

    beforeAll(async () => {
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        for (const sqlText of [sql001, sql003, sql004, sql009, sql009]) {
            for (const stmt of splitSqlStatements(sqlText)) {
                await activeSql.query(stmt);
            }
        }

        const hash = bcrypt.hashSync('Phase2OwnerPass123!', 4);
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, token_version)
            VALUES ('cafe-p2', 'CAFE_P2', 'Phase 2 Cafe', ${hash}, 1)
        `;
        await activeSql`
            INSERT INTO cafe_users (id, cafe_id, name, username, email, email_verified_at, password_hash, role, is_active, token_version)
            VALUES ('owner-p2', 'CAFE_P2', 'Owner P2', 'owner', 'owner@p2.example', NOW(), ${hash}, 'owner', true, 1)
        `;
        await activeSql`
            INSERT INTO cafe_tables (id, table_number, cafe_id, qr_code_data)
            VALUES ('tbl-p2', 'T5', 'CAFE_P2', 'qr')
        `;

        const loginRes = await loginRoute(
            makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'CAFE_P2', password: 'Phase2OwnerPass123!' },
            })
        );
        expect(loginRes.status).toBe(200);
        ownerToken = extractCookieToken(loginRes);
    });

    afterAll(async () => {
        await pg?.close();
    });

    it('persists cafe address cleanly in settings and exposes it on public table lookup', async () => {
        const patchRes = await patchSettingsRoute(
            makeReq('http://localhost:3000/api/cafe/settings', {
                method: 'PATCH',
                token: ownerToken,
                body: {
                    name: 'Phase 2 Cafe',
                    address: '14 Connaught Place, New Delhi',
                },
            })
        );
        expect(patchRes.status).toBe(200);
        const patchJson = await patchRes.json();
        expect(patchJson.cafe.address).toBe('14 Connaught Place, New Delhi');

        const getRes = await getSettingsRoute(
            makeReq('http://localhost:3000/api/cafe/settings', {
                method: 'GET',
                token: ownerToken,
            })
        );
        expect(getRes.status).toBe(200);
        const getJson = await getRes.json();
        expect(getJson.cafe.address).toBe('14 Connaught Place, New Delhi');

        const publicTableRes = await getPublicTableRoute(
            makeReq('http://localhost:3000/api/tables/CAFE_P2/tbl-p2', { method: 'GET' }),
            { params: Promise.resolve({ id: 'CAFE_P2', tableId: 'tbl-p2' }) }
        );
        expect(publicTableRes.status).toBe(200);
        const pubJson = await publicTableRes.json();
        expect(pubJson.cafeAddress).toBe('14 Connaught Place, New Delhi');
    });

    it('configures 58mm/80mm compact thermal print CSS without visibility-hidden height bloat or position-absolute clipping', () => {
        const css = fs.readFileSync(path.resolve(process.cwd(), 'src/app/globals.css'), 'utf8');
        expect(css).toContain('body:has(#printable-bill-portal) > *:not(#printable-bill-portal)');
        expect(css).toContain('display: none !important;');
        expect(css).toContain('#printable-bill-sheet[data-paper-size="58mm"]');
        expect(css).toContain('#printable-bill-sheet[data-paper-size="80mm"]');
        expect(css).toContain('position: static !important;');
    });
});
