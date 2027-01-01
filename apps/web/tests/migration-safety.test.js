import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { assertAppEnvLabel } from '../scripts/dbSafetyPrompt.mjs';
import { evaluateDeployMigration, runDeployMigrations } from '../scripts/deploy-migrate.mjs';
import { runMigrationsWithLock, selectPendingMigrations, splitSqlStatements } from '../scripts/migrate.mjs';

/**
 * Simulates a multi-connection PostgreSQL Pool over an in-process PGlite database:
 * enforces true mutual exclusion on `pg_advisory_xact_lock` across concurrent connections,
 * tracks query execution order & events, and executes BEGIN...COMMIT atomically per lock holder.
 */
function createPooledPglite(pg) {
    let lockHolder = null;
    const waiters = [];
    const events = [];
    let nextConnId = 1;

    async function acquireAdvisoryLock(connId, lockKey) {
        events.push(`conn#${connId}:lock-wait:${lockKey}`);
        while (lockHolder !== null && lockHolder !== connId) {
            await new Promise((resolve) => waiters.push(resolve));
        }
        lockHolder = connId;
        events.push(`conn#${connId}:lock-acquired:${lockKey}`);
    }

    function releaseAdvisoryLock(connId) {
        if (lockHolder === connId) {
            lockHolder = null;
            events.push(`conn#${connId}:lock-released`);
            const next = waiters.shift();
            if (next) next();
        }
    }

    return {
        events,
        async connect() {
            const connId = nextConnId++;
            let inTx = false;
            return {
                connId,
                async query(text, params = []) {
                    const trimmed = String(text || '').trim();
                    if (/^BEGIN\b/i.test(trimmed)) {
                        inTx = true;
                        events.push(`conn#${connId}:BEGIN`);
                        return { rows: [] };
                    }
                    if (/pg_advisory_xact_lock/i.test(trimmed)) {
                        await acquireAdvisoryLock(connId, params[0]);
                        await pg.query('BEGIN');
                        return { rows: [{ pg_advisory_xact_lock: '' }] };
                    }
                    if (/^COMMIT\b/i.test(trimmed)) {
                        try {
                            await pg.query('COMMIT');
                            events.push(`conn#${connId}:COMMIT`);
                        } finally {
                            inTx = false;
                            releaseAdvisoryLock(connId);
                        }
                        return { rows: [] };
                    }
                    if (/^ROLLBACK\b/i.test(trimmed)) {
                        try {
                            await pg.query('ROLLBACK');
                            events.push(`conn#${connId}:ROLLBACK`);
                        } finally {
                            inTx = false;
                            releaseAdvisoryLock(connId);
                        }
                        return { rows: [] };
                    }

                    // Ensure even no-op BEGIN without advisory lock commits cleanly if needed
                    if (inTx && lockHolder !== connId && lockHolder !== null) {
                        throw new Error(`Lock violation by conn#${connId} while conn#${lockHolder} holds lock`);
                    }

                    if (/FROM\s+_migrations/i.test(trimmed)) {
                        events.push(`conn#${connId}:read-migrations`);
                    } else if (/INSERT\s+INTO\s+_migrations/i.test(trimmed)) {
                        events.push(`conn#${connId}:mark:${params[0]}`);
                    }
                    const res = await pg.query(text, params);
                    return { rows: res.rows || [] };
                },
                async release() {
                    if (inTx) {
                        releaseAdvisoryLock(connId);
                        inTx = false;
                    }
                },
            };
        },
    };
}

