import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { neon } from '@neondatabase/serverless';
import { assertAppEnvLabel, confirmDatabaseWrite, parseTargetDatabaseInfo } from './dbSafetyPrompt.mjs';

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

loadEnvLocal();

assertAppEnvLabel({ operationType: 'reset' });

const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
if (!dbUrl) {
    console.error('DATABASE_URL or POSTGRES_URL is missing in environment or .env.local');
    process.exit(1);
}

const dryRun = process.argv.includes('--dry-run');
const sql = neon(dbUrl);

async function main() {
    if (dryRun) {
        const { host, database } = parseTargetDatabaseInfo(dbUrl);
        console.log(`[DRY RUN] Target database host: ${host} (database: ${database})`);
    } else {
        await confirmDatabaseWrite({
            dbUrl,
            actionLabel: 'default password reset',
        });
        await sql`ALTER TABLE cafes ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1`;
    }

    const cafes = await sql`
        SELECT id, slug, name, password
        FROM cafes
        ORDER BY slug ASC
    `;

    const resetCredentials = [];

    for (const cafe of cafes) {
        if (!cafe.slug || !cafe.password) continue;

        let matchesDefault = cafe.password === cafe.slug;
        if (!matchesDefault) {
            matchesDefault = await bcrypt.compare(cafe.slug, cafe.password).catch(() => false);
        }

        if (!matchesDefault) continue;

        const newPassword = crypto.randomBytes(12).toString('base64url');
        if (dryRun) {
            console.log(`[DRY RUN] Would reset ${cafe.slug} (${cafe.name || cafe.slug})`);
        } else {
            const hashed = await bcrypt.hash(newPassword, 12);
            console.log(`Resetting ${cafe.slug} -> ${newPassword}`);
            await sql`
                UPDATE cafes
                SET
                    password = ${hashed},
                    token_version = COALESCE(token_version, 1) + 1
                WHERE id = ${cafe.id}
            `;
        }

        resetCredentials.push({
            slug: cafe.slug,
            name: cafe.name || cafe.slug,
            ...(dryRun ? { wouldReset: true } : { newPassword }),
        });
    }

    if (resetCredentials.length === 0) {
        console.log('No cafes found with password equal to their cafe ID.');
        return;
    }

    if (dryRun) {
        console.log(`Dry run: ${resetCredentials.length} cafe(s) still use their cafe ID as password:`);
        console.table(resetCredentials);
        console.log('Re-run without --dry-run to apply password resets.');
    } else {
        console.log(`Reset passwords for ${resetCredentials.length} cafe(s). Save these credentials securely:`);
        console.table(resetCredentials);
    }
}

main().catch((err) => {
    console.error('Password reset script failed:', err);
    process.exit(1);
});
