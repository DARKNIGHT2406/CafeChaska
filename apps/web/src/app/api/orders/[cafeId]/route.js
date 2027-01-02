import { NextResponse } from 'next/server';
import { ensureSchema, expireStaleUpiOrders, getSql, mapOrder } from '@/lib/db';
import { PERMISSIONS } from '@/lib/permissions';
import { requireAuth } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function GET(request, context) {
    try {
        const { cafeId } = await context.params;
        const auth = await requireAuth(request, { cafeId, permission: PERMISSIONS.ORDERS_VIEW });
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();
        await expireStaleUpiOrders(sql, cafeId);
        const { searchParams } = new URL(request.url);

        if (searchParams.get('summary') === 'pendingCount') {
            const countRows = await sql`
                SELECT COUNT(*)::int AS count
                FROM orders
                WHERE cafe_id = ${cafeId}
                  AND (
                      status = 'confirmed'
                      OR (status = 'pending' AND (payment_method <> 'upi' OR payment_status IN ('paid', 'claimed')))
                  )
            `;
            return NextResponse.json(
                { pendingCount: countRows[0]?.count || 0 },
                { headers: { 'Cache-Control': 'private, no-store' } }
            );
        }

        const rawLimit = Number(searchParams.get('limit') || 200);
        const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 500) : 200;

        const [orderRows, tableRows] = await Promise.all([
            sql`SELECT * FROM orders WHERE cafe_id = ${cafeId} ORDER BY created_at DESC LIMIT ${limit}`,
            sql`SELECT id, table_number FROM cafe_tables WHERE cafe_id = ${cafeId}`,
        ]);

        const tableMap = new Map(tableRows.map((t) => [t.id, t.table_number]));
        const result = orderRows.map((row) => {
            const mapped = mapOrder(row);
            if (!mapped.tableNumber) {
                mapped.tableNumber = tableMap.get(mapped.tableId) || mapped.tableId?.slice(0, 4) || 'Unknown';
            }
            return mapped;
        });

        return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (err) {
        captureServerError({ err, route: '/api/orders/[cafeId]', message: 'List orders error' });
        return NextResponse.json({ message: 'Failed to load orders' }, { status: 500 });
    }
}
