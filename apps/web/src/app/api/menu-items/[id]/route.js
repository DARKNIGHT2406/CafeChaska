import { NextResponse } from 'next/server';
import { ensureSchema, getSql, mapMenuItem } from '@/lib/db';
import { requireCafeAdmin } from '@/lib/serverAuth';

export const runtime = 'nodejs';

// GET /api/menu-items/:cafeId?categoryId=... (Public for QR menu)
export async function GET(request, context) {
    try {
        const { id: cafeId } = await context.params;
        const { searchParams } = new URL(request.url);
        const categoryId = searchParams.get('categoryId');

        await ensureSchema();
        const sql = getSql();
        const rows = categoryId && categoryId !== 'all'
            ? await sql`
                SELECT * FROM menu_items
                WHERE cafe_id = ${cafeId} AND category_id = ${categoryId}
                ORDER BY created_at ASC
                LIMIT 500
            `
            : await sql`
                SELECT * FROM menu_items
                WHERE cafe_id = ${cafeId}
                ORDER BY created_at ASC
                LIMIT 500
            `;

        return NextResponse.json(rows.map(mapMenuItem));
    } catch (err) {
        console.error('List menu items error:', err);
        return NextResponse.json({ message: 'Failed to load menu items' }, { status: 500 });
    }
}

// PUT /api/menu-items/:id (Protected)
export async function PUT(request, context) {
    try {
        const auth = requireCafeAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const { id } = await context.params;
        const cafeId = auth.cafe.slug;
        const body = await request.json().catch(() => ({}));

        await ensureSchema();
        const sql = getSql();
        const existing = await sql`
            SELECT * FROM menu_items
            WHERE id = ${id} AND cafe_id = ${cafeId}
            LIMIT 1
        `;
        if (existing.length === 0) {
            return NextResponse.json({ message: 'Item not found' }, { status: 404 });
        }
        const cur = existing[0];

        const nextCategoryId = body.categoryId ?? cur.category_id;
        if (body.categoryId && body.categoryId !== cur.category_id) {
            const catRows = await sql`
                SELECT id FROM categories
                WHERE id = ${nextCategoryId} AND cafe_id = ${cafeId}
                LIMIT 1
            `;
            if (catRows.length === 0) {
                return NextResponse.json({ message: 'Invalid category for this cafe' }, { status: 400 });
            }
        }

        const nextName = body.name !== undefined ? String(body.name).trim() : cur.name;
        const nextPrice = body.price !== undefined ? Number(body.price) : Number(cur.price);
        if (!nextName || !Number.isFinite(nextPrice) || nextPrice < 0) {
            return NextResponse.json({ message: 'Valid item name and non-negative price are required' }, { status: 400 });
        }

        const images = JSON.stringify(body.images !== undefined ? body.images : (cur.images || []));
        const ingredients = JSON.stringify(body.ingredients !== undefined ? body.ingredients : (cur.ingredients || []));

        const rows = await sql`
            UPDATE menu_items
            SET
                name = ${nextName},
                description = ${body.description !== undefined ? String(body.description).trim() : cur.description},
                price = ${nextPrice},
                image_url = ${body.imageUrl !== undefined ? String(body.imageUrl).trim() : cur.image_url},
                images = ${images}::jsonb,
                video_url = ${body.videoUrl !== undefined ? String(body.videoUrl).trim() : cur.video_url},
                ingredients = ${ingredients}::jsonb,
                category_id = ${nextCategoryId}
            WHERE id = ${id} AND cafe_id = ${cafeId}
            RETURNING *
        `;
        return NextResponse.json(mapMenuItem(rows[0]));
    } catch (err) {
        console.error('Update menu item error:', err);
        return NextResponse.json({ message: 'Failed to update menu item' }, { status: 500 });
    }
}

// DELETE /api/menu-items/:id (Protected)
export async function DELETE(request, context) {
    try {
        const auth = requireCafeAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const { id } = await context.params;
        const cafeId = auth.cafe.slug;

        await ensureSchema();
        const sql = getSql();
        const rows = await sql`
            DELETE FROM menu_items
            WHERE id = ${id} AND cafe_id = ${cafeId}
            RETURNING id
        `;
        if (rows.length === 0) {
            return NextResponse.json({ message: 'Item not found' }, { status: 404 });
        }

        return NextResponse.json({ message: 'Item deleted' });
    } catch (err) {
        console.error('Delete menu item error:', err);
        return NextResponse.json({ message: 'Failed to delete menu item' }, { status: 500 });
    }
}