describe('Phase 3: Migration safety suite, advisory locks & APP_ENV_LABEL guards (PGlite)', () => {
    const migrationsDir = path.join(process.cwd(), 'migrations');

    it('applies all eligible migrations cleanly from empty DB, is idempotent on second run, and skips 002_foreign_keys.sql', async () => {
        const pg = new PGlite();
        const pool = createPooledPglite(pg);

        const firstRun = await runMigrationsWithLock(pool, migrationsDir, { includeFks: false });
        expect(firstRun.applied).toEqual([
            '001_schema_and_indexes.sql',
            '003_cafe_users_and_roles.sql',
            '004_owner_contact_and_reset_tokens.sql',
            '005_plans_subscriptions_and_onboarding.sql',
            '005b_platform_admins.sql',
            '006_gst_invoice_counters.sql',
            '007_signup_and_verification_guards.sql',
            '008_orders_stream_index.sql',
            '009_cafe_address.sql',
            '010_superadmin_temp_password.sql',
            '011_daily_inventory.sql',
            '012_recipe_inventory.sql',
            '013_recipe_sync_failures.sql',
            '014_superadmin_2fa_and_audit.sql',
            '015_cafe_qr_quota.sql',
            '016_platform_admin_roles.sql',
            '017_batch1_hardening.sql',
            '018_batch2_hardening.sql',
        ]);
        expect(firstRun.pendingManualOrFk).toContain('002_foreign_keys.sql');

        const secondRun = await runMigrationsWithLock(pool, migrationsDir, { includeFks: false });
        expect(secondRun.applied).toEqual([]);
    }, 20000);

    it('serializes two concurrent deploy runners under one advisory lock so every migration is checked after locking and applied once', async () => {
        const pg = new PGlite();
        const pool = createPooledPglite(pg);
        const appliedFiles = [];

        const prodEnv = {
            VERCEL_ENV: 'production',
            RUN_MIGRATIONS_ON_DEPLOY: 'true',
            APP_ENV_LABEL: 'production',
            DATABASE_URL: 'postgresql://u:p@ep-prod.neon.tech/neondb',
        };

        const [runA, runB] = await Promise.all([
            runDeployMigrations({
                env: prodEnv,
                sqlClient: pool,
                migrationsDir,
                beforeApply: async (file) => {
                    appliedFiles.push(`A:${file}`);
                    await new Promise((r) => setTimeout(r, 15));
                },
            }),
            runDeployMigrations({
                env: prodEnv,
                sqlClient: pool,
                migrationsDir,
                beforeApply: async (file) => {
                    appliedFiles.push(`B:${file}`);
                },
            }),
        ]);

        const totalApplied = [...runA.applied, ...runB.applied];
        expect(totalApplied).toEqual([
            '001_schema_and_indexes.sql',
            '003_cafe_users_and_roles.sql',
            '004_owner_contact_and_reset_tokens.sql',
            '005_plans_subscriptions_and_onboarding.sql',
            '005b_platform_admins.sql',
            '006_gst_invoice_counters.sql',
            '007_signup_and_verification_guards.sql',
            '008_orders_stream_index.sql',
            '009_cafe_address.sql',
            '010_superadmin_temp_password.sql',
            '011_daily_inventory.sql',
            '012_recipe_inventory.sql',
            '013_recipe_sync_failures.sql',
            '014_superadmin_2fa_and_audit.sql',
            '015_cafe_qr_quota.sql',
            '016_platform_admin_roles.sql',
            '017_batch1_hardening.sql',
            '018_batch2_hardening.sql',
        ]);
        // Only the runner that won the lock applied migrations; the second saw them applied after acquiring the lock
        expect(runA.applied.length === 18 || runB.applied.length === 18).toBe(true);
        expect(runA.applied.length === 0 || runB.applied.length === 0).toBe(true);
        expect(appliedFiles).toHaveLength(18);

        // Verify exact serialized timeline: conn#1 reads & commits BEFORE conn#2 acquires lock & reads _migrations
        const conn1CommitIdx = pool.events.indexOf('conn#1:COMMIT');
        const conn2AcquireIdx = pool.events.findIndex((e) => e.startsWith('conn#2:lock-acquired'));
        const conn2ReadIdx = pool.events.indexOf('conn#2:read-migrations');
        expect(conn1CommitIdx).toBeGreaterThan(-1);
        expect(conn2AcquireIdx).toBeGreaterThan(conn1CommitIdx);
        expect(conn2ReadIdx).toBeGreaterThan(conn2AcquireIdx);
    }, 25000);

    it('upgrades cleanly from a database that only has 001_schema_and_indexes.sql applied', async () => {
        const pg = new PGlite();
        const pool = createPooledPglite(pg);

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

        const upgradeRun = await runMigrationsWithLock(pool, migrationsDir, { includeFks: false });
        expect(upgradeRun.applied).toEqual([
            '003_cafe_users_and_roles.sql',
            '004_owner_contact_and_reset_tokens.sql',
            '005_plans_subscriptions_and_onboarding.sql',
            '005b_platform_admins.sql',
            '006_gst_invoice_counters.sql',
            '007_signup_and_verification_guards.sql',
            '008_orders_stream_index.sql',
            '009_cafe_address.sql',
            '010_superadmin_temp_password.sql',
            '011_daily_inventory.sql',
            '012_recipe_inventory.sql',
            '013_recipe_sync_failures.sql',
            '014_superadmin_2fa_and_audit.sql',
            '015_cafe_qr_quota.sql',
            '016_platform_admin_roles.sql',
            '017_batch1_hardening.sql',
            '018_batch2_hardening.sql',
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

        const selected = selectPendingMigrations(
            ['001_a.sql', '002_foreign_keys.sql', '008_cleanup.manual.sql', '009_safe.sql'],
            [],
            { includeFks: false, includeManual: false }
        );
        expect(selected).toEqual(['001_a.sql', '009_safe.sql']);
    });

    it('enforces strict APP_ENV_LABEL rules across scripts and seed protections', () => {
        expect(() => assertAppEnvLabel({ appEnvLabel: '', operationType: 'migrate' })).toThrow(/APP_ENV_LABEL is required/);
        expect(() => assertAppEnvLabel({ appEnvLabel: 'qa', operationType: 'migrate' })).toThrow(/APP_ENV_LABEL is required/);

        expect(() =>
            assertAppEnvLabel({ appEnvLabel: 'staging', expectedTarget: 'production', operationType: 'migrate' })
        ).toThrow(/does not match/);

        expect(() =>
            assertAppEnvLabel({ appEnvLabel: 'staging', vercelEnv: 'production', operationType: 'migrate' })
        ).toThrow(/VERCEL_ENV="production"/);
        expect(() =>
            assertAppEnvLabel({ appEnvLabel: 'production', vercelEnv: 'preview', operationType: 'migrate' })
        ).toThrow(/VERCEL_ENV="preview"/);

        expect(() =>
            assertAppEnvLabel({ appEnvLabel: 'production', vercelEnv: 'production', operationType: 'seed' })
        ).toThrow(/never run against production/i);

        expect(assertAppEnvLabel({ appEnvLabel: 'staging', vercelEnv: 'preview', operationType: 'seed' })).toBe('staging');
        expect(assertAppEnvLabel({ appEnvLabel: 'production', vercelEnv: 'production', operationType: 'migrate' })).toBe('production');
    });

    it('deploy-migrate is a safe no-op by default / preview and rolls back & fails build if production auto-migration fails', async () => {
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

        expect(() =>
            evaluateDeployMigration({
                VERCEL_ENV: 'production',
                RUN_MIGRATIONS_ON_DEPLOY: 'true',
                APP_ENV_LABEL: 'staging',
                DATABASE_URL: 'postgresql://u:p@host/db',
            })
        ).toThrow(/cannot be used when VERCEL_ENV="production"/);

        const brokenPool = {
            connect: async () => ({
                query: async (sqlText) => {
                    if (/SELECT\s+id\s+FROM\s+_migrations/i.test(sqlText)) {
                        throw new Error('Simulated DDL failure');
                    }
                    return { rows: [] };
                },
                release: async () => {},
            }),
        };
        await expect(
            runDeployMigrations({
                env: {
                    VERCEL_ENV: 'production',
                    RUN_MIGRATIONS_ON_DEPLOY: 'true',
                    APP_ENV_LABEL: 'production',
                    DATABASE_URL: 'postgresql://u:p@ep-prod.neon.tech/neondb',
                },
                sqlClient: brokenPool,
                migrationsDir,
            })
        ).rejects.toThrow(/Simulated DDL failure/);
    }, 20000);
});
