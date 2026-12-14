export const SSE_POLL_INTERVAL_MS = 4500;
export const SSE_OVERLAP_LOOKBACK_SECONDS = 5;
const MAX_TRACKED_VERSIONS = 500;

export interface SseOrderEvent<TOrder = unknown> {
    id: string;
    eventName: 'new-order' | 'order-updated';
    order: TOrder;
    version: string;
}

/**
 * Filters a lookback-window query result so concurrent same-timestamp updates and
 * late-committed rows are emitted exactly once without skipping or duplicating.
 */
export function selectUnemittedEvents<TRow extends Record<string, unknown>, TOrder>(
    rows: TRow[],
    emittedVersions: Map<string, string>,
    mapOrderFn: (row: TRow) => TOrder
): SseOrderEvent<TOrder>[] {
    const events: SseOrderEvent<TOrder>[] = [];
    for (const row of rows) {
        const rowId = typeof row.id === 'string' ? row.id : '';
        const version = String(row.updated_at_raw || row.updated_at || '');
        if (!rowId || !version) continue;
        if (emittedVersions.get(rowId) === version) {
            continue;
        }
        emittedVersions.delete(rowId);
        emittedVersions.set(rowId, version);
        if (emittedVersions.size > MAX_TRACKED_VERSIONS) {
            const oldestKey = emittedVersions.keys().next().value;
            if (oldestKey !== undefined) emittedVersions.delete(oldestKey);
        }

        const order = mapOrderFn(row);
        const deltaMs = Math.abs(Number(row.update_delta_ms) || 0);
        const eventName: 'new-order' | 'order-updated' = deltaMs < 1500 ? 'new-order' : 'order-updated';
        events.push({
            id: `${version}|${rowId}`,
            eventName,
            order,
            version,
        });
    }
    return events;
}
