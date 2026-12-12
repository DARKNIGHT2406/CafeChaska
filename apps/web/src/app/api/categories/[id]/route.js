import { NextResponse } from 'next/server';
import { ensureSchema, getSql, mapCategory } from '@/lib/db';

export const runtime = 'nodejs';

// GET /api/categories/:cafeId
export async function GET(_request, context) {
    try {
        const { id: cafeId } = await context.params;
        await ensureSchema();
        const sql = getSql();
        const rows = await sql`
            SELECT * FROM categories
            WHERE cafe_id = ${cafeId}
            ORDER BY created_at ASC
        `;
        return NextResponse.json(rows.map(mapCategory));
    } catch (err) {
        return NextResponse.json({ message: err.message }, { status: 500 });
    }
}

// PUT /api/categories/:id
export async function PUT(request, context) {
    try {
        const { id } = await context.params;
        const { name } = await request.json();
        if (!name) {
            return NextResponse.json({ message: 'name is required' }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();
        const rows = await sql`
            UPDATE categories
            SET name = ${name}
            WHERE id = ${id}
            RETURNING *
        `;
        if (rows.length === 0) {
            return NextResponse.json({ message: 'Category not found' }, { status: 404 });
        }
        return NextResponse.json(mapCategory(rows[0]));
    } catch (err) {
        return NextResponse.json({ message: err.message }, { status: 400 });
    }
}
