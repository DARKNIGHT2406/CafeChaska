import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { splitSqlStatements } from '../scripts/migrate.mjs';

const state = vi.hoisted(() => ({
    sqlImpl: null,
    cookieToken: '',
}));

const redirectSpy = vi.hoisted(() =>
    vi.fn((dest) => {
        throw new Error(`NEXT_REDIRECT:${dest}`);
    })
);

vi.mock('@/lib/db', async () => {
    const actual = await vi.importActual('../src/lib/db.js');
    return {
        ...actual,
        getSql: () => state.sqlImpl,
        ensureSchema: async () => undefined,
    };
});

vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name) => (name === 'token' && state.cookieToken ? { value: state.cookieToken } : undefined),
    }),
    headers: async () => new Headers(),
}));

vi.mock('next/navigation', () => ({
    redirect: redirectSpy,
}));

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

import { POST as logoutAllPost } from '../src/app/api/auth/logout-all/route.js';
import { GET as meGet } from '../src/app/api/auth/me/route.js';
import { GET as listOrdersGet } from '../src/app/api/orders/[cafeId]/route.js';
import { loadAuthenticatedCafeSession } from '../src/lib/cafeSession';
import { signCafeToken } from '../src/lib/serverAuth.js';

let pg;

beforeAll(async () => {
    process.env.FRONTEND_URL = 'http://localhost:3000';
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

    const hash = await bcrypt.hash('TestPassPhrase!2026', 10);
    await pg.query(
        `INSERT INTO cafes (id, slug, name, password, theme, token_version) VALUES
         ('c-1', 'CAFE001', 'Cafe One', $1, 'japandi', 1),
         ('c-2', 'CAFE002', 'Cafe Two', $1, 'japandi', 1)`,
        [hash]
    );
    await pg.query(
        `INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, is_active, token_version) VALUES
         ('usr-owner-1', 'CAFE001', 'Owner One', 'owner', $1, 'owner', true, 1),
         ('usr-staff-1', 'CAFE001', 'Staff One', 'staff1', $1, 'staff', true, 1),
         ('usr-owner-2', 'CAFE002', 'Owner Two', 'owner', $1, 'owner', true, 1)`,
        [hash]
    );
}, 25000);

beforeEach(async () => {
    redirectSpy.mockClear();
    state.cookieToken = '';
    await pg.exec(`UPDATE cafe_users SET token_version = 1`);
    await pg.exec(`DELETE FROM cafe_audit_logs`);
});

describe('Week 4 Phase 4: Self-service log out of all devices session revocation (PGlite)', () => {
    it('enforces same-origin and authentication on /api/auth/logout-all', async () => {
        const noOrigin = await logoutAllPost(
            new Request('http://localhost/api/auth/logout-all', { method: 'POST' })
        );
        expect(noOrigin.status).toBe(403);

        const unauth = await logoutAllPost(
            new Request('http://localhost:3000/api/auth/logout-all', {
                method: 'POST',
                headers: { origin: 'http://localhost:3000', host: 'localhost:3000' },
            })
        );
        expect(unauth.status).toBe(401);
    });

    it('revokes all sessions for the calling user across API routes and cafe layout while keeping sibling users active', async () => {
        const ownerOldToken = signCafeToken(
            { id: 'c-1', slug: 'CAFE001', name: 'Cafe One' },
            { id: 'usr-owner-1', role: 'owner', name: 'Owner One', tokenVersion: 1 }
        );
        const staffToken = signCafeToken(
            { id: 'c-1', slug: 'CAFE001', name: 'Cafe One' },
            { id: 'usr-staff-1', role: 'staff', name: 'Staff One', tokenVersion: 1 }
        );

        // Both work before revoke
        const preMe = await meGet(
            new Request('http://localhost/api/auth/me', { headers: { cookie: `token=${ownerOldToken}` } })
        );
        expect(preMe.status).toBe(200);

        // Staff cannot pass owner userId or another cafeId to revoke someone else
        const spoofUserRes = await logoutAllPost(
            new Request('http://localhost:3000/api/auth/logout-all', {
                method: 'POST',
                headers: {
                    origin: 'http://localhost:3000',
                    host: 'localhost:3000',
                    'content-type': 'application/json',
                    cookie: `token=${staffToken}`,
                },
                body: JSON.stringify({ userId: 'usr-owner-1' }),
            })
        );
        expect(spoofUserRes.status).toBe(403);
        expect((await spoofUserRes.json()).message).toContain('only revoke your own');

        const crossCafeRes = await logoutAllPost(
            new Request('http://localhost:3000/api/auth/logout-all', {
                method: 'POST',
                headers: {
                    origin: 'http://localhost:3000',
                    host: 'localhost:3000',
                    'content-type': 'application/json',
                    cookie: `token=${staffToken}`,
                },
                body: JSON.stringify({ cafeId: 'CAFE002' }),
            })
        );
        expect(crossCafeRes.status).toBe(403);
        expect((await crossCafeRes.json()).message).toContain('cross-cafe');

        // Owner revokes all their own sessions
        const revokeRes = await logoutAllPost(
            new Request('http://localhost:3000/api/auth/logout-all', {
                method: 'POST',
                headers: {
                    origin: 'http://localhost:3000',
                    host: 'localhost:3000',
                    'content-type': 'application/json',
                    cookie: `token=${ownerOldToken}`,
                },
                body: JSON.stringify({}),
            })
        );
        expect(revokeRes.status).toBe(200);
        expect(revokeRes.headers.get('set-cookie')).toContain('Max-Age=0');

        // Old owner cookie is rejected on API routes
        const postMeOwner = await meGet(
            new Request('http://localhost/api/auth/me', { headers: { cookie: `token=${ownerOldToken}` } })
        );
        expect(postMeOwner.status).toBe(401);

        const postOrdersOwner = await listOrdersGet(
            new Request('http://localhost/api/orders/CAFE001', { headers: { cookie: `token=${ownerOldToken}` } }),
            { params: Promise.resolve({ cafeId: 'CAFE001' }) }
        );
        expect(postOrdersOwner.status).toBe(401);

        // Old owner cookie is rejected by CafeLayout session loader -> redirects to /login in layout
        const layoutSessionOwner = await loadAuthenticatedCafeSession('CAFE001', ownerOldToken);
        expect(layoutSessionOwner).toBeNull();

        // Staff user of the same cafe stays logged in cleanly on API and CafeLayout!
        const layoutSessionStaff = await loadAuthenticatedCafeSession('CAFE001', staffToken);
        expect(layoutSessionStaff?.user?.id).toBe('usr-staff-1');

        const postOrdersStaff = await listOrdersGet(
            new Request('http://localhost/api/orders/CAFE001', { headers: { cookie: `token=${staffToken}` } }),
            { params: Promise.resolve({ cafeId: 'CAFE001' }) }
        );
        expect(postOrdersStaff.status).toBe(200);

        // Audit log recorded cleanly with no secrets
        const audits = await pg.query(`SELECT actor_user_id, action, target_id FROM cafe_audit_logs`);
        expect(audits.rows).toEqual([
            { actor_user_id: 'usr-owner-1', action: 'logout_all_devices', target_id: 'usr-owner-1' },
        ]);
    });
});
