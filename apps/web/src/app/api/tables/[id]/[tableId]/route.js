import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

// GET /api/tables/:cafeId/:tableId (Public for QR validation)
export async function GET(_request, context) {
    try {
        const { id: cafeId, tableId } = await context.params;
        await ensureSchema();
        const sql = getSql();

        const tableRows = await sql`
            SELECT id, table_number, cafe_id
            FROM cafe_tables
            WHERE cafe_id = ${cafeId} AND id = ${tableId}
            LIMIT 1
        `;

        let cafeRows;
        try {
            cafeRows = await sql`
                SELECT name, slug, COALESCE(address, '') AS address, logo_url, upi_id, upi_payee_name, COALESCE(order_code_enabled, false) AS order_code_enabled
                FROM cafes
                WHERE slug = ${cafeId}
                LIMIT 1
            `;
        } catch (err) {
            if (err?.code !== '42703') throw err;
            cafeRows = await sql`
                SELECT name, slug, logo_url, upi_id, upi_payee_name, COALESCE(order_code_enabled, false) AS order_code_enabled
                FROM cafes
                WHERE slug = ${cafeId}
                LIMIT 1
            `;
        }

        if (tableRows.length === 0) {
            return NextResponse.json(
                { message: 'Invalid table for this cafe' },
                { status: 404, headers: { 'Cache-Control': 'no-store' } }
            );
        }

        const cafeLogoUrl = cafeRows[0]?.logo_url || null;
        const cafeAddress = String(cafeRows[0]?.address || '').trim();
        const upiId = String(cafeRows[0]?.upi_id || '').trim();
        const upiPayeeName = upiId ? (String(cafeRows[0]?.upi_payee_name || '').trim() || cafeRows[0]?.name || cafeId) : '';
        return NextResponse.json(
            {
                id: tableRows[0].id,
                tableNumber: tableRows[0].table_number,
                cafeId: tableRows[0].cafe_id,
                cafeName: cafeRows[0]?.name || cafeId,
                cafeAddress,
                cafeLogoUrl,
                logo_url: cafeLogoUrl,
                upiEnabled: Boolean(upiId),
                upiId,
                upiPayeeName,
                orderCodeRequired: Boolean(cafeRows[0]?.order_code_enabled),
            },
            { headers: { 'Cache-Control': 'no-store' } }
        );
    } catch (err) {
        captureServerError({ err, route: '/api/tables/[id]/[tableId]', message: 'Public table lookup error' });
        return NextResponse.json(
            { message: 'Failed to verify table' },
            { status: 500, headers: { 'Cache-Control': 'no-store' } }
        );
    }
}
