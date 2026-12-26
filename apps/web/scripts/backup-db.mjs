import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { assertAppEnvLabel, getCliFlagValue, parseTargetDatabaseInfo } from './dbSafetyPrompt.mjs';

export function resolveRepoRoot(startDir = process.cwd()) {
    let dir = path.resolve(startDir);
    while (true) {
        if (fs.existsSync(path.join(dir, '.git'))) {
            return dir;
        }
        const parent = path.dirname(dir);
        if (parent === dir) {
            return path.resolve(startDir);
        }
        dir = parent;
    }
}

export function validateBackupOutDir(outDir, repoRoot) {
    if (!outDir || !String(outDir).trim()) {
        throw new Error('Missing --out-dir=<directory>. Specify a backup directory outside the repository.');
    }

    const resolvedRepo = path.resolve(repoRoot);
    const resolvedOut = path.resolve(String(outDir).trim());
    const rel = path.relative(resolvedRepo, resolvedOut);

    const isInsideRepo =
        rel === '' ||
        (!rel.startsWith('..') && !path.isAbsolute(rel));

    if (isInsideRepo) {
        throw new Error(
            `Refusing to write backup inside the repository (${resolvedOut}). Choose an external folder such as /tmp or a dedicated backup drive.`
        );
    }

    return resolvedOut;
}

export function prepareBackupRun({
    env = process.env,
    argv = process.argv,
    repoRoot = resolveRepoRoot(),
} = {}) {
    const envLabel = assertAppEnvLabel({
        appEnvLabel: env.APP_ENV_LABEL,
        vercelEnv: env.VERCEL_ENV,
        operationType: 'backup',
    });

    const dbUrl = env.DATABASE_URL || env.POSTGRES_URL;
    if (!dbUrl) {
        throw new Error('DATABASE_URL or POSTGRES_URL is required in environment.');
    }

    const rawOutDir = getCliFlagValue(argv, '--out-dir');
    const outDir = validateBackupOutDir(rawOutDir, repoRoot);
    const { host, database } = parseTargetDatabaseInfo(dbUrl);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outFile = path.join(outDir, `cafechaska-${envLabel}-${database}-${stamp}.dump`);

    return {
        envLabel,
        dbUrl,
        host,
        database,
        outDir,
        outFile,
    };
}

function main() {
    const plan = prepareBackupRun();
    console.log(`Starting logical backup (${plan.envLabel}) from host ${plan.host} (database: ${plan.database})`);
    fs.mkdirSync(plan.outDir, { recursive: true });

    const res = spawnSync(
        'pg_dump',
        ['--format=custom', '--no-owner', '--no-privileges', `--file=${plan.outFile}`, plan.dbUrl],
        { stdio: ['ignore', 'inherit', 'inherit'] }
    );

    if (res.error) {
        throw new Error(`pg_dump execution failed: ${res.error.message}. Ensure PostgreSQL client tools are installed.`);
    }
    if (res.status !== 0) {
        throw new Error(`pg_dump exited with status ${res.status}`);
    }

    console.log(`Backup written successfully to ${plan.outFile}`);
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
    try {
        main();
    } catch (err) {
        console.error('Backup aborted:', err?.message || 'unknown error');
        process.exit(1);
    }
}
