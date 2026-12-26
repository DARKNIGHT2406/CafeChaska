import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { mapOrder } from '@/lib/db';
import {
    pollSseOrderEvents,
    selectUnemittedEvents,
    SSE_OVERLAP_LOOKBACK_SECONDS,
} from '@/lib/sseCursor';
import { splitSqlStatements } from '../scripts/migrate.mjs';
import { assertLocalLoadTestTarget } from '../scripts/load-test-sse.mjs';

function buildTaggedSql(pg, spyLog = null) {
    async function sql(strings, ...values) {
        let text = '';
        const params = [];
        for (let i = 0; i < strings.length; i++) {
            text += strings[i];
            if (i < values.length) {
                const v = values[i];
                params.push(v === undefined ? null : v instanceof Date ? v.toISOString() : v);
                text += `$${params.length}`;
            }
        }
        if (spyLog) spyLog.push(text.trim());
        const res = await pg.query(text, params);
        return res.rows;
    }
    return sql;
}

describe('Week 4 Phase 2: SSE two-phase query optimization, migration 008 & load-test guard (PGlite)', () => {
    const migrationsDir = path.join(process.cwd(), 'migrations');

    it('008_orders_stream_index.sql applies idempotently without CONCURRENTLY or destructive DDL', async () => {
        const sql008 = fs.readFileSync(path.join(migrationsDir, '008_orders_stream_index.sql'), 'utf8');
        expect(sql008).not.toMatch(/\bCONCURRENTLY\b/i);
        expect(sql008).not.toMatch(/\b(DROP|TRUNCATE|DELETE)\b/i);
        expect(sql008).toMatch(/CREATE INDEX IF NOT EXISTS/i);

        const pg = new PGlite();
        const files = fs
            .readdirSync(migrationsDir)
            .filter((f) => f.endsWith('.sql') && !f.includes('foreign_keys'))
            .sort();

        for (const file of files) {
            const content = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
            for (const stmt of splitSqlStatements(content)) {
                await pg.exec(stmt);
            }
        }
        // Run 008 twice to confirm idempotency
        for (const stmt of splitSqlStatements(sql008)) {
            await pg.exec(stmt);
        }

        const idxRes = await pg.query(
            `SELECT indexname FROM pg_indexes WHERE tablename = 'orders' AND indexname = 'idx_orders_cafe_updated_id_asc'`
        );
        expect(idxRes.rows).toHaveLength(1);
    }, 20000);

    it('produces identical SSE events as legacy SELECT * across scripted order changes while skipping full fetch on idle ticks', async () => {
        const pg = new PGlite();
        const files = fs
            .readdirSync(migrationsDir)
            .filter((f) => f.endsWith('.sql') && !f.includes('foreign_keys'))
            .sort();
        for (const file of files) {
            const content = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
            for (const stmt of splitSqlStatements(content)) await pg.exec(stmt);
        }

        const queryLog = [];
        const sql = buildTaggedSql(pg, queryLog);

        const legacyEmitted = new Map();
        const optEmitted = new Map();
        let legacyCursor = '2026-12-20T10:00:00.000Z';
        let optCursor = '2026-12-20T10:00:00.000Z';

        async function runLegacyTick() {
            const changed = await sql`
                SELECT *,
                       updated_at::text AS updated_at_raw,
                       (EXTRACT(EPOCH FROM (updated_at - created_at)) * 1000) AS update_delta_ms
                FROM orders
                WHERE cafe_id = 'CAFE_SSE'
                  AND updated_at >= (${legacyCursor}::timestamptz - (${SSE_OVERLAP_LOOKBACK_SECONDS} * INTERVAL '1 second'))
                ORDER BY updated_at ASC, id ASC
            `;
            const events = selectUnemittedEvents(changed, legacyEmitted, mapOrder);
            if (events.length > 0) legacyCursor = events[events.length - 1].version;
            return events;
        }

        async function runOptimizedTick() {
            const res = await pollSseOrderEvents({
                sql,
                cafeId: 'CAFE_SSE',
                cursorTs: optCursor,
                emittedVersions: optEmitted,
                mapOrderFn: mapOrder,
            });
            if (res.events.length > 0) optCursor = res.events[res.events.length - 1].version;
            return res;
        }

        // Step 1: Two concurrent same-timestamp orders inserted
        await pg.query(
            `INSERT INTO orders (id, cafe_id, table_id, table_number, items, total_amount, status, payment_token_hash, created_at, updated_at) VALUES
             ('ord-1', 'CAFE_SSE', 't1', 'Table 1', '[{"name":"Chai","quantity":2,"price":30}]'::jsonb, 60, 'pending', 'secret-hash-1', '2026-12-20T10:00:02.000Z', '2026-12-20T10:00:02.000Z'),
             ('ord-2', 'CAFE_SSE', 't2', 'Table 2', '[{"name":"Bun","quantity":1,"price":40}]'::jsonb, 40, 'pending', 'secret-hash-2', '2026-12-20T10:00:02.000Z', '2026-12-20T10:00:02.000Z')`
        );

        const leg1 = await runLegacyTick();
        const opt1 = await runOptimizedTick();
        expect(opt1.fullFetchExecuted).toBe(true);
        expect(opt1.events).toEqual(leg1);

        // Step 2: Idle poll -> lightweight query ONLY, zero full-row fetch
        queryLog.length = 0;
        const optIdle = await runOptimizedTick();
        expect(optIdle.fullFetchExecuted).toBe(false);
        expect(optIdle.events).toEqual([]);
        expect(queryLog).toHaveLength(1);
        expect(queryLog[0]).toContain('SELECT id, updated_at::text AS updated_at_raw');

        // Step 3: Order 1 updates + Order 3 late-commits within 5s lookback window
        await pg.query(
            `UPDATE orders SET status = 'preparing', updated_at = '2026-12-20T10:00:06.000Z' WHERE id = 'ord-1'`
        );
        await pg.query(
            `INSERT INTO orders (id, cafe_id, table_id, table_number, items, total_amount, status, created_at, updated_at) VALUES
             ('ord-3', 'CAFE_SSE', 't3', 'Table 3', '[{"name":"Coffee","quantity":1,"price":90}]'::jsonb, 90, 'pending', '2026-12-20T10:00:01.500Z', '2026-12-20T10:00:01.500Z')`
        );

        const leg2 = await runLegacyTick();
        const opt2 = await runOptimizedTick();
        expect(opt2.fullFetchExecuted).toBe(true);
        expect(opt2.events).toEqual(leg2);
        expect(opt2.events.map((e) => [e.eventName, e.order.id, e.order.status])).toEqual([
            ['new-order', 'ord-3', 'pending'],
            ['order-updated', 'ord-1', 'preparing'],
        ]);
        expect(optCursor).toBe(legacyCursor);
    }, 20000);

    it('load-test-sse refuses non-localhost URLs and accepts localhost / 127.0.0.1', () => {
        expect(() => assertLocalLoadTestTarget('https://cafe-chaska-nine.vercel.app')).toThrow(/Only localhost or 127\.0\.0\.1/);
        expect(() => assertLocalLoadTestTarget('http://10.0.0.5:3000')).toThrow(/Only localhost or 127\.0\.0\.1/);
        expect(() => assertLocalLoadTestTarget('not-a-url')).toThrow(/Invalid target URL/);
        expect(assertLocalLoadTestTarget('http://localhost:3000').hostname).toBe('localhost');
        expect(assertLocalLoadTestTarget('http://127.0.0.1:3000').hostname).toBe('127.0.0.1');
    });
});
