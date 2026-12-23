import crypto from 'node:crypto';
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
        getSql: () => {
            if (!state.sqlImpl) {
                throw new Error('Test DB not initialized');
            }
            return state.sqlImpl;
        },
        ensureSchema: async () => undefined,
    };
});

function buildTaggedSql(pg) {
    function buildParameterizedQuery(strings, values) {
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
        const { text, params } = buildParameterizedQuery(strings, values);
        const res = await pg.query(text, params);
        return res.rows;
    }
    return sql;
}

import { GET as healthGet } from '../src/app/api/health/route.js';
import { GET as deepHealthGet } from '../src/app/api/health/deep/route.ts';
import { GET as cronCleanupGet } from '../src/app/api/cron/cleanup/route.ts';

let pg;

beforeAll(async () => {
    pg = new PGlite();
    state.sqlImpl = buildTaggedSql(pg);

    const migrationsDir = path.join(process.cwd(), 'migrations');
    const files = fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql') && !f.includes('foreign_keys'))
        .sort();

    await pg.exec(`
        CREATE TABLE IF NOT EXISTS _migrations (
            id TEXT PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
    `);

    for (const file of files) {
        const content = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
        for (const stmt of splitSqlStatements(content)) {
            await pg.exec(stmt);
        }
        await pg.query(`INSERT INTO _migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING`, [file]);
    }

    const hash = '$2a$10$dummyhashvalue1234567890123456789012345678901234567890';
    await pg.query(
        `INSERT INTO cafes (id, slug, name, password, theme) VALUES ($1, $2, $3, $4, 'japandi')`,
        ['cafe-1', 'CAFE001', 'Test Cafe', hash]
    );
    await pg.query(
        `INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role) VALUES ($1, $2, 'Owner', 'owner', $3, 'owner')`,
        ['usr-owner-1', 'CAFE001', hash]
    );
    await pg.query(
        `INSERT INTO orders (id, cafe_id, table_id, table_number, items, total_amount) VALUES ($1, $2, 't1', 'Table 1', '[]'::jsonb, 150)`,
        ['ord-keep-1', 'CAFE001']
    );
});

beforeEach(async () => {
    delete process.env.HEALTH_CHECK_TOKEN;
    delete process.env.CRON_SECRET;
    await pg.exec('DELETE FROM rate_limits');
    await pg.exec('DELETE FROM password_reset_tokens');
    await pg.exec('DELETE FROM email_outbox');
});

