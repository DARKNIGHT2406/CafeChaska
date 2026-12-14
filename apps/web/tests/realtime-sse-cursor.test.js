import { describe, it, expect } from 'vitest';
import { selectUnemittedEvents, SSE_POLL_INTERVAL_MS } from '@/lib/sseCursor.js';

describe('3.3 SSE overlap cursor & realtime efficiency', () => {
    it('uses ~4.5s server DB poll interval', () => {
        expect(SSE_POLL_INTERVAL_MS).toBeGreaterThanOrEqual(4000);
        expect(SSE_POLL_INTERVAL_MS).toBeLessThanOrEqual(5000);
    });

    it('emits same-timestamp ties and late-committed transactions without skipping or duplicating', () => {
        const emitted = new Map();
        const identity = (r) => ({ id: r.id, status: r.status });

        // Poll 1: Transaction B (ts = 10:00:02.000) and Transaction C (ts = 10:00:02.000, exact same timestamp!) commit
        const poll1Rows = [
            { id: 'ord-B', updated_at_raw: '2026-06-15 10:00:02.000+00', update_delta_ms: 0, status: 'pending' },
            { id: 'ord-C', updated_at_raw: '2026-06-15 10:00:02.000+00', update_delta_ms: 0, status: 'pending' },
        ];
        const events1 = selectUnemittedEvents(poll1Rows, emitted, identity);
        expect(events1.map((e) => e.order.id)).toEqual(['ord-B', 'ord-C']);

        // Poll 2 (overlap lookback returns B, C, PLUS late-committed Transaction A at ts = 10:00:01.500 and an update to B!)
        const poll2Rows = [
            { id: 'ord-A', updated_at_raw: '2026-06-15 10:00:01.500+00', update_delta_ms: 0, status: 'pending' },
            { id: 'ord-B', updated_at_raw: '2026-06-15 10:00:02.000+00', update_delta_ms: 0, status: 'pending' },
            { id: 'ord-C', updated_at_raw: '2026-06-15 10:00:02.000+00', update_delta_ms: 0, status: 'pending' },
            { id: 'ord-B', updated_at_raw: '2026-06-15 10:00:05.000+00', update_delta_ms: 3000, status: 'preparing' },
        ];
        // Note: if query only includes latest row per order id, late A + updated B are emitted while C is deduped
        const events2 = selectUnemittedEvents(
            poll2Rows.filter((r, idx, arr) => idx === arr.findLastIndex((x) => x.id === r.id)),
            emitted,
            identity
        );
        expect(events2).toHaveLength(2);
        expect(events2[0].order.id).toBe('ord-A');
        expect(events2[0].eventName).toBe('new-order');
        expect(events2[1].order.id).toBe('ord-B');
        expect(events2[1].eventName).toBe('order-updated');
    });
});
