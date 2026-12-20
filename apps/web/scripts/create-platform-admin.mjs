import crypto from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline';
import bcrypt from 'bcryptjs';
import { neon } from '@neondatabase/serverless';
import { assertAppEnvLabel, confirmDatabaseWrite, parseTargetDatabaseInfo } from './dbSafetyPrompt.mjs';
import { loadEnvLocal } from './migrate.mjs';

const BCRYPT_COST = 12;

function parseArgs(argv) {
    const args = { email: '', name: 'Platform Admin', confirmDb: '' };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--email' && argv[i + 1]) {
            args.email = String(argv[++i]).trim().toLowerCase();
        } else if (arg === '--name' && argv[i + 1]) {
            args.name = String(argv[++i]).trim();
        } else if (arg === '--confirm-db' && argv[i + 1]) {
            args.confirmDb = String(argv[++i]).trim();
        }
    }
    return args;
}

function promptLine(question) {
    return new Promise((resolve) => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        rl.question(question, (answer) => {
            rl.close();
            resolve(answer);
        });
    });
}

function promptHiddenPassword(question) {
    return new Promise((resolve) => {
        if (!process.stdin.isTTY) {
            resolve(promptLine(question));
            return;
        }
        process.stdout.write(question);
        const stdin = process.stdin;
        const onData = (char) => {
            const str = char.toString('utf8');
            if (str === '\r' || str === '\n' || str === '\u0004') {
                stdin.setRawMode(false);
                stdin.pause();
                stdin.removeListener('data', onData);
                process.stdout.write('\n');
                resolve(input);
            } else if (str === '\u0003') {
                process.exit(1);
            } else if (str === '\u007f' || str === '\b') {
                if (input.length > 0) input = input.slice(0, -1);
            } else {
                input += str;
            }
        };
        let input = '';
        stdin.setRawMode(true);
        stdin.resume();
        stdin.on('data', onData);
    });
}

async function run() {
    const appDir = process.cwd();
    loadEnvLocal(path.join(appDir, '.env.local'));
    assertAppEnvLabel({ operationType: 'admin' });
    const databaseUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!databaseUrl) {
        console.error('Missing DATABASE_URL or POSTGRES_URL.');
        process.exit(1);
    }

    const args = parseArgs(process.argv.slice(2));
    const email = args.email || String(await promptLine('Platform Admin Email: ')).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        console.error('A valid email address is required.');
        process.exit(1);
    }

    const name = args.name || 'Platform Admin';
    const password = await promptHiddenPassword('Platform Admin Password (min 12 chars, max 72 bytes): ');
    if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
        console.error('Password must be at least 12 characters and at most 72 UTF-8 bytes.');
        process.exit(1);
    }

    const confirmPassword = await promptHiddenPassword('Confirm Password: ');
    if (password !== confirmPassword) {
        console.error('Passwords do not match.');
        process.exit(1);
    }

    const meta = parseTargetDatabaseInfo(databaseUrl);
    await confirmDatabaseWrite({
        dbUrl: databaseUrl,
        actionLabel: `upsert platform admin ${email}`,
        argv: args.confirmDb ? ['node', 'create-platform-admin.mjs', `--confirm-host=${args.confirmDb}`] : process.argv,
    });

    const sql = neon(databaseUrl);
    const hash = await bcrypt.hash(password, BCRYPT_COST);

    await sql`
        INSERT INTO platform_admins (id, email, name, password_hash, is_active, token_version)
        VALUES (${crypto.randomUUID()}, ${email}, ${name}, ${hash}, true, 1)
        ON CONFLICT (email) DO UPDATE SET
            name = ${name},
            password_hash = ${hash},
            is_active = true,
            token_version = COALESCE(platform_admins.token_version, 1) + 1
    `;

    console.log(`Platform admin configured for ${email}.`);
}

run().catch((err) => {
    console.error('Failed to create platform admin:', err?.message || 'unknown');
    process.exit(1);
});