describe('Phase 2: Health probes and cleanup cron security/safety (PGlite)', () => {
    it('public /api/health returns {status, time, version} without touching DB', async () => {
        const savedSql = state.sqlImpl;
        state.sqlImpl = null; // Would throw if /api/health called getSql()
        try {
            const res = await healthGet();
            expect(res.status).toBe(200);
            const json = await res.json();
            expect(json.status).toBe('ok');
            expect(typeof json.time).toBe('string');
            expect(typeof json.version).toBe('string');
            expect(Object.keys(json).sort()).toEqual(['status', 'time', 'version']);
        } finally {
            state.sqlImpl = savedSql;
        }
    });

    it('/api/health/deep returns 404 when HEALTH_CHECK_TOKEN is unset, 401 on wrong token, 200 when current, and 503 if behind', async () => {
        // 1) Token unset -> 404
        const res404 = await deepHealthGet(new Request('http://localhost/api/health/deep'));
        expect(res404.status).toBe(404);

        // 2) Wrong/missing token -> 401
        process.env.HEALTH_CHECK_TOKEN = 'super-secret-health-token-1234';
        const res401 = await deepHealthGet(
            new Request('http://localhost/api/health/deep', {
                headers: { 'x-health-token': 'wrong-token' },
            })
        );
        expect(res401.status).toBe(401);

        // 3) Valid token -> 200 pass summary without leaking hostnames/credentials
        const res200 = await deepHealthGet(
            new Request('http://localhost/api/health/deep', {
                headers: { 'x-health-token': 'super-secret-health-token-1234' },
            })
        );
        expect(res200.status).toBe(200);
        const body200 = await res200.json();
        expect(body200.status).toBe('ok');
        expect(body200.checks.database).toBe('pass');
        expect(body200.checks.migrations).toBe('pass');
        expect(typeof body200.checks.dbLatencyMs).toBe('number');
        const serialized = JSON.stringify(body200);
        expect(serialized).not.toContain('postgres');
        expect(serialized).not.toContain('CAFE001');

        // 4) Simulate missing latest migration -> 503 degraded
        await pg.query(`DELETE FROM _migrations WHERE id = '007_signup_and_verification_guards.sql'`);
        const res503 = await deepHealthGet(
            new Request('http://localhost/api/health/deep', {
                headers: { 'x-health-token': 'super-secret-health-token-1234' },
            })
        );
        expect(res503.status).toBe(503);
        const body503 = await res503.json();
        expect(body503.checks.migrations).toBe('fail');
        // Restore migration record
        await pg.query(
            `INSERT INTO _migrations (id) VALUES ('007_signup_and_verification_guards.sql') ON CONFLICT DO NOTHING`
        );
    });

    it('/api/cron/cleanup enforces fail-closed Bearer auth (401) and deletes ONLY eligible cleanup rows without touching business tables', async () => {
        // 1) Missing CRON_SECRET -> 401
        const resNoSecret = await cronCleanupGet(
            new Request('http://localhost/api/cron/cleanup', {
                headers: { authorization: 'Bearer anything' },
            })
        );
        expect(resNoSecret.status).toBe(401);

        // 2) Wrong Bearer token -> 401
        process.env.CRON_SECRET = 'cron-secret-value-987654';
        const resWrongToken = await cronCleanupGet(
            new Request('http://localhost/api/cron/cleanup', {
                headers: { authorization: 'Bearer wrong-secret' },
            })
        );
        expect(resWrongToken.status).toBe(401);

        // Seed eligible + non-eligible rows across the 3 allowed tables
        await pg.query(
            `INSERT INTO rate_limits (key, count, reset_at) VALUES
                ('rl-expired', 5, NOW() - INTERVAL '1 hour'),
                ('rl-active', 2, NOW() + INTERVAL '15 minutes')`
        );

        await pg.query(
            `INSERT INTO password_reset_tokens (id, cafe_id, user_id, token_hash, ip, expires_at, used_at) VALUES
                ($1, 'CAFE001', 'usr-owner-1', 'h1', '1.1.1.1', NOW() + INTERVAL '10 minutes', NOW()),
                ($2, 'CAFE001', 'usr-owner-1', 'h2', '1.1.1.1', NOW() - INTERVAL '8 days', NULL),
                ($3, 'CAFE001', 'usr-owner-1', 'h3', '1.1.1.1', NOW() - INTERVAL '2 days', NULL)`,
            [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
        );

        await pg.query(
            `INSERT INTO email_outbox (id, cafe_slug, template, recipient, status, provider, created_at) VALUES
                ($1, 'CAFE001', 'verify', 'a@example.com', 'sent', 'resend', NOW() - INTERVAL '91 days'),
                ($2, 'CAFE001', 'verify', 'a@example.com', 'sent', 'resend', NOW() - INTERVAL '10 days')`,
            [crypto.randomUUID(), crypto.randomUUID()]
        );

        // 3) Valid Bearer token -> cleans ONLY eligible rows
        const resOk = await cronCleanupGet(
            new Request('http://localhost/api/cron/cleanup', {
                headers: { authorization: 'Bearer cron-secret-value-987654' },
            })
        );
        expect(resOk.status).toBe(200);
        const bodyOk = await resOk.json();
        expect(bodyOk.ok).toBe(true);
        expect(bodyOk.deleted).toEqual({
            rateLimits: 1,
            passwordResetTokens: 2,
            emailOutbox: 1,
        });

        const remainingRl = await pg.query('SELECT key FROM rate_limits');
        expect(remainingRl.rows.map((r) => r.key)).toEqual(['rl-active']);

        const remainingTokens = await pg.query('SELECT token_hash FROM password_reset_tokens');
        expect(remainingTokens.rows.map((r) => r.token_hash)).toEqual(['h3']);

        const remainingOutbox = await pg.query('SELECT id FROM email_outbox');
        expect(remainingOutbox.rows).toHaveLength(1);

        // Verify business tables were untouched
        const cafes = await pg.query('SELECT slug FROM cafes');
        const users = await pg.query('SELECT id FROM cafe_users');
        const orders = await pg.query('SELECT id FROM orders');
        expect(cafes.rows).toHaveLength(1);
        expect(users.rows).toHaveLength(1);
        expect(orders.rows).toHaveLength(1);
    });
});
