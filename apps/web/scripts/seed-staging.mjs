import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { neon } from '@neondatabase/serverless';
import { assertAppEnvLabel, confirmDatabaseWrite, parseTargetDatabaseInfo } from './dbSafetyPrompt.mjs';
import { loadEnvLocal } from './migrate.mjs';

const BCRYPT_COST = 12;

function generateNonSlugPassword(slug) {
    let raw = '';
    do {
        raw = crypto.randomBytes(12).toString('base64url');
    } while (raw.toLowerCase().includes(slug.toLowerCase()));
    return raw;
}

async function run() {
    loadEnvLocal();

    const envLabel = assertAppEnvLabel({ operationType: 'seed' });
    const dryRun = process.argv.includes('--dry-run');
    const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!dbUrl) {
        console.error('DATABASE_URL or POSTGRES_URL is missing');
        process.exit(1);
    }

    const { host, database } = parseTargetDatabaseInfo(dbUrl);
    if (dryRun) {
        console.log(`[DRY RUN] Staging seed target (${envLabel}): ${host} (database: ${database})`);
        console.log('[DRY RUN] Would upsert STAGE001 and STAGE002 with random passwords.');
        return;
    }

    await confirmDatabaseWrite({
        dbUrl,
        actionLabel: `staging seed (${envLabel})`,
    });

    const sql = neon(dbUrl);
    const demoCafes = [
        {
            slug: 'STAGE001',
            name: 'Chaska Demo Bistro',
            categories: ['Hot Beverages', 'Snacks'],
            items: [
                { catIdx: 0, name: 'Masala Chai', price: 45, isVeg: true },
                { catIdx: 1, name: 'Paneer Grilled Sandwich', price: 140, isVeg: true },
            ],
        },
        {
            slug: 'STAGE002',
            name: 'Chaska Demo Roastery',
            categories: ['Cold Brews', 'Bakery'],
            items: [
                { catIdx: 0, name: 'Classic Iced Latte', price: 160, isVeg: true },
                { catIdx: 1, name: 'Butter Croissant', price: 120, isVeg: true },
            ],
        },
    ];

    const createdCredentials = [];

    for (const demo of demoCafes) {
        const existing = await sql`SELECT slug FROM cafes WHERE slug = ${demo.slug} LIMIT 1`;
        if (existing.length > 0) {
            console.log(`${demo.slug} already exists — skipping.`);
            continue;
        }

        const rawPassword = generateNonSlugPassword(demo.slug);
        const hash = await bcrypt.hash(rawPassword, BCRYPT_COST);
        const cafeId = crypto.randomUUID();
        const ownerId = crypto.randomUUID();

        await sql`
            INSERT INTO cafes (id, slug, name, password, theme, token_version)
            VALUES (${cafeId}, ${demo.slug}, ${demo.name}, ${hash}, 'japandi', 1)
        `;

        await sql`
            INSERT INTO cafe_users (
                id, cafe_id, name, username, password_hash, role, is_active, must_change_password, token_version
            )
            VALUES (${ownerId}, ${demo.slug}, ${demo.name}, 'owner', ${hash}, 'owner', true, false, 1)
            ON CONFLICT (cafe_id, username) DO NOTHING
        `;

        await sql`
            INSERT INTO subscriptions (id, cafe_slug, plan_code, status)
            VALUES (${crypto.randomUUID()}, ${demo.slug}, 'legacy', 'active')
            ON CONFLICT DO NOTHING
        `;

        const catIds = [];
        for (const catName of demo.categories) {
            const catId = crypto.randomUUID();
            catIds.push(catId);
            await sql`
                INSERT INTO categories (id, name, cafe_id)
                VALUES (${catId}, ${catName}, ${demo.slug})
            `;
        }

        for (const item of demo.items) {
            await sql`
                INSERT INTO menu_items (id, name, description, price, category_id, cafe_id, is_veg, is_available)
                VALUES (${crypto.randomUUID()}, ${item.name}, '', ${item.price}, ${catIds[item.catIdx]}, ${demo.slug}, ${item.isVeg}, true)
            `;
        }

        for (const tableNo of ['Table 1', 'Table 2']) {
            await sql`
                INSERT INTO cafe_tables (id, table_number, cafe_id, qr_code_data)
                VALUES (${crypto.randomUUID()}, ${tableNo}, ${demo.slug}, '')
            `;
        }

        createdCredentials.push({ slug: demo.slug, name: demo.name, username: 'owner', password: rawPassword });
    }

    if (createdCredentials.length > 0) {
        console.log('Staging demo cafes created. Save these generated passwords (printed once):');
        console.table(createdCredentials);
    }
}

run().catch((err) => {
    console.error('Staging seed failed:', err?.message || err);
    process.exit(1);
});
