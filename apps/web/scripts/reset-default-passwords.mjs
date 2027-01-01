import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { pathToFileURL } from 'node:url';
import { neon } from '@neondatabase/serverless';
import {
    assertAppEnvLabel,
    confirmDatabaseWrite,
    getCliFlagValue,
    parseTargetDatabaseInfo,
} from './dbSafetyPrompt.mjs';

const BCRYPT_COST = 12;

function loadEnvLocal() {
    const envPath = path.join(process.cwd(), '.env.local');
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

/**
 * Ensures --out-file never places plaintext passwords inside the Git working tree.
 */
export function validateOutFilePath(outFile, repoRoot = resolveRepoRoot()) {
    const trimmed = String(outFile || '').trim();
    if (!trimmed) return '';
    const resolvedRepo = path.resolve(repoRoot);
    const resolvedOut = path.resolve(trimmed);
    const rel = path.relative(resolvedRepo, resolvedOut);
    const isInsideRepo = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    if (isInsideRepo) {
        throw new Error(
            `Refusing to write credentials file inside the repository (${resolvedOut}). Choose an external path (e.g. /tmp/cafechaska-resets.ndjson).`
        );
    }
    return resolvedOut;
}

export async function isPasswordEqualToSlug(storedValue, slug) {
    if (!storedValue || !slug) return false;
    if (storedValue === slug) return true;
    return bcrypt.compare(slug, storedValue).catch(() => false);
}

async function detectSchemaCapabilities(sql) {
    const colRows = await sql`
        SELECT table_name, column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND (
              (table_name = 'cafes' AND column_name = 'token_version')
              OR (table_name = 'cafe_users' AND column_name IN ('password_hash', 'token_version', 'must_change_password', 'temp_password_expires_at'))
          )
    `;
    const cafeCols = new Set(colRows.filter((r) => r.table_name === 'cafes').map((r) => r.column_name));
    const userCols = new Set(colRows.filter((r) => r.table_name === 'cafe_users').map((r) => r.column_name));
    return {
        hasCafeTokenVersion: cafeCols.has('token_version'),
        hasCafeUsers: userCols.has('password_hash') && userCols.has('token_version'),
        hasMustChangePassword: userCols.has('must_change_password'),
        hasTempPasswordExpiresAt: userCols.has('temp_password_expires_at'),
    };
}

function appendCredentialRecord(outFilePath, record) {
    if (!outFilePath) return;
    fs.appendFileSync(outFilePath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
}

/**
 * Checks cafes.password AND cafe_users.password_hash (role = 'owner') for default slug passwords,
 * then atomically rotates both tables inside one transaction per matched cafe.
 */
export async function runResetDefaultPasswords({
    sql,
    dryRun = false,
    outFile = '',
    printPasswords = false,
    repoRoot = resolveRepoRoot(),
    logger = console,
} = {}) {
    if (!sql) {
        throw new Error('Database sql client is required');
    }

    const resolvedOutFile = outFile ? validateOutFilePath(outFile, repoRoot) : '';

    if (!dryRun) {
        await sql`ALTER TABLE cafes ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1`;
    }

    const caps = await detectSchemaCapabilities(sql);

    const cafes = await sql`
        SELECT id, slug, name, password
        FROM cafes
        ORDER BY slug ASC
    `;

    const ownerUsersByCafe = new Map();
    if (caps.hasCafeUsers) {
        const ownerRows = await sql`
            SELECT id, cafe_id, password_hash
            FROM cafe_users
            WHERE role = 'owner'
            ORDER BY created_at ASC
        `;
        for (const owner of ownerRows) {
            const list = ownerUsersByCafe.get(owner.cafe_id) || [];
            list.push(owner);
            ownerUsersByCafe.set(owner.cafe_id, list);
        }
    }

    if (!dryRun && resolvedOutFile) {
        fs.mkdirSync(path.dirname(resolvedOutFile), { recursive: true });
        fs.writeFileSync(resolvedOutFile, '', { encoding: 'utf8', mode: 0o600 });
        try {
            fs.chmodSync(resolvedOutFile, 0o600);
        } catch {
            // Windows ACLs ignore POSIX chmod bits without failing functionality
        }
    }

    const resetResults = [];

    for (const cafe of cafes) {
        if (!cafe.slug) continue;
        const ownerRows = ownerUsersByCafe.get(cafe.slug) || [];

        let matchesDefault = await isPasswordEqualToSlug(cafe.password, cafe.slug);
        if (!matchesDefault) {
            for (const owner of ownerRows) {
                if (await isPasswordEqualToSlug(owner.password_hash, cafe.slug)) {
                    matchesDefault = true;
                    break;
                }
            }
        }

        if (!matchesDefault) continue;

        if (dryRun) {
            logger.log(
                `[DRY RUN] Would reset ${cafe.slug} (${cafe.name || cafe.slug}; owner rows: ${ownerRows.length})`
            );
            resetResults.push({
                slug: cafe.slug,
                name: cafe.name || cafe.slug,
                ownerRows: ownerRows.length,
                wouldReset: true,
            });
            continue;
        }

        const newPassword = crypto.randomBytes(12).toString('base64url');
        const hashed = await bcrypt.hash(newPassword, BCRYPT_COST);

        // Persist the credential BEFORE executing the transaction so a mid-run crash never loses it.
        if (resolvedOutFile) {
            appendCredentialRecord(resolvedOutFile, {
                slug: cafe.slug,
                name: cafe.name || cafe.slug,
                newPassword,
                ownerRows: ownerRows.length,
                ts: new Date().toISOString(),
            });
        }
        if (printPasswords) {
            logger.log(`Resetting ${cafe.slug} -> ${newPassword}`);
        } else {
            logger.log(`Resetting ${cafe.slug} (password updated; redacted from stdout)`);
        }

        await sql.transaction((tx) => {
            const ops = [
                tx`
                    UPDATE cafes
                    SET
                        password = ${hashed},
                        token_version = COALESCE(token_version, 1) + 1
                    WHERE id = ${cafe.id}
                `,
            ];

            if (caps.hasCafeUsers) {
                if (caps.hasMustChangePassword && caps.hasTempPasswordExpiresAt) {
                    ops.push(tx`
                        UPDATE cafe_users
                        SET
                            password_hash = ${hashed},
                            token_version = COALESCE(token_version, 1) + 1,
                            must_change_password = true,
                            temp_password_expires_at = NULL
                        WHERE cafe_id = ${cafe.slug}
                          AND role = 'owner'
                    `);
                } else if (caps.hasMustChangePassword) {
                    ops.push(tx`
                        UPDATE cafe_users
                        SET
                            password_hash = ${hashed},
                            token_version = COALESCE(token_version, 1) + 1,
                            must_change_password = true
                        WHERE cafe_id = ${cafe.slug}
                          AND role = 'owner'
                    `);
                } else {
                    ops.push(tx`
                        UPDATE cafe_users
                        SET
                            password_hash = ${hashed},
                            token_version = COALESCE(token_version, 1) + 1
                        WHERE cafe_id = ${cafe.slug}
                          AND role = 'owner'
                    `);
                }
            }

            return ops;
        });

        resetResults.push({
            slug: cafe.slug,
            name: cafe.name || cafe.slug,
            ownerRowsUpdated: ownerRows.length,
            ...(printPasswords ? { newPassword } : { passwordStatus: 'rotated (redacted)' }),
        });
    }

    if (resetResults.length === 0) {
        logger.log('No cafes found with password equal to their cafe ID.');
        return { dryRun, resetCount: 0, results: [] };
    }

    if (dryRun) {
        logger.log(`Dry run: ${resetResults.length} cafe(s) still use their cafe ID as password:`);
        logger.table(resetResults);
        logger.log('Re-run without --dry-run (with --out-file=<path> or --print-passwords) to apply password resets.');
    } else if (printPasswords) {
        logger.log(`Reset passwords for ${resetResults.length} cafe(s). Save these credentials securely:`);
        logger.table(resetResults);
    } else {
        logger.log(
            `Reset passwords for ${resetResults.length} cafe(s).${resolvedOutFile ? ` Credentials written with mode 0600 to ${resolvedOutFile}.` : ''}`
        );
        logger.table(resetResults);
    }

    return { dryRun, resetCount: resetResults.length, outFile: resolvedOutFile || null, results: resetResults };
}

export function parseResetCliArgs(argv = process.argv, repoRoot = resolveRepoRoot()) {
    const dryRun = argv.includes('--dry-run');
    const printPasswords = argv.includes('--print-passwords');
    const rawOutFile = getCliFlagValue(argv, '--out-file');
    const outFile = rawOutFile ? validateOutFilePath(rawOutFile, repoRoot) : '';

    if (!dryRun && !outFile && !printPasswords) {
        throw new Error(
            'Aborted reset: pass --out-file=<external-path> (mode 0600, recommended) or --print-passwords to explicitly opt into stdout output.'
        );
    }

    return { dryRun, printPasswords, outFile };
}

async function main() {
    loadEnvLocal();
    assertAppEnvLabel({ operationType: 'reset' });

    const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!dbUrl) {
        console.error('DATABASE_URL or POSTGRES_URL is missing in environment or .env.local');
        process.exit(1);
    }

    const cliOpts = parseResetCliArgs(process.argv);

    if (cliOpts.dryRun) {
        const { host, database } = parseTargetDatabaseInfo(dbUrl);
        console.log(`[DRY RUN] Target database host: ${host} (database: ${database})`);
    } else {
        await confirmDatabaseWrite({
            dbUrl,
            actionLabel: 'default password reset',
        });
    }

    const sql = neon(dbUrl);
    await runResetDefaultPasswords({
        sql,
        dryRun: cliOpts.dryRun,
        outFile: cliOpts.outFile,
        printPasswords: cliOpts.printPasswords,
    });
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
    main().catch((err) => {
        console.error('Password reset script failed:', err?.message || err);
        process.exit(1);
    });
}
