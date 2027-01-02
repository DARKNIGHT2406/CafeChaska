import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { pathToFileURL } from 'node:url';
import { neon } from '@neondatabase/serverless';
import { assertAppEnvLabel, confirmDatabaseWrite, getCliFlagValue } from './dbSafetyPrompt.mjs';
import { resolveRepoRoot, validateOutFilePath } from './reset-default-passwords.mjs';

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

export function parseSeedCliArgs(argv = process.argv, repoRoot = resolveRepoRoot()) {
    const printPasswords = argv.includes('--print-passwords');
    const rawOutFile = getCliFlagValue(argv, '--out-file');
    const outFile = rawOutFile ? validateOutFilePath(rawOutFile, repoRoot) : '';
    return { printPasswords, outFile };
}

export function formatSeedOutputSummary(generatedCredentials, { outFile = '', printPasswords = false } = {}) {
    if (outFile) {
        fs.mkdirSync(path.dirname(outFile), { recursive: true, mode: 0o700 });
        const payload = generatedCredentials.map((cred) => JSON.stringify(cred)).join('\n') + '\n';
        fs.writeFileSync(outFile, payload, { encoding: 'utf8', mode: 0o600 });
        try {
            fs.chmodSync(outFile, 0o600);
        } catch {
            // Best-effort POSIX permissions enforcement
        }
    }

    if (printPasswords) {
        return {
            header: 'Generated credentials (--print-passwords opted in; store securely):',
            lines: generatedCredentials.map((cred) => `${cred.slug}: ${cred.password}`),
        };
    }

    return {
        header: outFile
            ? `Generated credentials written with mode 0600 to ${outFile} (redacted from stdout):`
            : 'Generated credentials redacted from stdout (re-run with --out-file=<external-path> or --print-passwords to inspect):',
        lines: generatedCredentials.map((cred) => `${cred.slug}: [REDACTED]`),
    };
}

