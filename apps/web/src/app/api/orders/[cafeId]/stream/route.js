import { ensureSchema, getSql, mapOrder } from '@/lib/db';
import { requireCafeAdmin } from '@/lib/serverAuth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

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
    const auth = await requireCafeAdmin(request, cafeId);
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
            let cursorId = parsedInitial?.id || '';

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

            send(`id: ${cursorTs}|${cursorId}\nevent: connected\ndata: ${JSON.stringify({ cafeId, cursor: `${cursorTs}|${cursorId}` })}\n\n`);

            const startedAt = Date.now();
            while (!closed && Date.now() - startedAt < 45000) {
                await new Promise((resolve) => setTimeout(resolve, 2000));
                if (closed) break;

                try {
                    const changed = await sql`
                        SELECT *,
                               updated_at::text AS updated_at_raw,
                               (EXTRACT(EPOCH FROM (updated_at - created_at)) * 1000) AS update_delta_ms
                        FROM orders
                        WHERE cafe_id = ${cafeId}
                          AND (updated_at, id) > (${cursorTs}::timestamptz, ${cursorId})
                        ORDER BY updated_at ASC, id ASC
                    `;
                    if (changed.length > 0) {
                        for (const row of changed) {
                            const order = mapOrder(row);
                            const deltaMs = Math.abs(Number(row.update_delta_ms) || 0);
                            const eventName = deltaMs < 1500 ? 'new-order' : 'order-updated';
                            const eventId = `${row.updated_at_raw}|${row.id}`;

                            send(`id: ${eventId}\nevent: ${eventName}\ndata: ${JSON.stringify(order)}\n\n`);

                            cursorTs = row.updated_at_raw;
                            cursorId = row.id;
                        }
                    } else {
                        send(': ping\n\n');
                    }
                } catch (err) {
                    console.error('SSE poll error:', err);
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
