import { ensureSchema, getSql, mapOrder } from '@/lib/db';
import { requireCafeAdmin } from '@/lib/serverAuth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request, context) {
    const { cafeId } = await context.params;
    const auth = requireCafeAdmin(request, cafeId);
    if (auth.errorResponse) return auth.errorResponse;

    await ensureSchema();
    const sql = getSql();
    const encoder = new TextEncoder();

    const stream = new ReadableStream({
        async start(controller) {
            let closed = false;
            let lastSeen = new Date();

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
            send(`event: connected\ndata: ${JSON.stringify({ cafeId })}\n\n`);

            const startedAt = Date.now();
            while (!closed && Date.now() - startedAt < 45000) {
                await new Promise((resolve) => setTimeout(resolve, 2000));
                if (closed) break;

                try {
                    const changed = await sql`
                        SELECT * FROM orders
                        WHERE cafe_id = ${cafeId} AND updated_at > ${lastSeen.toISOString()}
                        ORDER BY updated_at ASC
                    `;
                    if (changed.length > 0) {
                        for (const row of changed) {
                            const order = mapOrder(row);
                            const createdMs = new Date(order.createdAt).getTime();
                            const updatedMs = new Date(order.updatedAt).getTime();
                            const eventName = Math.abs(updatedMs - createdMs) < 1500 ? 'new-order' : 'order-updated';
                            send(`event: ${eventName}\ndata: ${JSON.stringify(order)}\n\n`);
                            if (updatedMs > lastSeen.getTime()) {
                                lastSeen = new Date(updatedMs);
                            }
                        }
                    } else {
                        send(': ping\n\n');
                    }
                } catch {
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
