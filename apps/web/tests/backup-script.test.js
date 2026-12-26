import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { prepareBackupRun, validateBackupOutDir } from '../scripts/backup-db.mjs';

describe('Phase 5: Local logical backup script safety guards', () => {
    const repoRoot = path.resolve(process.cwd(), '..', '..');

    it('refuses missing APP_ENV_LABEL, cross-env VERCEL_ENV, missing DATABASE_URL, and in-repo output directories', () => {
        const externalDir = path.join(os.tmpdir(), 'cafechaska-backups-test');

        expect(() =>
            prepareBackupRun({
                env: { DATABASE_URL: 'postgresql://u:secret@host/db' },
                argv: ['node', 'backup-db.mjs', `--out-dir=${externalDir}`],
                repoRoot,
            })
        ).toThrow(/APP_ENV_LABEL is required/);

        expect(() =>
            prepareBackupRun({
                env: { APP_ENV_LABEL: 'staging', VERCEL_ENV: 'production', DATABASE_URL: 'postgresql://u:secret@host/db' },
                argv: ['node', 'backup-db.mjs', `--out-dir=${externalDir}`],
                repoRoot,
            })
        ).toThrow(/VERCEL_ENV="production"/);

        expect(() =>
            prepareBackupRun({
                env: { APP_ENV_LABEL: 'staging' },
                argv: ['node', 'backup-db.mjs', `--out-dir=${externalDir}`],
                repoRoot,
            })
        ).toThrow(/DATABASE_URL or POSTGRES_URL is required/);

        expect(() =>
            prepareBackupRun({
                env: { APP_ENV_LABEL: 'staging', DATABASE_URL: 'postgresql://u:secret@host/db' },
                argv: ['node', 'backup-db.mjs'],
                repoRoot,
            })
        ).toThrow(/Missing --out-dir/);

        expect(() => validateBackupOutDir(repoRoot, repoRoot)).toThrow(/inside the repository/);
        expect(() => validateBackupOutDir(path.join(repoRoot, 'apps', 'web', 'backups'), repoRoot)).toThrow(
            /inside the repository/
        );
    });

    it('prepares sanitized backup metadata for valid external directories without exposing URL credentials', () => {
        const externalDir = path.join(os.tmpdir(), 'cafechaska-backups-test');
        const plan = prepareBackupRun({
            env: {
                APP_ENV_LABEL: 'staging',
                DATABASE_URL: 'postgresql://dbuser:TopSecretPass99@ep-staging.neon.tech/neondb?sslmode=require',
            },
            argv: ['node', 'backup-db.mjs', `--out-dir=${externalDir}`],
            repoRoot,
        });

        expect(plan.envLabel).toBe('staging');
        expect(plan.host).toBe('ep-staging.neon.tech');
        expect(plan.database).toBe('neondb');
        expect(plan.outDir).toBe(path.resolve(externalDir));
        expect(plan.outFile).toContain('cafechaska-staging-neondb-');
        expect(plan.outFile).not.toContain('TopSecretPass99');
    });
});
