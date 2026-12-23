import { NextResponse } from 'next/server';
import { ensureSchema, getSql, mapCategory } from '@/lib/db';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import {
    buildMenuCacheHeaders,
    canCachePublicCafeMenu,
    getMenuCacheSeconds,
    isFreshOrAuthenticatedMenuRequest,
} from '@/lib/menuCache';
import { PERMISSIONS } from '@/lib/permissions';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

// GET /api/categories/:cafeId (Public for QR menu; admin fetches pass ?fresh=1 / auth)
export async function GET(request, context) {
    try {
        const { id: cafeId } = await context.params;
        await ensureSchema();
        const sql = getSql();
        const rows = await sql`
            SELECT * FROM categories
            WHERE cafe_id = ${cafeId}
            ORDER BY created_at ASC
        `;
        const isFreshOrAuth = isFreshOrAuthenticatedMenuRequest(request);
        const cacheSeconds = getMenuCacheSeconds();
        const canCache =
            !isFreshOrAuth &&
            cacheSeconds > 0 &&
            rows.length > 0 &&
            (await canCachePublicCafeMenu(sql, cafeId));

        return NextResponse.json(rows.map(mapCategory), {
            headers: buildMenuCacheHeaders({ isFreshOrAuth, canCache, cacheSeconds }),
        });
    } catch (err) {
        captureServerError({ err, route: '/api/categories/[id]', message: 'List categories error' });
        return NextResponse.json(
            { message: 'Failed to load categories' },
            { status: 500, headers: { 'Cache-Control': 'no-store' } }
        );
    }
}

// PUT /api/categories/:id (Protected)
export async function PUT(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireAuth(request, { permission: PERMISSIONS.CATEGORIES_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        const { id } = await context.params;
        const body = await request.json().catch(() => ({}));
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name || name.length > 60) {
            return NextResponse.json({ message: 'Valid category name (1-60 chars) is required' }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, auth.cafe.slug);
        if (billingErr) return billingErr;
        const rows = await sql`
            UPDATE categories
            SET name = ${name}
            WHERE id = ${id} AND cafe_id = ${auth.cafe.slug}
            RETURNING *
        `;
        if (rows.length === 0) {
            return NextResponse.json({ message: 'Category not found' }, { status: 404 });
        }
        return NextResponse.json(mapCategory(rows[0]));
    } catch (err) {
        captureServerError({ err, route: '/api/categories/[id]', message: 'Update category error' });
        return NextResponse.json({ message: 'Failed to update category' }, { status: 500 });
    }
}

// DELETE /api/categories/:id (Protected; blocks if category still has menu items)
export async function DELETE(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireAuth(request, { permission: PERMISSIONS.CATEGORIES_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        const { id } = await context.params;
        const cafeId = auth.cafe.slug;

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, cafeId);
        if (billingErr) return billingErr;

        const catRows = await sql`
            SELECT id FROM categories
            WHERE id = ${id} AND cafe_id = ${cafeId}
            LIMIT 1
        `;
        if (catRows.length === 0) {
            return NextResponse.json({ message: 'Category not found' }, { status: 404 });
        }

        const countRows = await sql`
            SELECT COUNT(*)::int AS count FROM menu_items
            WHERE category_id = ${id} AND cafe_id = ${cafeId}
        `;
        if ((countRows[0]?.count || 0) > 0) {
            return NextResponse.json(
                { message: 'Cannot delete a category that has menu items. Delete or move its items first.' },
                { status: 409 }
            );
        }

        await sql`
            DELETE FROM categories
            WHERE id = ${id} AND cafe_id = ${cafeId}
        `;
        return NextResponse.json({ message: 'Category deleted' });
    } catch (err) {
        captureServerError({ err, route: '/api/categories/[id]', message: 'Delete category error' });
        return NextResponse.json({ message: 'Failed to delete category' }, { status: 500 });
    }
}
