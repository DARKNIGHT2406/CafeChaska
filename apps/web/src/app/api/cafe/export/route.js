import { NextResponse } from 'next/server';
import { getCafeBySlug } from '@/lib/cafeSettings';
import { ensureSchema, getSql, mapCategory, mapMenuItem, mapOrder, mapTable } from '@/lib/db';
import { PERMISSIONS } from '@/lib/permissions';
import { requireAuth } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function GET(request) {
    try {
        const auth = await requireAuth(request, { permission: PERMISSIONS.BILLING_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();
        const cafeSlug = auth.cafe.slug;
        const { searchParams } = new URL(request.url);
        const rawOrdersLimit = Number(searchParams.get('ordersLimit') || 2000);
        const ordersLimit = Number.isInteger(rawOrdersLimit) && rawOrdersLimit >= 1 ? Math.min(rawOrdersLimit, 2000) : 2000;
        const rawOrdersOffset = Number(searchParams.get('ordersOffset') || 0);
        const ordersOffset = Number.isInteger(rawOrdersOffset) && rawOrdersOffset >= 0 ? rawOrdersOffset : 0;

        const [cafe, categories, menuItems, tables, rawOrders] = await Promise.all([
            getCafeBySlug(cafeSlug),
            sql`SELECT * FROM categories WHERE cafe_id = ${cafeSlug} ORDER BY created_at ASC`,
            sql`SELECT * FROM menu_items WHERE cafe_id = ${cafeSlug} ORDER BY created_at ASC`,
            sql`SELECT * FROM cafe_tables WHERE cafe_id = ${cafeSlug} ORDER BY table_number ASC`,
            sql`
                SELECT *
                FROM orders
                WHERE cafe_id = ${cafeSlug}
                ORDER BY created_at DESC, id DESC
                LIMIT ${ordersLimit + 1} OFFSET ${ordersOffset}
            `,
        ]);

        const ordersTruncated = rawOrders.length > ordersLimit;
        const orders = ordersTruncated ? rawOrders.slice(0, ordersLimit) : rawOrders;
        const ordersNextOffset = ordersTruncated ? ordersOffset + ordersLimit : null;

        const payload = {
            exportedAt: new Date().toISOString(),
            cafe: cafe
                ? {
                    slug: cafe.slug,
                    name: cafe.name,
                    upiId: cafe.upiId,
                    gstEnabled: cafe.gstEnabled,
                    gstin: cafe.gstin,
                    gstRate: cafe.gstRate,
                }
                : null,
            categories: categories.map(mapCategory),
            menuItems: menuItems.map(mapMenuItem),
            tables: tables.map(mapTable),
            orders: orders.map(mapOrder),
            pagination: {
                orders: {
                    limit: ordersLimit,
                    offset: ordersOffset,
                    returned: orders.length,
                    hasMore: ordersTruncated,
                    truncated: ordersTruncated,
                    nextOffset: ordersNextOffset,
                },
            },
        };

        return new NextResponse(JSON.stringify(payload, null, 2), {
            status: 200,
            headers: {
                'Content-Type': 'application/json',
                'Content-Disposition': `attachment; filename="cafechaska-${cafeSlug}-export.json"`,
                'Cache-Control': 'private, no-store',
                'X-Orders-Truncated': ordersTruncated ? 'true' : 'false',
                'X-Orders-Limit': String(ordersLimit),
                'X-Orders-Offset': String(ordersOffset),
                'X-Orders-Returned': String(orders.length),
                ...(ordersNextOffset !== null ? { 'X-Orders-Next-Offset': String(ordersNextOffset) } : {}),
            },
        });
    } catch (err) {
        captureServerError({ err, route: '/api/cafe/export', message: 'Export cafe data error' });
        return NextResponse.json({ message: 'Failed to export cafe data' }, { status: 500 });
    }
}
