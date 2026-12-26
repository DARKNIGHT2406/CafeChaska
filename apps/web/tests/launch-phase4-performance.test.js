import { describe, it, expect } from 'vitest';
import { runLocalSqlLoadBenchmark } from '../scripts/load-test-local.mjs';

describe('Launch Fixes Phase 4: Local PGlite HTTP load benchmark & guard', () => {
    it('completes concurrent menu, table QR, two-phase SSE check, and order insert requests locally with 0 errors', async () => {
        const summary = await runLocalSqlLoadBenchmark({
            menuReads: 40,
            tableLookups: 30,
            sseChecks: 20,
            orderWrites: 15,
            concurrency: 10,
        });

        expect(summary.errors).toBe(0);
        expect(summary.totalRequests).toBe(105);
        expect(summary.menuReads.count).toBe(40);
        expect(summary.tableLookups.count).toBe(30);
        expect(summary.sseChecks.count).toBe(20);
        expect(summary.orderWrites.count).toBe(15);
    }, 25000);
});
