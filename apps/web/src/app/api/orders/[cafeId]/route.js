import { NextResponse } from 'next/server';
import { ensureSchema, getSql, mapOrder } from '@/lib/db';
import { requireCafeAdmin } from '@/lib/serverAuth';

export const runtime = 'nodejs';

export async function GET(request, context) {
    try {
        const { cafeId } = await context.params;
        const auth = requireCafeAdmin(request, cafeId);
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();
        const [orderRows, tableRows] = await Promise.all([
            sql`SELECT * FROM orders WHERE cafe_id = ${cafeId} ORDER BY created_at DESC`,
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

        return NextResponse.json(result);
    } catch (err) {
        console.error('List orders error:', err);
        return NextResponse.json({ message: 'Failed to load orders' }, { status: 500 });
    }
}
