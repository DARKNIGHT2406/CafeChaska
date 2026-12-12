import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';

export const runtime = 'nodejs';

// GET /api/tables/:cafeId/:tableId
export async function GET(_request, context) {
    try {
        const { id: cafeId, tableId } = await context.params;
        await ensureSchema();
        const sql = getSql();
        const rows = await sql`
            SELECT id, table_number, cafe_id
            FROM cafe_tables
            WHERE cafe_id = ${cafeId} AND id = ${tableId}
            LIMIT 1
        `;

        if (rows.length === 0) {
            return NextResponse.json({ message: 'Invalid table for this cafe' }, { status: 404 });
        }

        return NextResponse.json({
            id: rows[0].id,
            tableNumber: rows[0].table_number,
            cafeId: rows[0].cafe_id,
        });
    } catch (err) {
        return NextResponse.json({ error: err.message }, { status: 500 });
    }
}
