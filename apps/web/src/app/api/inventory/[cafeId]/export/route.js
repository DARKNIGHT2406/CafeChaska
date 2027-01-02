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

        const rawLimit = Number(searchParams.get('limit') || 5000);
        const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 5000) : 5000;
        const rawOffset = Number(searchParams.get('offset') || 0);
        const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;

        await ensureSchema();
        const sql = getSql();

        const rawRows = await sql`
            SELECT entry_date::text AS entry_date, item_name, unit,
                   opening_stock, purchased_stock, closing_stock, used_stock,
                   closing_over_available, updated_by
            FROM daily_inventory
            WHERE cafe_id = ${cafeId}
              AND (${fromDate}::date IS NULL OR entry_date >= ${fromDate}::date)
              AND (${toDate}::date IS NULL OR entry_date <= ${toDate}::date)
            ORDER BY entry_date DESC, item_name ASC
            LIMIT ${limit + 1} OFFSET ${offset}
        `;

        const truncated = rawRows.length > limit;
        const rows = truncated ? rawRows.slice(0, limit) : rawRows;
        const nextOffset = truncated ? offset + limit : null;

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
                'Cache-Control': 'private, no-store',
                'X-Export-Truncated': truncated ? 'true' : 'false',
                'X-Export-Limit': String(limit),
                'X-Export-Offset': String(offset),
                'X-Export-Returned': String(rows.length),
                ...(nextOffset !== null ? { 'X-Export-Next-Offset': String(nextOffset) } : {}),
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
