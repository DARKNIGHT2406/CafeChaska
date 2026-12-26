import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { neon } from '@neondatabase/serverless';
import { assertAppEnvLabel } from './dbSafetyPrompt.mjs';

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

export async function collectOrphanReport(sql) {
    const [
        orphanCategories,
        orphanMenuCafe,
        orphanMenuCat,
        orphanTables,
        orphanOrdersCafe,
        orphanOrdersTable,
    ] = await Promise.all([
        sql`
            SELECT c.id, c.cafe_id, c.name
            FROM categories c
            LEFT JOIN cafes cf ON cf.slug = c.cafe_id
            WHERE cf.slug IS NULL
            LIMIT 100
        `,
        sql`
            SELECT m.id, m.cafe_id, m.name
            FROM menu_items m
            LEFT JOIN cafes cf ON cf.slug = m.cafe_id
            WHERE cf.slug IS NULL
            LIMIT 100
        `,
        sql`
            SELECT m.id, m.cafe_id, m.category_id, m.name
            FROM menu_items m
            LEFT JOIN categories c ON c.id = m.category_id
            WHERE c.id IS NULL OR c.cafe_id <> m.cafe_id
            LIMIT 100
        `,
        sql`
            SELECT t.id, t.cafe_id, t.table_number
            FROM cafe_tables t
            LEFT JOIN cafes cf ON cf.slug = t.cafe_id
            WHERE cf.slug IS NULL
            LIMIT 100
        `,
        sql`
            SELECT o.id, o.cafe_id, o.created_at
            FROM orders o
            LEFT JOIN cafes cf ON cf.slug = o.cafe_id
            WHERE cf.slug IS NULL
            LIMIT 100
        `,
        sql`
            SELECT o.id, o.cafe_id, o.table_id, o.table_number, o.created_at
            FROM orders o
            LEFT JOIN cafe_tables t ON t.id = o.table_id
            WHERE o.table_id IS NOT NULL AND t.id IS NULL
            LIMIT 100
        `,
    ]);

    const report = {
        categories_without_cafe: orphanCategories.length,
        menu_items_without_cafe: orphanMenuCafe.length,
        menu_items_without_matching_category: orphanMenuCat.length,
        tables_without_cafe: orphanTables.length,
        orders_without_cafe: orphanOrdersCafe.length,
        orders_with_deleted_table_id: orphanOrdersTable.length,
    };

    return {
        report,
        totalOrphans: Object.values(report).reduce((sum, n) => sum + n, 0),
        orphanCategories,
        orphanMenuCafe,
        orphanMenuCat,
        orphanTables,
        orphanOrdersCafe,
        orphanOrdersTable,
    };
}

async function main() {
    loadEnvLocal();
    assertAppEnvLabel({ operationType: 'report-orphans' });
    const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!dbUrl) {
        console.error('DATABASE_URL or POSTGRES_URL is missing');
        process.exit(1);
    }

    const sql = neon(dbUrl);
    const {
        report,
        totalOrphans,
        orphanCategories,
        orphanMenuCafe,
        orphanMenuCat,
        orphanTables,
        orphanOrdersCafe,
        orphanOrdersTable,
    } = await collectOrphanReport(sql);

    console.log('=== CafeChaska Read-Only Orphan Report ===');
    console.table(report);

    if (totalOrphans === 0) {
        console.log('Clean: 0 orphan rows detected. Safe to run `npm run migrate -- --include-fks`.');
        return;
    }

    if (orphanCategories.length) console.log('Sample orphan categories:', orphanCategories.slice(0, 5));
    if (orphanMenuCafe.length) console.log('Sample orphan menu_items (cafe):', orphanMenuCafe.slice(0, 5));
    if (orphanMenuCat.length) console.log('Sample orphan menu_items (category):', orphanMenuCat.slice(0, 5));
    if (orphanTables.length) console.log('Sample orphan cafe_tables:', orphanTables.slice(0, 5));
    if (orphanOrdersCafe.length) console.log('Sample orphan orders (cafe):', orphanOrdersCafe.slice(0, 5));
    if (orphanOrdersTable.length) {
        console.log('Sample orders referencing deleted tables (preserving table_number; nullify table_id before FK migration):', orphanOrdersTable.slice(0, 5));
    }
    process.exitCode = 2;
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
    main().catch((err) => {
        console.error('Orphan report failed:', err?.message || err);
        process.exit(1);
    });
}
