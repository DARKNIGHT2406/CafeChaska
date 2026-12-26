import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import {
    buildInventoryCsv,
    formatIsoDateOnly,
    normalizeInventoryDate,
    roundStock,
} from '@/lib/inventory';
import { PERMISSIONS } from '@/lib/permissions';
import { requireAuth } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function GET(request, context) {
    try {
        const { cafeId } = await context.params;
        const auth = await requireAuth(request, { cafeId, permission: PERMISSIONS.INVENTORY_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        const { searchParams } = new URL(request.url);
        const rawFrom = searchParams.get('from');
        const rawTo = searchParams.get('to');

        let fromDate = null;
        let toDate = null;
        if (rawFrom) {
            fromDate = normalizeInventoryDate(rawFrom);
            if (!fromDate) {
                return NextResponse.json({ message: 'Invalid from date (YYYY-MM-DD)' }, { status: 400 });
            }
        }
        if (rawTo) {
            toDate = normalizeInventoryDate(rawTo);
            if (!toDate) {
                return NextResponse.json({ message: 'Invalid to date (YYYY-MM-DD)' }, { status: 400 });
            }
        }

        await ensureSchema();
        const sql = getSql();

        const rows = await sql`
            SELECT entry_date::text AS entry_date, item_name, unit,
                   opening_stock, purchased_stock, closing_stock, used_stock,
                   closing_over_available, updated_by
            FROM daily_inventory
            WHERE cafe_id = ${cafeId}
              AND (${fromDate}::date IS NULL OR entry_date >= ${fromDate}::date)
              AND (${toDate}::date IS NULL OR entry_date <= ${toDate}::date)
            ORDER BY entry_date DESC, item_name ASC
            LIMIT 5000
        `;

        const csv = buildInventoryCsv(
            rows.map((r) => ({
                entryDate: formatIsoDateOnly(r.entry_date),
                itemName: String(r.item_name),
                unit: String(r.unit),
                openingStock: roundStock(r.opening_stock),
                purchasedStock: roundStock(r.purchased_stock),
                closingStock: roundStock(r.closing_stock),
                usedStock: roundStock(r.used_stock),
                closingOverAvailable: Boolean(r.closing_over_available),
                updatedBy: String(r.updated_by || ''),
            }))
        );

        const safeSlug = String(cafeId).replace(/[^a-zA-Z0-9_-]/g, '');
        return new NextResponse(csv, {
            status: 200,
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': `attachment; filename="inventory-${safeSlug}.csv"`,
                'Cache-Control': 'no-store',
            },
        });
    } catch (err) {
        if (err?.code === '42P01') {
            return NextResponse.json(
                { message: 'Daily inventory requires database migration 011. Run npm run migrate first.' },
                { status: 503 }
            );
        }
        captureServerError({ err, route: '/api/inventory/[cafeId]/export', message: 'Inventory export error' });
        return NextResponse.json({ message: 'Failed to export inventory CSV' }, { status: 500 });
    }
}
