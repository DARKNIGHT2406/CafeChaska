export const SSE_POLL_INTERVAL_MS = 4500;
export const SSE_OVERLAP_LOOKBACK_SECONDS = 5;
const MAX_TRACKED_VERSIONS = 500;

export interface SseOrderEvent<TOrder = unknown> {
    id: string;
    eventName: 'new-order' | 'order-updated';
    order: TOrder;
    version: string;
}

export type SseSqlRunner = (
    strings: TemplateStringsArray,
    ...values: unknown[]
) => Promise<Record<string, unknown>[]>;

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
        const alreadySeenOrder = emittedVersions.has(rowId);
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
        const eventName: 'new-order' | 'order-updated' = !alreadySeenOrder && deltaMs < 1500 ? 'new-order' : 'order-updated';
        events.push({
            id: `${version}|${rowId}`,
            eventName,
            order,
            version,
        });
    }
    return events;
}

/**
 * Upserts an incoming SSE order payload so rapid updates (< 1500ms after creation)
 * arriving as either 'new-order' or 'order-updated' never get dropped when the order ID
 * is already in dashboard state.
 */
export function upsertOrderFromStream<T extends { id: string }>(
    prevOrders: T[],
    incomingOrder: T
): { orders: T[]; inserted: boolean } {
    const exists = prevOrders.some((o) => o.id === incomingOrder.id);
    if (exists) {
        return {
            orders: prevOrders.map((o) => (o.id === incomingOrder.id ? incomingOrder : o)),
            inserted: false,
        };
    }
    return {
        orders: [incomingOrder, ...prevOrders],
        inserted: true,
    };
}

/**
 * Two-phase SSE poll:
 * 1) Lightweight index-friendly check reads only (id, updated_at_raw) for the lookback window.
 * 2) Only if any row is absent/newer vs emittedVersions does it fetch explicit mapOrder columns
 *    for those unemitted IDs (skipping heavy JSONB reads and private token_hash/idempotency columns).
 */
export async function pollSseOrderEvents<TOrder>({
    sql,
    cafeId,
    cursorTs,
    emittedVersions,
    mapOrderFn,
}: {
    sql: SseSqlRunner;
    cafeId: string;
    cursorTs: string;
    emittedVersions: Map<string, string>;
    mapOrderFn: (row: Record<string, unknown>) => TOrder;
}): Promise<{ events: SseOrderEvent<TOrder>[]; fullFetchExecuted: boolean }> {
    const changedKeys = await sql`
        SELECT id, updated_at::text AS updated_at_raw
        FROM orders
        WHERE cafe_id = ${cafeId}
          AND updated_at >= (${cursorTs}::timestamptz - (${SSE_OVERLAP_LOOKBACK_SECONDS} * INTERVAL '1 second'))
        ORDER BY updated_at ASC, id ASC
    `;

    const unemittedIds: string[] = [];
    for (const row of changedKeys) {
        const rowId = typeof row.id === 'string' ? row.id : '';
        const version = String(row.updated_at_raw || '');
        if (!rowId || !version) continue;
        if (emittedVersions.get(rowId) !== version) {
            unemittedIds.push(rowId);
        }
    }

    if (unemittedIds.length === 0) {
        return { events: [], fullFetchExecuted: false };
    }

    let changedRows: Record<string, unknown>[];
    try {
        changedRows = await sql`
            SELECT id,
                   cafe_id,
                   table_id,
                   table_number,
                   items,
                   total_amount,
                   gst_breakdown,
                   gst_invoice_number,
                   gst_invoice_issued_at,
                   payment_status,
                   payment_method,
                   payment_utr,
                   payment_reference,
                   payment_claimed_at,
                   payment_verified_at,
                   payment_verified_by,
                   expires_at,
                   status,
                   notes,
                   customer_name,
                   created_at,
                   updated_at,
                   updated_at::text AS updated_at_raw,
                   (EXTRACT(EPOCH FROM (updated_at - created_at)) * 1000) AS update_delta_ms
            FROM orders
            WHERE cafe_id = ${cafeId}
              AND id = ANY(${unemittedIds}::text[])
            ORDER BY updated_at ASC, id ASC
        `;
    } catch (err) {
        const pgCode = err && typeof err === 'object' ? (err as { code?: string }).code : undefined;
        if (pgCode !== '42703') throw err;
        // Backward compatibility if migration 006 (gst_invoice_*) is not yet applied
        changedRows = await sql`
            SELECT id,
                   cafe_id,
                   table_id,
                   table_number,
                   items,
                   total_amount,
                   gst_breakdown,
                   payment_status,
                   payment_method,
                   payment_utr,
                   payment_reference,
                   payment_claimed_at,
                   payment_verified_at,
                   payment_verified_by,
                   expires_at,
                   status,
                   notes,
                   customer_name,
                   created_at,
                   updated_at,
                   updated_at::text AS updated_at_raw,
                   (EXTRACT(EPOCH FROM (updated_at - created_at)) * 1000) AS update_delta_ms
            FROM orders
            WHERE cafe_id = ${cafeId}
              AND id = ANY(${unemittedIds}::text[])
            ORDER BY updated_at ASC, id ASC
        `;
    }

    return {
        events: selectUnemittedEvents(changedRows, emittedVersions, mapOrderFn),
        fullFetchExecuted: true,
    };
}
