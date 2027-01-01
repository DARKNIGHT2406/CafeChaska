import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { createMockDbState, createMockSql, seedTestCafe, buildRealDbModuleExports } from './helpers/mockDb.js';
import { createInMemoryPostgres } from './helpers/pgliteAdapter.js';
import { splitSqlStatements } from '../scripts/migrate.mjs';

let dbState;
let mockSql;
let useRealPg = false;
let pgSql;

vi.mock('@/lib/db', () => buildRealDbModuleExports(() => (useRealPg ? pgSql : mockSql)));

const { requireCafeAdmin, signCafeToken, getJwtSecret } = await import('@/lib/serverAuth.js');
const { PATCH: changePassword } = await import('@/app/api/cafe/password/route.js');
const { POST: changeUserPassword } = await import('@/app/api/auth/change-password/route.js');
const { POST: loginRoute } = await import('@/app/api/auth/login/route.js');

describe('token_version revocation and fail-closed admin auth', () => {
    let cafe;
    let tokenV1;

    beforeEach(() => {
        dbState = createMockDbState();
        mockSql = createMockSql(dbState);
        cafe = seedTestCafe(dbState, { slug: 'CAFE001', password: 'OldPassphrase123', tokenVersion: 1 });
        tokenV1 = signCafeToken(cafe);
    });

    it('revokes prior sessions when password changes and issues a fresh incremented token', async () => {
        const legacyTokenNoVersion = jwt.sign({ cafe: { id: cafe.id, slug: cafe.slug } }, getJwtSecret(), { expiresIn: '1d' });

        // Both v1 and legacy token work initially
        expect((await requireCafeAdmin(new Request('http://localhost:3000', { headers: { cookie: `token=${tokenV1}` } }))).cafe.slug).toBe('CAFE001');
        expect((await requireCafeAdmin(new Request('http://localhost:3000', { headers: { cookie: `token=${legacyTokenNoVersion}` } }))).cafe.slug).toBe('CAFE001');

        const changeRes = await changePassword(
            new Request('http://localhost:3000/api/cafe/password', {
                method: 'PATCH',
                headers: {
                    origin: 'http://localhost:3000',
                    cookie: `token=${tokenV1}`,
                    'content-type': 'application/json',
                    'x-forwarded-for': '198.51.100.77',
                },
                body: JSON.stringify({
                    currentPassword: 'OldPassphrase123',
                    newPassword: 'correct horse battery new pass',
                }),
            })
        );
        expect(changeRes.status).toBe(200);
        expect(dbState.cafes[0].token_version).toBe(2);
        expect(bcrypt.compareSync('correct horse battery new pass', dbState.cafes[0].password)).toBe(true);

        // Old token v1 and legacy token without version are now rejected (401)
        const oldCheck = await requireCafeAdmin(new Request('http://localhost:3000', { headers: { cookie: `token=${tokenV1}` } }));
        expect(oldCheck.errorResponse?.status).toBe(401);

        const legacyCheck = await requireCafeAdmin(new Request('http://localhost:3000', { headers: { cookie: `token=${legacyTokenNoVersion}` } }));
        expect(legacyCheck.errorResponse?.status).toBe(401);

        // Fresh cookie from response works
        const setCookie = changeRes.headers.get('set-cookie') || '';
        const match = setCookie.match(/token=([^;]+)/);
        expect(match).not.toBeNull();
        const freshCheck = await requireCafeAdmin(new Request('http://localhost:3000', { headers: { cookie: `token=${match[1]}` } }));
        expect(freshCheck.errorResponse).toBeUndefined();
        expect(freshCheck.cafe.tokenVersion).toBe(2);
    });

    it('fails closed with 503 if database token_version lookup throws', async () => {
        dbState.failNextQuery = true;
        const res = await requireCafeAdmin(new Request('http://localhost:3000', { headers: { cookie: `token=${tokenV1}` } }));
        expect(res.errorResponse?.status).toBe(503);
    });

    it('shares persistent rate-limit bucket across /api/cafe/password and /api/auth/change-password, logs audit failures, and never mutates owner cafes.password for staff (PGlite)', async () => {
        const { pg, sql } = await createInMemoryPostgres();
        pgSql = sql;
        useRealPg = true;
        try {
            const migrationsDir = path.resolve(process.cwd(), 'migrations');
            for (const f of ['001_schema_and_indexes.sql', '003_cafe_users_and_roles.sql', '004_owner_contact_and_reset_tokens.sql', '010_superadmin_temp_password.sql']) {
                for (const stmt of splitSqlStatements(fs.readFileSync(path.join(migrationsDir, f), 'utf8'))) {
                    await sql.query(stmt);
                }
            }

            const ownerHash = bcrypt.hashSync('OwnerSharedPass123!', 4);
            const mgrHash = bcrypt.hashSync('ManagerSharedPass123!', 4);
            await sql`INSERT INTO cafes (id, slug, name, password, token_version) VALUES ('c-pw', 'PWCAFE1', 'PW Cafe', ${ownerHash}, 1)`;
            await sql`
                INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, must_change_password, temp_password_expires_at, token_version)
                VALUES ('u-pw-owner', 'PWCAFE1', 'PW Owner', 'owner', ${ownerHash}, 'owner', true, NOW() + INTERVAL '1 hour', 1)
            `;
            await sql`
                INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, must_change_password, temp_password_expires_at, token_version)
                VALUES ('u-pw-mgr', 'PWCAFE1', 'PW Manager', 'mgr1', ${mgrHash}, 'manager', true, NOW() + INTERVAL '1 hour', 1)
            `;

            const mgrLogin = await loginRoute(new Request('http://localhost:3000/api/auth/login', {
                method: 'POST',
                headers: { origin: 'http://localhost:3000', 'content-type': 'application/json', 'x-forwarded-for': '198.51.105.1' },
                body: JSON.stringify({ cafeId: 'PWCAFE1', username: 'mgr1', password: 'ManagerSharedPass123!' }),
            }));
            const mgrToken = (mgrLogin.headers.get('set-cookie') || '').match(/token=([^;]+)/)[1];

            // Manager password change updates ONLY manager row, never owner cafes.password/token_version
            const mgrChange = await changeUserPassword(new Request('http://localhost:3000/api/auth/change-password', {
                method: 'POST',
                headers: {
                    origin: 'http://localhost:3000',
                    cookie: `token=${mgrToken}`,
                    'content-type': 'application/json',
                    'x-forwarded-for': '198.51.105.1',
                },
                body: JSON.stringify({ currentPassword: 'ManagerSharedPass123!', newPassword: 'ManagerUpdatedPass99!' }),
            }));
            expect(mgrChange.status).toBe(200);
            const [cafeAfterMgr] = await sql`SELECT password, token_version FROM cafes WHERE slug = 'PWCAFE1'`;
            expect(cafeAfterMgr.password).toBe(ownerHash);
            expect(cafeAfterMgr.token_version).toBe(1);
            const [mgrAfter] = await sql`SELECT must_change_password, temp_password_expires_at, token_version FROM cafe_users WHERE id = 'u-pw-mgr'`;
            expect(mgrAfter.must_change_password).toBe(false);
            expect(mgrAfter.temp_password_expires_at).toBeNull();
            expect(mgrAfter.token_version).toBe(2);

            // Owner fails 3x on PATCH /api/cafe/password + 2x on POST /api/auth/change-password -> 6th hits shared 429 limit
            const ownerLogin = await loginRoute(new Request('http://localhost:3000/api/auth/login', {
                method: 'POST',
                headers: { origin: 'http://localhost:3000', 'content-type': 'application/json', 'x-forwarded-for': '198.51.105.2' },
                body: JSON.stringify({ cafeId: 'PWCAFE1', password: 'OwnerSharedPass123!' }),
            }));
            const ownerToken = (ownerLogin.headers.get('set-cookie') || '').match(/token=([^;]+)/)[1];

            for (let i = 0; i < 3; i++) {
                const r = await changePassword(new Request('http://localhost:3000/api/cafe/password', {
                    method: 'PATCH',
                    headers: { origin: 'http://localhost:3000', cookie: `token=${ownerToken}`, 'content-type': 'application/json', 'x-forwarded-for': `198.51.106.${i + 1}` },
                    body: JSON.stringify({ currentPassword: 'WrongPassword!', newPassword: 'ValidNewPassphrase99!' }),
                }));
                expect(r.status).toBe(400);
            }
            for (let i = 0; i < 2; i++) {
                const r = await changeUserPassword(new Request('http://localhost:3000/api/auth/change-password', {
                    method: 'POST',
                    headers: { origin: 'http://localhost:3000', cookie: `token=${ownerToken}`, 'content-type': 'application/json', 'x-forwarded-for': `198.51.106.${i + 10}` },
                    body: JSON.stringify({ currentPassword: 'WrongPassword!', newPassword: 'ValidNewPassphrase99!' }),
                }));
                expect(r.status).toBe(400);
            }

            const lockedOnCafeRoute = await changePassword(new Request('http://localhost:3000/api/cafe/password', {
                method: 'PATCH',
                headers: { origin: 'http://localhost:3000', cookie: `token=${ownerToken}`, 'content-type': 'application/json', 'x-forwarded-for': '198.51.106.99' },
                body: JSON.stringify({ currentPassword: 'OwnerSharedPass123!', newPassword: 'ValidNewPassphrase99!' }),
            }));
            expect(lockedOnCafeRoute.status).toBe(429);

            const lockedOnAuthRoute = await changeUserPassword(new Request('http://localhost:3000/api/auth/change-password', {
                method: 'POST',
                headers: { origin: 'http://localhost:3000', cookie: `token=${ownerToken}`, 'content-type': 'application/json', 'x-forwarded-for': '198.51.106.100' },
                body: JSON.stringify({ currentPassword: 'OwnerSharedPass123!', newPassword: 'ValidNewPassphrase99!' }),
            }));
            expect(lockedOnAuthRoute.status).toBe(429);

            const pwAuditRows = await sql`SELECT actor_user_id, success, reason FROM password_audit_logs WHERE cafe_slug = 'PWCAFE1'`;
            expect(pwAuditRows.some((r) => r.actor_user_id === 'u-pw-owner' && r.success === false && r.reason === 'wrong_current_password')).toBe(true);
            expect(pwAuditRows.some((r) => r.actor_user_id === 'u-pw-owner' && r.success === false && r.reason === 'rate_limited')).toBe(true);
        } finally {
            useRealPg = false;
            await pg.close();
        }
    }, 30000);
});
