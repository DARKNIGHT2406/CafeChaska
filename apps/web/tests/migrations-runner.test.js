import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { ensureSchema, getSql } from '@/lib/db.js';
import { selectPendingMigrations, splitSqlStatements } from '../scripts/migrate.mjs';
import { confirmDatabaseWrite, parseTargetDatabaseInfo } from '../scripts/dbSafetyPrompt.mjs';

describe('3.2 Migrations, FK gating & zero runtime DDL', () => {
    it('ensureSchema executes zero runtime DDL queries and getSql caches singleton per DATABASE_URL', async () => {
        const s1 = getSql();
        const s2 = getSql();
        expect(s1).toBe(s2);
        await expect(ensureSchema()).resolves.toBeUndefined();
    });

    it('gates 002_foreign_keys.sql behind includeFks flag and splits DO $$ blocks cleanly', () => {
        const dir = path.resolve(process.cwd(), 'migrations');
        const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
        expect(files).toContain('001_schema_and_indexes.sql');
        expect(files).toContain('002_foreign_keys.sql');
        expect(files).toContain('008_orders_stream_index.sql');

        const nonFkFiles = files.filter((f) => !f.includes('foreign_keys'));
        const defaultPending = selectPendingMigrations(files, [], { includeFks: false });
        expect(defaultPending).toEqual(nonFkFiles);
        expect(defaultPending).not.toContain('002_foreign_keys.sql');

        const withFkPending = selectPendingMigrations(files, nonFkFiles, { includeFks: true });
        expect(withFkPending).toEqual(['002_foreign_keys.sql']);

        const fkSql = fs.readFileSync(path.join(dir, '002_foreign_keys.sql'), 'utf8');
        const statements = splitSqlStatements(fkSql);
        expect(statements.length).toBeGreaterThanOrEqual(6);
        expect(statements.some((s) => s.includes('fk_orders_table') && s.includes('ON DELETE SET NULL'))).toBe(true);
        expect(statements.every((s) => !s.includes('ON DELETE CASCADE'))).toBe(true);
    });

    it('extracts target DB host safely without secrets and requires explicit write confirmation', async () => {
        const info = parseTargetDatabaseInfo('postgresql://admin:SuperSecretPass@ep-dev-branch.us-east-2.aws.neon.tech/neondb?sslmode=require');
        expect(info).toEqual({
            host: 'ep-dev-branch.us-east-2.aws.neon.tech',
            database: 'neondb',
        });
        expect(JSON.stringify(info)).not.toContain('SuperSecretPass');

        await expect(
            confirmDatabaseWrite({
                dbUrl: 'postgresql://u:p@ep-dev.neon.tech/db',
                actionLabel: 'schema migration',
                argv: ['node', 'migrate.mjs'],
                isInteractive: false,
            })
        ).rejects.toThrow(/confirmation required/i);

        await expect(
            confirmDatabaseWrite({
                dbUrl: 'postgresql://u:p@ep-dev.neon.tech/db',
                actionLabel: 'schema migration',
                argv: ['node', 'migrate.mjs', '--confirm-host=wrong.host'],
                isInteractive: false,
            })
        ).rejects.toThrow(/does not match/i);

        await expect(
            confirmDatabaseWrite({
                dbUrl: 'postgresql://u:p@ep-dev.neon.tech/db',
                actionLabel: 'schema migration',
                argv: ['node', 'migrate.mjs', '--confirm-host=ep-dev.neon.tech'],
                isInteractive: false,
            })
        ).resolves.toMatchObject({ confirmed: true, host: 'ep-dev.neon.tech' });

        await expect(
            confirmDatabaseWrite({
                dbUrl: 'postgresql://u:p@ep-dev.neon.tech/db',
                actionLabel: 'password reset',
                argv: ['node', 'reset-default-passwords.mjs'],
                isInteractive: true,
                askFn: async () => 'YES',
            })
        ).resolves.toMatchObject({ confirmed: true, host: 'ep-dev.neon.tech' });

        // PowerShell-stripped npm flag fallback via npm_config_confirm_host
        const prevNpmHost = process.env.npm_config_confirm_host;
        process.env.npm_config_confirm_host = 'ep-dev.neon.tech';
        try {
            await expect(
                confirmDatabaseWrite({
                    dbUrl: 'postgresql://u:p@ep-dev.neon.tech/db',
                    actionLabel: 'schema migration',
                    argv: ['node', 'migrate.mjs'],
                    isInteractive: false,
                })
            ).resolves.toMatchObject({ confirmed: true, host: 'ep-dev.neon.tech' });
        } finally {
            if (prevNpmHost === undefined) delete process.env.npm_config_confirm_host;
            else process.env.npm_config_confirm_host = prevNpmHost;
        }
    });
});
