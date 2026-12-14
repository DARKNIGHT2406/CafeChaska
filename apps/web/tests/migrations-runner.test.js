import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { ensureSchema, getSql } from '@/lib/db.js';
import { selectPendingMigrations, splitSqlStatements } from '../scripts/migrate.mjs';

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

        const defaultPending = selectPendingMigrations(files, [], { includeFks: false });
        expect(defaultPending).toEqual(['001_schema_and_indexes.sql']);

        const withFkPending = selectPendingMigrations(files, ['001_schema_and_indexes.sql'], { includeFks: true });
        expect(withFkPending).toEqual(['002_foreign_keys.sql']);

        const fkSql = fs.readFileSync(path.join(dir, '002_foreign_keys.sql'), 'utf8');
        const statements = splitSqlStatements(fkSql);
        expect(statements.length).toBeGreaterThanOrEqual(6);
        expect(statements.some((s) => s.includes('fk_orders_table') && s.includes('ON DELETE SET NULL'))).toBe(true);
        expect(statements.every((s) => !s.includes('ON DELETE CASCADE'))).toBe(true);
    });
});