async function run(argv = process.argv) {
    loadEnvLocal();
    const seedEnvLabel = assertAppEnvLabel({ operationType: 'seed' });
    const { printPasswords, outFile } = parseSeedCliArgs(argv);

    const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!dbUrl) {
        console.error('DATABASE_URL missing in environment or .env.local');
        process.exit(1);
    }

    const sql = neon(dbUrl);

    await confirmDatabaseWrite({
        dbUrl,
        actionLabel: `seed demo data (${seedEnvLabel})`,
    });

    await sql`
        CREATE TABLE IF NOT EXISTS cafes (
            id TEXT PRIMARY KEY,
            slug TEXT UNIQUE NOT NULL,
            name TEXT NOT NULL,
            password TEXT NOT NULL,
            theme TEXT DEFAULT 'japandi',
            created_at TIMESTAMPTZ DEFAULT NOW()
        )
    `;
    await sql`
        CREATE TABLE IF NOT EXISTS categories (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            cafe_id TEXT NOT NULL,
            created_at TIMESTAMPTZ DEFAULT NOW()
        )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_categories_cafe_id ON categories (cafe_id)`;

    await sql`
        CREATE TABLE IF NOT EXISTS menu_items (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT DEFAULT '',
            price NUMERIC NOT NULL,
            image_url TEXT DEFAULT '',
            images JSONB DEFAULT '[]'::jsonb,
            video_url TEXT DEFAULT '',
            ingredients JSONB DEFAULT '[]'::jsonb,
            category_id TEXT NOT NULL,
            cafe_id TEXT NOT NULL,
            created_at TIMESTAMPTZ DEFAULT NOW()
        )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_menu_items_cafe_cat ON menu_items (cafe_id, category_id)`;

    await sql`
        CREATE TABLE IF NOT EXISTS cafe_tables (
            id TEXT PRIMARY KEY,
            table_number TEXT NOT NULL,
            cafe_id TEXT NOT NULL,
            qr_code_data TEXT DEFAULT '',
            created_at TIMESTAMPTZ DEFAULT NOW(),
            UNIQUE (cafe_id, table_number)
        )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_cafe_tables_cafe_id ON cafe_tables (cafe_id)`;

    await sql`
        CREATE TABLE IF NOT EXISTS orders (
            id TEXT PRIMARY KEY,
            cafe_id TEXT NOT NULL,
            table_id TEXT NOT NULL,
            table_number TEXT DEFAULT '',
            items JSONB NOT NULL,
            total_amount NUMERIC NOT NULL,
            payment_status TEXT DEFAULT 'pending',
            status TEXT DEFAULT 'pending',
            notes TEXT DEFAULT '',
            customer_name TEXT DEFAULT 'Guest',
            created_at TIMESTAMPTZ DEFAULT NOW(),
            updated_at TIMESTAMPTZ DEFAULT NOW()
        )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_orders_cafe_created ON orders (cafe_id, created_at DESC)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_orders_cafe_status ON orders (cafe_id, status)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_orders_cafe_updated ON orders (cafe_id, updated_at DESC)`;

    const existing = await sql`SELECT COUNT(*)::int AS count FROM cafes`;
    if (existing[0]?.count > 0) {
        console.log(`Database already has ${existing[0].count} cafes. Skipping seed.`);
        return;
    }

    const categoriesList = ['Beverages', 'Snacks', 'Mains', 'Desserts', 'Specials'];
    const cafeRows = [];
    const categoryRows = [];
    const itemRows = [];
    const generatedCredentials = [];

    for (let i = 1; i <= 50; i++) {
        const idStr = String(i).padStart(3, '0');
        const slug = `CAFE${idStr}`;
        let rawPassword;
        do {
            rawPassword = crypto.randomBytes(12).toString('base64url');
        } while (rawPassword.toLowerCase().includes(slug.toLowerCase()));
        const hashed = await bcrypt.hash(rawPassword, 12);
        generatedCredentials.push({ slug, password: rawPassword });
        cafeRows.push({
            id: crypto.randomUUID(),
            slug,
            name: slug,
            password: hashed,
            theme: 'japandi',
        });

        for (const catName of categoriesList) {
            const catId = crypto.randomUUID();
            categoryRows.push({ id: catId, name: catName, cafe_id: slug });
            for (let j = 1; j <= 10; j++) {
                itemRows.push({
                    id: crypto.randomUUID(),
                    name: `${catName} Item ${j}`,
                    description: `Delicious ${catName.toLowerCase()} with premium ingredients.`,
                    price: Math.floor(Math.random() * 450) + 50,
                    image_url: 'https://placehold.co/400',
                    category_id: catId,
                    cafe_id: slug,
                    ingredients: ['Salt', 'Pepper', 'Love'],
                });
            }
        }
    }

    console.log(`Inserting ${cafeRows.length} cafes, ${categoryRows.length} categories, ${itemRows.length} menu items...`);

    await sql`
        INSERT INTO cafes (id, slug, name, password, theme)
        SELECT * FROM jsonb_to_recordset(${JSON.stringify(cafeRows)}::jsonb)
        AS t(id text, slug text, name text, password text, theme text)
        ON CONFLICT (slug) DO NOTHING
    `;

    await sql`
        INSERT INTO categories (id, name, cafe_id)
        SELECT * FROM jsonb_to_recordset(${JSON.stringify(categoryRows)}::jsonb)
        AS t(id text, name text, cafe_id text)
    `;

    // Insert menu items in chunks of 500
    for (let idx = 0; idx < itemRows.length; idx += 500) {
        const chunk = itemRows.slice(idx, idx + 500);
        await sql`
            INSERT INTO menu_items (id, name, description, price, image_url, category_id, cafe_id, ingredients)
            SELECT * FROM jsonb_to_recordset(${JSON.stringify(chunk)}::jsonb)
            AS t(id text, name text, description text, price numeric, image_url text, category_id text, cafe_id text, ingredients jsonb)
        `;
    }

    console.log('Successfully seeded 50 cafes (CAFE001..CAFE050) into Neon Postgres!');
    const summary = formatSeedOutputSummary(generatedCredentials, { outFile, printPasswords });
    console.log(summary.header);
    for (const line of summary.lines) {
        console.log(line);
    }
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
    run().catch((err) => {
        console.error('Seed failed:', err);
        process.exit(1);
    });
}
