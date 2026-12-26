import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from '@neondatabase/serverless';
import { assertAppEnvLabel, confirmDatabaseWrite, getCliFlagValue, parseTargetDatabaseInfo } from './dbSafetyPrompt.mjs';

export function loadEnvLocal(envPath = path.join(process.cwd(), '.env.local')) {
    if (!fs.existsSync(envPath)) return;
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq === -1) continue;
        const key = trimmed.slice(0, eq).trim();
        let val = trimmed.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
        }
        if (!process.env[key]) {
            process.env[key] = val;
        }
    }
}

export function splitSqlStatements(sqlText) {
    const statements = [];
    let current = '';
    let inDollarBlock = false;
    const lines = String(sqlText || '').split(/\r?\n/);

    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('--')) continue;

        const dollarMatches = line.match(/\$\$/g);
        if (dollarMatches && dollarMatches.length % 2 === 1) {
            inDollarBlock = !inDollarBlock;
        }

        current += (current ? '\n' : '') + line;

        if (!inDollarBlock && trimmed.endsWith(';')) {
            statements.push(current.trim().replace(/;$/, ''));
            current = '';
        }
    }

    if (current.trim()) {
        statements.push(current.trim().replace(/;$/, ''));
    }

    return statements;
}

export function selectPendingMigrations(files, appliedIds, { includeFks = false, includeManual = false } = {}) {
    const appliedSet = new Set(appliedIds || []);
    return files
        .filter((f) => f.endsWith('.sql'))
        .sort()
        .filter((f) => !appliedSet.has(f))
        .filter((f) => includeFks || !f.includes('foreign_keys'))
        .filter((f) => includeManual || !f.includes('.manual.'));
}

export const MIGRATION_ADVISORY_LOCK_KEY = 94827163;

/**
 * Acquires an exclusive transaction-scoped advisory lock on a single pooled connection BEFORE
 * reading `_migrations`, ensuring concurrent deploys/CLI runners serialize the check-then-apply unit.
 */
export async function runMigrationsWithLock(
    dbOrPool,
    migrationsDir,
    { includeFks = false, includeManual = false, beforeApply = null } = {}
) {
    const allFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();

    if (typeof dbOrPool?.connect === 'function') {
        const client = await dbOrPool.connect();
        try {
            await client.query('BEGIN');
            await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
            await client.query(`
                CREATE TABLE IF NOT EXISTS _migrations (
                    id TEXT PRIMARY KEY,
                    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            `);

            // Read applied migrations strictly AFTER holding the advisory lock.
            const appliedResult = await client.query('SELECT id FROM _migrations');
            const appliedIds = (appliedResult?.rows || []).map((r) => r.id);
            const pending = selectPendingMigrations(allFiles, appliedIds, { includeFks, includeManual });

            if (pending.length === 0) {
                await client.query('COMMIT');
                return {
                    applied: [],
                    pendingManualOrFk: allFiles.filter(
                        (f) => !appliedIds.includes(f) && (f.includes('foreign_keys') || f.includes('.manual.'))
                    ),
                };
            }

            const appliedNow = [];
            for (const filename of pending) {
                const fullPath = path.join(migrationsDir, filename);
                const content = fs.readFileSync(fullPath, 'utf8');
                const statements = splitSqlStatements(content);

                if (typeof beforeApply === 'function') {
                    await beforeApply(filename);
                }
                for (const stmt of statements) {
                    await client.query(stmt);
                }
                await client.query(
                    'INSERT INTO _migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING',
                    [filename]
                );
                appliedNow.push(filename);
            }

            await client.query('COMMIT');
            return {
                applied: appliedNow,
                pendingManualOrFk: allFiles.filter(
                    (f) => !appliedIds.includes(f) && !appliedNow.includes(f) && (f.includes('foreign_keys') || f.includes('.manual.'))
                ),
            };
        } catch (err) {
            try {
                await client.query('ROLLBACK');
            } catch {
                // Ignore rollback failures so original error surfaces
            }
            throw err;
        } finally {
            if (typeof client.release === 'function') {
                await client.release();
            }
        }
    }

    // Legacy fallback when a plain sql helper (without Pool.connect) is supplied
    await dbOrPool`
        CREATE TABLE IF NOT EXISTS _migrations (
            id TEXT PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `;

    const appliedRows = await dbOrPool`SELECT id FROM _migrations`;
    const appliedIds = appliedRows.map((r) => r.id);
    const pending = selectPendingMigrations(allFiles, appliedIds, { includeFks, includeManual });

    if (pending.length === 0) {
        return {
            applied: [],
            pendingManualOrFk: allFiles.filter((f) => !appliedIds.includes(f) && (f.includes('foreign_keys') || f.includes('.manual.'))),
        };
    }

    const appliedNow = [];
    for (const filename of pending) {
        const fullPath = path.join(migrationsDir, filename);
        const content = fs.readFileSync(fullPath, 'utf8');
        const statements = splitSqlStatements(content);

        if (typeof dbOrPool.transaction === 'function') {
            await dbOrPool.transaction((tx) => {
                const queries = [tx`SELECT pg_advisory_xact_lock(${MIGRATION_ADVISORY_LOCK_KEY})`];
                for (const stmt of statements) {
                    if (typeof tx.query === 'function') {
                        queries.push(tx.query(stmt));
                    } else {
                        queries.push(dbOrPool.query(stmt));
                    }
                }
                queries.push(tx`INSERT INTO _migrations (id) VALUES (${filename}) ON CONFLICT (id) DO NOTHING`);
                return queries;
            });
        } else {
            for (const stmt of statements) {
                await dbOrPool.query(stmt);
            }
            await dbOrPool`INSERT INTO _migrations (id) VALUES (${filename}) ON CONFLICT (id) DO NOTHING`;
        }

        appliedNow.push(filename);
    }

    return {
        applied: appliedNow,
        pendingManualOrFk: allFiles.filter(
            (f) => !appliedIds.includes(f) && !appliedNow.includes(f) && (f.includes('foreign_keys') || f.includes('.manual.'))
        ),
    };
}

