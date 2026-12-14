export const SSE_POLL_INTERVAL_MS = 4500;
export const SSE_OVERLAP_LOOKBACK_SECONDS = 5;
const MAX_TRACKED_VERSIONS = 500;

/**
 * Filters a lookback-window query result so concurrent same-timestamp updates and
 * late-committed rows are emitted exactly once without skipping or duplicating.
 */
export function selectUnemittedEvents(rows, emittedVersions, mapOrderFn) {
    const events = [];
    for (const row of rows) {
        const version = String(row.updated_at_raw || row.updated_at || '');
        if (!row.id || !version) continue;
        if (emittedVersions.get(row.id) === version) {
            continue;
        }
        emittedVersions.delete(row.id);
        emittedVersions.set(row.id, version);
        if (emittedVersions.size > MAX_TRACKED_VERSIONS) {
            const oldestKey = emittedVersions.keys().next().value;
            if (oldestKey !== undefined) emittedVersions.delete(oldestKey);
        }

        const order = mapOrderFn(row);
        const deltaMs = Math.abs(Number(row.update_delta_ms) || 0);
        const eventName = deltaMs < 1500 ? 'new-order' : 'order-updated';
        events.push({
            id: `${version}|${row.id}`,
            eventName,
            order,
            version,
        });
    }
    return events;
}
