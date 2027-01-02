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

const { POST: registerRoute } = await import('@/app/api/auth/register/route.js');
const { POST: loginRoute } = await import('@/app/api/auth/login/route.js');

function makeReq(url, { body, secret = process.env.REGISTRATION_SECRET, ip = '203.0.113.80' } = {}) {
    const headers = new Headers({
        'content-type': 'application/json',
        'x-forwarded-for': ip,
    });
    if (secret) headers.set('x-registration-secret', secret);
    return new Request(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
    });
}

describe('P1-4: /api/auth/register reserved slug, atomic tx, trialing subscription & audit', () => {
    let pg;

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
    }, 30000);

    afterAll(async () => {
        await pg?.close();
    });

    it('rejects requests when REGISTRATION_SECRET is unset or invalid', async () => {
        const prevSecret = process.env.REGISTRATION_SECRET;
        delete process.env.REGISTRATION_SECRET;
        try {
            const disabledRes = await registerRoute(
                makeReq('http://localhost:3000/api/auth/register', {
                    secret: 'any-secret',
                    body: { name: 'Cafe X', slug: 'REGCAFE0', password: 'StrongPassphrase123!' },
                })
            );
            expect(disabledRes.status).toBe(403);
        } finally {
            process.env.REGISTRATION_SECRET = prevSecret;
        }
    });

    it('rejects reserved slugs cleanly across cases', async () => {
        for (const reserved of ['login', 'LOGIN', 'superadmin', 'api', 'scan', 'workers']) {
            const res = await registerRoute(
                makeReq('http://localhost:3000/api/auth/register', {
                    ip: '203.0.113.81',
                    body: {
                        name: 'Reserved Attempt',
                        slug: reserved,
                        password: 'StrongUniquePassword99!',
                    },
                })
            );
            expect(res.status).toBe(400);
        }
    });

    it('creates cafe, owner, trialing subscription (never legacy), and audit entry atomically, and rolls back on mid-tx failure', async () => {
        // 1) Simulate failure inside subscriptions insert -> entire transaction must roll back
        const origPgQuery = pg.query.bind(pg);
        pg.query = async (text, params) => {
            if (typeof text === 'string' && text.includes('INSERT INTO subscriptions')) {
                throw new Error('Simulated subscription insert failure');
            }
            return origPgQuery(text, params);
        };

        let failedRes;
        try {
            failedRes = await registerRoute(
                makeReq('http://localhost:3000/api/auth/register', {
                    ip: '203.0.113.82',
                    body: {
                        name: 'Rollback Cafe',
                        slug: 'ROLLBACKCAFE',
                        password: 'StrongUniquePassword99!',
                    },
                })
            );
        } finally {
            pg.query = origPgQuery;
        }
        expect(failedRes.status).toBe(500);
        expect(await activeSql`SELECT id FROM cafes WHERE slug = 'ROLLBACKCAFE'`).toHaveLength(0);
        expect(await activeSql`SELECT id FROM cafe_users WHERE cafe_id = 'ROLLBACKCAFE'`).toHaveLength(0);
        expect(await activeSql`SELECT id FROM cafe_audit_logs WHERE cafe_slug = 'ROLLBACKCAFE'`).toHaveLength(0);

        // 2) Clean registration creates cafe + owner + trialing subscription + audit log
        const okRes = await registerRoute(
            makeReq('http://localhost:3000/api/auth/register', {
                ip: '203.0.113.83',
                body: {
                    name: 'Trial Reg Cafe',
                    slug: 'REGTRIAL1',
                    password: 'StrongUniquePassword99!',
                },
            })
        );
        expect(okRes.status).toBe(201);
        const okBody = await okRes.json();
        expect(okBody.subscription).toEqual({ planCode: 'starter', status: 'trialing' });

        const [cafeRow] = await activeSql`SELECT slug, password FROM cafes WHERE slug = 'REGTRIAL1'`;
        expect(bcrypt.compareSync('StrongUniquePassword99!', cafeRow.password)).toBe(true);

        const [subRow] = await activeSql`SELECT plan_code, status, trial_ends_at FROM subscriptions WHERE cafe_slug = 'REGTRIAL1'`;
        expect(subRow.plan_code).toBe('starter');
        expect(subRow.plan_code).not.toBe('legacy');
        expect(subRow.status).toBe('trialing');
        expect(subRow.trial_ends_at).toBeTruthy();

        const [auditRow] = await activeSql`SELECT action, details FROM cafe_audit_logs WHERE cafe_slug = 'REGTRIAL1'`;
        expect(auditRow.action).toBe('register_created');
        expect(auditRow.details).not.toContain('StrongUniquePassword99');

        const loginRes = await loginRoute(
            makeReq('http://localhost:3000/api/auth/login', {
                secret: '',
                ip: '203.0.113.84',
                body: { cafeId: 'REGTRIAL1', password: 'StrongUniquePassword99!' },
            })
        );
        expect(loginRes.status).toBe(200);
    }, 15000);
});
