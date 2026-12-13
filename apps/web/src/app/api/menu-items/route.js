import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { ensureSchema, getSql, mapMenuItem } from '@/lib/db';
import { requireCafeAdmin } from '@/lib/serverAuth';

export const runtime = 'nodejs';

export async function POST(request) {
    try {
        const auth = requireCafeAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const body = await request.json().catch(() => ({}));
        const cafeId = auth.cafe.slug;
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        const price = Number(body.price);
        const categoryId = typeof body.categoryId === 'string' ? body.categoryId.trim() : '';

        if (!name || !categoryId || !Number.isFinite(price) || price < 0) {
            return NextResponse.json({ message: 'Valid item name, non-negative price, and categoryId are required' }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();

        const catRows = await sql`
            SELECT id FROM categories
            WHERE id = ${categoryId} AND cafe_id = ${cafeId}
            LIMIT 1
        `;
        if (catRows.length === 0) {
            return NextResponse.json({ message: 'Invalid category for this cafe' }, { status: 400 });
        }

        const id = crypto.randomUUID();
        const images = JSON.stringify(Array.isArray(body.images) ? body.images : []);
        const ingredients = JSON.stringify(Array.isArray(body.ingredients) ? body.ingredients : []);

        const rows = await sql`
            INSERT INTO menu_items (
                id, name, description, price, image_url, images, video_url, ingredients, category_id, cafe_id
            )
            VALUES (
                ${id},
                ${name},
                ${typeof body.description === 'string' ? body.description.trim() : ''},
                ${price},
                ${typeof body.imageUrl === 'string' ? body.imageUrl.trim() : ''},
                ${images}::jsonb,
                ${typeof body.videoUrl === 'string' ? body.videoUrl.trim() : ''},
                ${ingredients}::jsonb,
                ${categoryId},
                ${cafeId}
            )
            RETURNING *
        `;
        return NextResponse.json(mapMenuItem(rows[0]), { status: 201 });
    } catch (err) {
        console.error('Create menu item error:', err);
        return NextResponse.json({ message: 'Failed to create menu item' }, { status: 500 });
    }
}
