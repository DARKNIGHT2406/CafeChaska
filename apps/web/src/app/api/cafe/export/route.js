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

        const [cafe, categories, menuItems, tables, orders] = await Promise.all([
            getCafeBySlug(cafeSlug),
            sql`SELECT * FROM categories WHERE cafe_id = ${cafeSlug} ORDER BY created_at ASC`,
            sql`SELECT * FROM menu_items WHERE cafe_id = ${cafeSlug} ORDER BY created_at ASC`,
            sql`SELECT * FROM cafe_tables WHERE cafe_id = ${cafeSlug} ORDER BY table_number ASC`,
            sql`SELECT * FROM orders WHERE cafe_id = ${cafeSlug} ORDER BY created_at DESC LIMIT 2000`,
        ]);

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
        };

        return new NextResponse(JSON.stringify(payload, null, 2), {
            status: 200,
            headers: {
                'Content-Type': 'application/json',
                'Content-Disposition': `attachment; filename="cafechaska-${cafeSlug}-export.json"`,
            },
        });
    } catch (err) {
        captureServerError({ err, route: '/api/cafe/export', message: 'Export cafe data error' });
        return NextResponse.json({ message: 'Failed to export cafe data' }, { status: 500 });
    }
}
