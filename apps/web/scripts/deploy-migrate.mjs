import path from 'node:path';
import { Pool } from '@neondatabase/serverless';
import { assertAppEnvLabel, parseTargetDatabaseInfo } from './dbSafetyPrompt.mjs';
import { runMigrationsWithLock } from './migrate.mjs';

export function evaluateDeployMigration(env = process.env) {
    const vercelEnv = String(env.VERCEL_ENV || '').trim().toLowerCase();
    const runFlag = String(env.RUN_MIGRATIONS_ON_DEPLOY || '').trim().toLowerCase();
    const appEnvLabel = String(env.APP_ENV_LABEL || '').trim().toLowerCase();

    if (vercelEnv !== 'production' || runFlag !== 'true') {
        return {
            shouldRun: false,
            reason: `Skipped auto-migration (VERCEL_ENV=${vercelEnv || 'unset'}, RUN_MIGRATIONS_ON_DEPLOY=${runFlag || 'false'}).`,
        };
    }

    assertAppEnvLabel({
        appEnvLabel,
        vercelEnv,
        expectedTarget: 'production',
        operationType: 'migrate',
    });

    const dbUrl = env.DATABASE_URL || env.POSTGRES_URL;
    if (!dbUrl) {
        throw new Error('Auto-migration failed: DATABASE_URL is missing when RUN_MIGRATIONS_ON_DEPLOY=true');
    }

    return {
        shouldRun: true,
        dbUrl,
    };
}

export async function runDeployMigrations({
    env = process.env,
    sqlClient = null,
    migrationsDir = path.join(process.cwd(), 'migrations'),
    beforeApply = null,
} = {}) {
    const check = evaluateDeployMigration(env);
    if (!check.shouldRun) {
        console.log(check.reason);
        return { ran: false, applied: [] };
    }

    const { host, database } = parseTargetDatabaseInfo(check.dbUrl);
    console.log(`[DEPLOY MIGRATE] Running production migrations against ${host} (database: ${database})...`);

    const ownsPool = !sqlClient;
    const clientOrPool = sqlClient || new Pool({ connectionString: check.dbUrl });
    try {
        const result = await runMigrationsWithLock(clientOrPool, migrationsDir, {
            includeFks: false,
            includeManual: false,
            beforeApply,
        });

        console.log(`[DEPLOY MIGRATE] Completed. Applied ${result.applied.length} migration(s).`);
        return { ran: true, applied: result.applied };
    } finally {
        if (ownsPool && typeof clientOrPool.end === 'function') {
            await clientOrPool.end();
        }
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
    runDeployMigrations().catch((err) => {
        console.error('[DEPLOY MIGRATE] Fatal error — failing build so previous deployment stays live:', err?.message || err);
        process.exit(1);
    });
}
