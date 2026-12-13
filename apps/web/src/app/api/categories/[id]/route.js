import { NextResponse } from 'next/server';
import { ensureSchema, getSql, mapCategory } from '@/lib/db';
import { requireCafeAdmin } from '@/lib/serverAuth';

export const runtime = 'nodejs';

// GET /api/categories/:cafeId (Public for QR menu)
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
        console.error('List categories error:', err);
        return NextResponse.json({ message: 'Failed to load categories' }, { status: 500 });
    }
}

// PUT /api/categories/:id (Protected)
export async function PUT(request, context) {
    try {
        const auth = requireCafeAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const { id } = await context.params;
        const body = await request.json().catch(() => ({}));
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name || name.length > 60) {
            return NextResponse.json({ message: 'Valid category name (1-60 chars) is required' }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();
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
        console.error('Update category error:', err);
        return NextResponse.json({ message: 'Failed to update category' }, { status: 500 });
    }
}
