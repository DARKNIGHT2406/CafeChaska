import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { assertAppEnvLabel } from '../scripts/dbSafetyPrompt.mjs';
import { evaluateDeployMigration, runDeployMigrations } from '../scripts/deploy-migrate.mjs';
import { runMigrationsWithLock, selectPendingMigrations, splitSqlStatements } from '../scripts/migrate.mjs';

function buildTxPgliteSql(pg) {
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

    sql.query = async (text, params = []) => {
        const res = await pg.query(text, params);
        return res.rows;
    };

    sql.transaction = async (callback) => {
        const queued = [];
        const tx = (strings, ...values) => {
            queued.push(buildParameterizedQuery(strings, values));
            return queued.length - 1;
        };
        tx.query = (text, params = []) => {
            queued.push({ text, params });
            return queued.length - 1;
        };

        await pg.exec('BEGIN');
        try {
            callback(tx);
            const results = [];
            for (const q of queued) {
                const res = await pg.query(q.text, q.params || []);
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

describe('Phase 3: Migration safety suite, advisory locks & APP_ENV_LABEL guards (PGlite)', () => {
    const migrationsDir = path.join(process.cwd(), 'migrations');

    it('applies all eligible migrations cleanly from empty DB, is idempotent on second run, and skips 002_foreign_keys.sql', async () => {
        const pg = new PGlite();
        const sql = buildTxPgliteSql(pg);

        const firstRun = await runMigrationsWithLock(sql, migrationsDir, { includeFks: false });
        expect(firstRun.applied).toEqual([
            '001_schema_and_indexes.sql',
            '003_cafe_users_and_roles.sql',
            '004_owner_contact_and_reset_tokens.sql',
            '005_plans_subscriptions_and_onboarding.sql',
            '005b_platform_admins.sql',
            '006_gst_invoice_counters.sql',
            '007_signup_and_verification_guards.sql',
        ]);
        expect(firstRun.pendingManualOrFk).toContain('002_foreign_keys.sql');

        // Second run is a clean no-op
        const secondRun = await runMigrationsWithLock(sql, migrationsDir, { includeFks: false });
        expect(secondRun.applied).toEqual([]);
    }, 20000);

    it('upgrades cleanly from a database that only has 001_schema_and_indexes.sql applied', async () => {
        const pg = new PGlite();
        const sql = buildTxPgliteSql(pg);

        await pg.exec(`
            CREATE TABLE IF NOT EXISTS _migrations (
                id TEXT PRIMARY KEY,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
        `);
        const baseSql = fs.readFileSync(path.join(migrationsDir, '001_schema_and_indexes.sql'), 'utf8');
        for (const stmt of splitSqlStatements(baseSql)) {
            await pg.exec(stmt);
        }
        await pg.query(`INSERT INTO _migrations (id) VALUES ('001_schema_and_indexes.sql')`);
        await pg.query(
            `INSERT INTO cafes (id, slug, name, password, theme) VALUES ('c1', 'LEGACY01', 'Legacy Cafe', 'hash', 'japandi')`
        );

        const upgradeRun = await runMigrationsWithLock(sql, migrationsDir, { includeFks: false });
        expect(upgradeRun.applied).toEqual([
            '003_cafe_users_and_roles.sql',
            '004_owner_contact_and_reset_tokens.sql',
            '005_plans_subscriptions_and_onboarding.sql',
            '005b_platform_admins.sql',
            '006_gst_invoice_counters.sql',
            '007_signup_and_verification_guards.sql',
        ]);

        const owners = await pg.query(`SELECT username, role FROM cafe_users WHERE cafe_id = 'LEGACY01'`);
        expect(owners.rows).toEqual([{ username: 'owner', role: 'owner' }]);
    }, 20000);

    it('lint-fails if any migration introduces DROP TABLE, DROP COLUMN, TRUNCATE, or unguarded DELETE', () => {
        const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
        expect(files.length).toBeGreaterThanOrEqual(8);

        for (const file of files) {
            const sqlText = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
            const cleanNoComments = sqlText.replace(/--.*$/gm, '');
            expect(cleanNoComments, `${file} contains DROP TABLE`).not.toMatch(/\bDROP\s+TABLE\b/i);
            expect(cleanNoComments, `${file} contains DROP COLUMN`).not.toMatch(/\bDROP\s+COLUMN\b/i);
            expect(cleanNoComments, `${file} contains TRUNCATE`).not.toMatch(/\bTRUNCATE\b/i);
            expect(cleanNoComments, `${file} contains DELETE`).not.toMatch(/\bDELETE\s+FROM\b/i);
        }

        // Manual migrations must also be skipped by default selection
        const selected = selectPendingMigrations(
            ['001_a.sql', '002_foreign_keys.sql', '008_cleanup.manual.sql', '009_safe.sql'],
            [],
            { includeFks: false, includeManual: false }
        );
        expect(selected).toEqual(['001_a.sql', '009_safe.sql']);
    });

    it('enforces strict APP_ENV_LABEL rules across scripts and seed protections', () => {
        // Missing / invalid label -> throws
        expect(() => assertAppEnvLabel({ appEnvLabel: '', operationType: 'migrate' })).toThrow(/APP_ENV_LABEL is required/);
        expect(() => assertAppEnvLabel({ appEnvLabel: 'qa', operationType: 'migrate' })).toThrow(/APP_ENV_LABEL is required/);

        // Target mismatch -> throws
        expect(() =>
            assertAppEnvLabel({ appEnvLabel: 'staging', expectedTarget: 'production', operationType: 'migrate' })
        ).toThrow(/does not match/);

        // Cross-environment conflict with VERCEL_ENV -> throws
        expect(() =>
            assertAppEnvLabel({ appEnvLabel: 'staging', vercelEnv: 'production', operationType: 'migrate' })
        ).toThrow(/VERCEL_ENV="production"/);
        expect(() =>
            assertAppEnvLabel({ appEnvLabel: 'production', vercelEnv: 'preview', operationType: 'migrate' })
        ).toThrow(/VERCEL_ENV="preview"/);

        // Seed scripts strictly refused in production
        expect(() =>
            assertAppEnvLabel({ appEnvLabel: 'production', vercelEnv: 'production', operationType: 'seed' })
        ).toThrow(/never run against production/i);

        // Valid combinations
        expect(assertAppEnvLabel({ appEnvLabel: 'staging', vercelEnv: 'preview', operationType: 'seed' })).toBe('staging');
        expect(assertAppEnvLabel({ appEnvLabel: 'production', vercelEnv: 'production', operationType: 'migrate' })).toBe('production');
    });

    it('deploy-migrate is a safe no-op by default / preview and fails build if production auto-migration fails', async () => {
        // Default OFF & preview -> skips cleanly
        expect(evaluateDeployMigration({}).shouldRun).toBe(false);
        expect(
            evaluateDeployMigration({
                VERCEL_ENV: 'preview',
                RUN_MIGRATIONS_ON_DEPLOY: 'true',
                APP_ENV_LABEL: 'staging',
                DATABASE_URL: 'postgresql://u:p@host/db',
            }).shouldRun
        ).toBe(false);

        const skipRes = await runDeployMigrations({
            env: { VERCEL_ENV: 'preview', RUN_MIGRATIONS_ON_DEPLOY: 'true', APP_ENV_LABEL: 'staging' },
        });
        expect(skipRes).toEqual({ ran: false, applied: [] });

        // Guard mismatch when enabled in production -> throws loudly
        expect(() =>
            evaluateDeployMigration({
                VERCEL_ENV: 'production',
                RUN_MIGRATIONS_ON_DEPLOY: 'true',
                APP_ENV_LABEL: 'staging',
                DATABASE_URL: 'postgresql://u:p@host/db',
            })
        ).toThrow(/cannot be used when VERCEL_ENV="production"/);

        // Runs with PGlite advisory lock in production when explicitly enabled
        const pg = new PGlite();
        const sql = buildTxPgliteSql(pg);
        const prodRes = await runDeployMigrations({
            env: {
                VERCEL_ENV: 'production',
                RUN_MIGRATIONS_ON_DEPLOY: 'true',
                APP_ENV_LABEL: 'production',
                DATABASE_URL: 'postgresql://u:p@ep-prod.neon.tech/neondb',
            },
            sqlClient: sql,
            migrationsDir,
        });
        expect(prodRes.ran).toBe(true);
        expect(prodRes.applied).not.toContain('002_foreign_keys.sql');

        // Failure propagates so Vercel build fails
        const brokenSql = async () => {
            throw new Error('Simulated DDL failure');
        };
        await expect(
            runDeployMigrations({
                env: {
                    VERCEL_ENV: 'production',
                    RUN_MIGRATIONS_ON_DEPLOY: 'true',
                    APP_ENV_LABEL: 'production',
                    DATABASE_URL: 'postgresql://u:p@ep-prod.neon.tech/neondb',
                },
                sqlClient: brokenSql,
                migrationsDir,
            })
        ).rejects.toThrow(/Simulated DDL failure/);
    }, 20000);
});
