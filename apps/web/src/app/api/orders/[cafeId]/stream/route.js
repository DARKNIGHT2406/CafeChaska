import { ensureSchema, getSql, mapOrder } from '@/lib/db';
import { PERMISSIONS } from '@/lib/permissions';
import { requireAuth } from '@/lib/serverAuth';
import {
    selectUnemittedEvents,
    SSE_OVERLAP_LOOKBACK_SECONDS,
    SSE_POLL_INTERVAL_MS,
} from '@/lib/sseCursor';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function parseCursor(rawCursor) {
    if (!rawCursor || typeof rawCursor !== 'string') return null;
    const sep = rawCursor.lastIndexOf('|');
    if (sep === -1) {
        return { ts: rawCursor, id: '' };
    }
    return {
        ts: rawCursor.slice(0, sep),
        id: rawCursor.slice(sep + 1),
    };
}

export async function GET(request, context) {
    const { cafeId } = await context.params;
    const auth = await requireAuth(request, { cafeId, permission: PERMISSIONS.ORDERS_VIEW });
    if (auth.errorResponse) return auth.errorResponse;

    await ensureSchema();
    const sql = getSql();
    const encoder = new TextEncoder();

    const { searchParams } = new URL(request.url);
    const lastEventId = request.headers.get('last-event-id') || searchParams.get('since');
    const parsedInitial = parseCursor(lastEventId);

    const stream = new ReadableStream({
        async start(controller) {
            let closed = false;
            let cursorTs = parsedInitial?.ts || null;
            const emittedVersions = new Map();
            if (parsedInitial?.id && parsedInitial?.ts) {
                emittedVersions.set(parsedInitial.id, parsedInitial.ts);
            }

            const send = (chunk) => {
                if (closed) return;
                try {
                    controller.enqueue(encoder.encode(chunk));
                } catch {
                    closed = true;
                }
            };

            const onAbort = () => {
                closed = true;
                try {
                    controller.close();
                } catch {
                    // ignore
                }
            };

            request.signal?.addEventListener('abort', onAbort);

            if (!cursorTs) {
                try {
                    const nowRows = await sql`SELECT NOW()::text AS cursor_ts`;
                    cursorTs = nowRows[0]?.cursor_ts || new Date().toISOString();
                } catch {
                    cursorTs = new Date().toISOString();
                }
            }

            send(`id: ${cursorTs}|${parsedInitial?.id || ''}\nevent: connected\ndata: ${JSON.stringify({ cafeId, cursor: `${cursorTs}|${parsedInitial?.id || ''}` })}\n\n`);

            const startedAt = Date.now();
            while (!closed && Date.now() - startedAt < 45000) {
                await new Promise((resolve) => setTimeout(resolve, SSE_POLL_INTERVAL_MS));
                if (closed) break;

                try {
                    // 5-second lookback ensures same-timestamp ties & late-committed transactions are never skipped
                    const changed = await sql`
                        SELECT *,
                               updated_at::text AS updated_at_raw,
                               (EXTRACT(EPOCH FROM (updated_at - created_at)) * 1000) AS update_delta_ms
                        FROM orders
                        WHERE cafe_id = ${cafeId}
                          AND updated_at >= (${cursorTs}::timestamptz - (${SSE_OVERLAP_LOOKBACK_SECONDS} * INTERVAL '1 second'))
                        ORDER BY updated_at ASC, id ASC
                    `;
                    const events = selectUnemittedEvents(changed, emittedVersions, mapOrder);
                    if (events.length > 0) {
                        for (const evt of events) {
                            send(`id: ${evt.id}\nevent: ${evt.eventName}\ndata: ${JSON.stringify(evt.order)}\n\n`);
                            cursorTs = evt.version;
                        }
                    } else {
                        send(': ping\n\n');
                    }
                } catch (err) {
                    captureServerError({ err, route: '/api/orders/[cafeId]/stream', message: 'SSE poll error' });
                    send(': ping\n\n');
                }
            }

            if (!closed) {
                closed = true;
                try {
                    controller.close();
                } catch {
                    // ignore
                }
            }
        },
    });

    return new Response(stream, {
        headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
        },
    });
}