async function runCli() {
    loadEnvLocal();

    const dryRun = process.argv.includes('--dry-run') || process.env.npm_config_dry_run === 'true';
    const includeFks = process.argv.includes('--include-fks') || process.env.npm_config_include_fks === 'true';
    const expectedTarget = getCliFlagValue(process.argv, '--target-env');

    const envLabel = assertAppEnvLabel({
        expectedTarget,
        operationType: 'migrate',
    });

    const migrationsDir = path.join(process.cwd(), 'migrations');
    if (!fs.existsSync(migrationsDir)) {
        console.error('Migrations directory not found:', migrationsDir);
        process.exit(1);
    }

    const allFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();

    if (dryRun) {
        const dryUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
        if (dryUrl) {
            const { host, database } = parseTargetDatabaseInfo(dryUrl);
            console.log(`[DRY RUN] APP_ENV_LABEL=${envLabel} | Target database host: ${host} (database: ${database})`);
        } else {
            console.log(`[DRY RUN] APP_ENV_LABEL=${envLabel}`);
        }
        const pending = selectPendingMigrations(allFiles, [], { includeFks });
        console.log('[DRY RUN] Migrations selected:', pending);
        if (!includeFks && allFiles.some((f) => f.includes('foreign_keys'))) {
            console.log('[DRY RUN] Foreign-key migration skipped (run npm run report-orphans first, then pass --include-fks).');
        }
        return;
    }

    const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!dbUrl) {
        console.error('DATABASE_URL or POSTGRES_URL is missing');
        process.exit(1);
    }

    await confirmDatabaseWrite({
        dbUrl,
        actionLabel: includeFks ? `schema + foreign-key migration (${envLabel})` : `schema migration (${envLabel})`,
    });

    const pool = new Pool({ connectionString: dbUrl });
    try {
        const result = await runMigrationsWithLock(pool, migrationsDir, { includeFks });
        if (result.applied.length === 0) {
            console.log('All eligible migrations are already applied.');
        } else {
            for (const filename of result.applied) {
                console.log(`Applied ${filename}.`);
            }
        }
        if (!includeFks && result.pendingManualOrFk.some((f) => f.includes('foreign_keys'))) {
            console.log('Note: 002_foreign_keys.sql is pending. Run `npm run report-orphans` first, then run `npm run migrate -- --include-fks`.');
        }
    } finally {
        await pool.end();
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
    runCli().catch((err) => {
        console.error('Migration failed:', err?.message || err);
        process.exit(1);
    });
}
