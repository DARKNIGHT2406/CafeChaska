import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { ensureSchema, getSql, mapMenuItem } from '@/lib/db';

export const runtime = 'nodejs';

export async function POST(request) {
    try {
        const body = await request.json();
        const id = crypto.randomUUID();
        const images = JSON.stringify(Array.isArray(body.images) ? body.images : []);
        const ingredients = JSON.stringify(Array.isArray(body.ingredients) ? body.ingredients : []);

        await ensureSchema();
        const sql = getSql();
        const rows = await sql`
            INSERT INTO menu_items (
                id, name, description, price, image_url, images, video_url, ingredients, category_id, cafe_id
            )
            VALUES (
                ${id},
                ${body.name},
                ${body.description || ''},
                ${Number(body.price) || 0},
                ${body.imageUrl || ''},
                ${images}::jsonb,
                ${body.videoUrl || ''},
                ${ingredients}::jsonb,
                ${body.categoryId},
                ${body.cafeId}
            )
            RETURNING *
        `;
        return NextResponse.json(mapMenuItem(rows[0]), { status: 201 });
    } catch (err) {
        return NextResponse.json({ message: err.message }, { status: 400 });
    }
}
