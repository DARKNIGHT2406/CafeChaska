import crypto from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { neon } from '@neondatabase/serverless';
import { assertAppEnvLabel, confirmDatabaseWrite, getCliFlagValue } from './dbSafetyPrompt.mjs';
import { loadEnvLocal } from './migrate.mjs';

export async function resetPlatformAdmin2fa(sql, { email, reason = 'cli_2fa_reset' } = {}) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        throw new Error('A valid super-admin email is required.');
    }

    const rows = await sql`
        SELECT
            id,
            email,
            COALESCE(totp_enabled, false) AS totp_enabled,
            COALESCE(token_version, 1) AS token_version
        FROM platform_admins
        WHERE LOWER(email) = ${cleanEmail}
        LIMIT 1
    `;

    if (rows.length === 0) {
        throw new Error(`No platform_admins account found for ${cleanEmail}`);
    }

    const admin = rows[0];
    const currentVersion = Number(admin.token_version || 1);
    const nextVersion = currentVersion + 1;

    await sql.transaction((tx) => [
        tx`
            UPDATE platform_admins
            SET totp_enabled = false,
                totp_secret_enc = NULL,
                totp_last_used_step = NULL,
                totp_enabled_at = NULL,
                token_version = COALESCE(token_version, 1) + 1
            WHERE id = ${admin.id}
        `,
        tx`
            UPDATE platform_admin_backup_codes
            SET used_at = NOW()
            WHERE admin_id = ${admin.id}
              AND used_at IS NULL
        `,
        tx`
            INSERT INTO platform_audit_logs (
                id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state
            )
            VALUES (
                ${crypto.randomUUID()},
                ${admin.id},
                ${admin.email},
                '2fa_reset_cli',
                '',
                'cli',
                ${String(reason || 'cli_2fa_reset').slice(0, 240)},
                ${JSON.stringify({ totpEnabled: Boolean(admin.totp_enabled), tokenVersion: currentVersion })}::jsonb,
                ${JSON.stringify({ totpEnabled: false, tokenVersion: nextVersion })}::jsonb
            )
        `,
    ]);

    return {
        adminId: String(admin.id),
        email: String(admin.email),
        previousTokenVersion: currentVersion,
        newTokenVersion: nextVersion,
    };
}

async function runCli() {
    const appDir = process.cwd();
    loadEnvLocal(path.join(appDir, '.env.local'));
    assertAppEnvLabel({ operationType: 'admin' });

    const databaseUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!databaseUrl) {
        console.error('Missing DATABASE_URL or POSTGRES_URL.');
        process.exit(1);
    }

    let email = getCliFlagValue(process.argv, '--email').toLowerCase();
    const reason = getCliFlagValue(process.argv, '--reason') || 'cli_2fa_reset';

    if (!email) {
        if (!process.stdin.isTTY) {
            console.error('Pass --email=<admin@email> in non-interactive mode.');
            process.exit(1);
        }
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        try {
            email = String(await rl.question('Platform Admin Email to reset 2FA: ')).trim().toLowerCase();
        } finally {
            rl.close();
        }
    }

    await confirmDatabaseWrite({
        dbUrl: databaseUrl,
        actionLabel: `reset 2FA & revoke sessions for platform admin ${email}`,
        argv: process.argv,
    });

    const sql = neon(databaseUrl);
    const result = await resetPlatformAdmin2fa(sql, { email, reason });
    console.log(
        `2FA reset complete for ${result.email} (token_version ${result.previousTokenVersion} -> ${result.newTokenVersion}). All prior sessions revoked.`
    );
}

const isDirectRun =
    Boolean(process.argv[1]) &&
    import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
    runCli().catch((err) => {
        console.error('Failed to reset platform admin 2FA:', err?.message || 'unknown');
        process.exit(1);
    });
}
