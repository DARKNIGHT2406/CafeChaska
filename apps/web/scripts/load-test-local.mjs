import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { assertLocalLoadTestTarget } from './load-test-sse.mjs';

function buildTaggedSql(pg) {
    async function sql(strings, ...values) {
        let text = '';
        const params = [];
        for (let i = 0; i < strings.length; i++) {
            text += strings[i];
            if (i < values.length) {
                params.push(values[i] instanceof Date ? values[i].toISOString() : values[i] ?? null);
                text += `$${params.length}`;
            }
        }
        const res = await pg.query(text, params);
        return res.rows || [];
    }
    return sql;
}

function summarizeLatencies(values) {
    if (!values.length) return { count: 0, minMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
    const sorted = [...values].sort((a, b) => a - b);
    const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
    return {
        count: sorted.length,
        minMs: Number(sorted[0].toFixed(2)),
        p50Ms: Number(pick(0.5).toFixed(2)),
        p95Ms: Number(pick(0.95).toFixed(2)),
        maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
    };
}

export async function runLocalSqlLoadBenchmark({
    menuReads = 120,
    tableLookups = 80,
    sseChecks = 40,
    orderWrites = 30,
    concurrency = 25,
} = {}) {
    const pg = new PGlite();
    const sql = buildTaggedSql(pg);

    const migrationsDir = path.resolve(process.cwd(), 'migrations');
    for (const file of ['001_schema_and_indexes.sql', '008_orders_stream_index.sql']) {
        const raw = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
        await pg.exec(raw);
    }

    await sql`INSERT INTO cafes (id, slug, name, password) VALUES ('c-load', 'LOAD01', 'Load Cafe', 'hash')`;
    await sql`INSERT INTO cafe_tables (id, table_number, cafe_id) VALUES ('t-load-1', 'T1', 'LOAD01')`;
    await sql`INSERT INTO categories (id, name, cafe_id) VALUES ('cat-1', 'Drinks', 'LOAD01')`;
    for (let i = 1; i <= 20; i++) {
        await sql`
            INSERT INTO menu_items (id, name, price, category_id, cafe_id, is_available)
            VALUES (${`item-${i}`}, ${`Menu Item ${i}`}, ${50 + i * 5}, 'cat-1', 'LOAD01', true)
        `;
    }

    const server = http.createServer(async (req, res) => {
        try {
            if (req.url === '/menu') {
                const rows = await sql`
                    SELECT id, name, price, is_available FROM menu_items
                    WHERE cafe_id = 'LOAD01' ORDER BY created_at ASC LIMIT 500
                `;
                res.writeHead(200, {
                    'content-type': 'application/json',
                    'cache-control': 'public, s-maxage=30, stale-while-revalidate=60',
                });
                res.end(JSON.stringify({ count: rows.length }));
                return;
            }
            if (req.url === '/table') {
                const [t, c] = await Promise.all([
                    sql`SELECT id, table_number FROM cafe_tables WHERE cafe_id = 'LOAD01' AND id = 't-load-1' LIMIT 1`,
                    sql`SELECT name, upi_id FROM cafes WHERE slug = 'LOAD01' LIMIT 1`,
                ]);
                res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
                res.end(JSON.stringify({ table: t[0], cafe: c[0] }));
                return;
            }
            if (req.url === '/sse-check') {
                const rows = await sql`
                    SELECT id, updated_at::text AS updated_at_raw
                    FROM orders
                    WHERE cafe_id = 'LOAD01'
                      AND updated_at >= NOW() - (5 * INTERVAL '1 second')
                    ORDER BY updated_at ASC, id ASC
                `;
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ changed: rows.length }));
                return;
            }
            if (req.url === '/order' && req.method === 'POST') {
                const id = `ord-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
                await sql`
                    INSERT INTO orders (id, cafe_id, table_id, table_number, items, total_amount, status, payment_method, payment_status)
                    VALUES (${id}, 'LOAD01', 't-load-1', 'T1', '[{"name":"Menu Item 1","quantity":1,"price":55}]'::jsonb, 55, 'pending', 'counter', 'pending')
                `;
                res.writeHead(201, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ id }));
                return;
            }
            res.writeHead(404);
            res.end();
        } catch (err) {
            res.writeHead(500);
            res.end(JSON.stringify({ error: err?.message || 'err' }));
        }
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    assertLocalLoadTestTarget(baseUrl);

    const tasks = [
        ...Array.from({ length: menuReads }, () => ({ type: 'menu', url: `${baseUrl}/menu`, method: 'GET' })),
        ...Array.from({ length: tableLookups }, () => ({ type: 'table', url: `${baseUrl}/table`, method: 'GET' })),
        ...Array.from({ length: sseChecks }, () => ({ type: 'sseCheck', url: `${baseUrl}/sse-check`, method: 'GET' })),
        ...Array.from({ length: orderWrites }, () => ({ type: 'orderWrite', url: `${baseUrl}/order`, method: 'POST' })),
    ];

    const latencies = { menu: [], table: [], sseCheck: [], orderWrite: [] };
    let errors = 0;
    let idx = 0;
    const startedAt = Date.now();

    async function worker() {
        while (true) {
            const current = idx++;
            if (current >= tasks.length) break;
            const job = tasks[current];
            const t0 = performance.now();
            try {
                const res = await fetch(job.url, { method: job.method });
                await res.arrayBuffer();
                if (!res.ok) errors += 1;
                latencies[job.type].push(performance.now() - t0);
            } catch {
                errors += 1;
            }
        }
    }

    try {
        await Promise.all(Array.from({ length: concurrency }, () => worker()));
    } finally {
        await new Promise((resolve) => server.close(resolve));
        await pg.close();
    }

    const elapsedSec = Math.max((Date.now() - startedAt) / 1000, 0.001);
    return {
        target: baseUrl,
        note: 'Measured locally on 127.0.0.1 in-process Node HTTP + PGlite (NOT production Neon/Vercel capacity).',
        totalRequests: tasks.length,
        concurrency,
        elapsedSec: Number(elapsedSec.toFixed(2)),
        throughputReqPerSec: Number((tasks.length / elapsedSec).toFixed(2)),
        errors,
        menuReads: summarizeLatencies(latencies.menu),
        tableLookups: summarizeLatencies(latencies.table),
        sseChecks: summarizeLatencies(latencies.sseCheck),
        orderWrites: summarizeLatencies(latencies.orderWrite),
    };
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
    runLocalSqlLoadBenchmark()
        .then((result) => console.log(JSON.stringify(result, null, 2)))
        .catch((err) => {
            console.error(err);
            process.exit(1);
        });
}
