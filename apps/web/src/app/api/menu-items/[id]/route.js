import { NextResponse } from 'next/server';
import { ensureSchema, getSql, mapMenuItem } from '@/lib/db';

export const runtime = 'nodejs';

// GET /api/menu-items/:cafeId?categoryId=...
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
            `
            : await sql`
                SELECT * FROM menu_items
                WHERE cafe_id = ${cafeId}
                ORDER BY created_at ASC
            `;

        return NextResponse.json(rows.map(mapMenuItem));
    } catch (err) {
        return NextResponse.json({ message: err.message }, { status: 500 });
    }
}

// PUT /api/menu-items/:id
export async function PUT(request, context) {
    try {
        const { id } = await context.params;
        const body = await request.json();

        await ensureSchema();
        const sql = getSql();
        const existing = await sql`SELECT * FROM menu_items WHERE id = ${id} LIMIT 1`;
        if (existing.length === 0) {
            return NextResponse.json({ message: 'Item not found' }, { status: 404 });
        }
        const cur = existing[0];

        const images = JSON.stringify(body.images !== undefined ? body.images : (cur.images || []));
        const ingredients = JSON.stringify(body.ingredients !== undefined ? body.ingredients : (cur.ingredients || []));

        const rows = await sql`
            UPDATE menu_items
            SET
                name = ${body.name ?? cur.name},
                description = ${body.description ?? cur.description},
                price = ${body.price !== undefined ? Number(body.price) : cur.price},
                image_url = ${body.imageUrl ?? cur.image_url},
                images = ${images}::jsonb,
                video_url = ${body.videoUrl ?? cur.video_url},
                ingredients = ${ingredients}::jsonb,
                category_id = ${body.categoryId ?? cur.category_id}
            WHERE id = ${id}
            RETURNING *
        `;
        return NextResponse.json(mapMenuItem(rows[0]));
    } catch (err) {
        return NextResponse.json({ message: err.message }, { status: 400 });
    }
}
