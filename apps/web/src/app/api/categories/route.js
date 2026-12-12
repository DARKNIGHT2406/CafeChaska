import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { ensureSchema, getSql, mapCategory } from '@/lib/db';

export const runtime = 'nodejs';

export async function POST(request) {
    try {
        const { name, cafeId } = await request.json();
        if (!name || !cafeId) {
            return NextResponse.json({ message: 'name and cafeId are required' }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();
        const id = crypto.randomUUID();
        const rows = await sql`
            INSERT INTO categories (id, name, cafe_id)
            VALUES (${id}, ${name}, ${cafeId})
            RETURNING *
        `;
        return NextResponse.json(mapCategory(rows[0]), { status: 201 });
    } catch (err) {
        return NextResponse.json({ message: err.message }, { status: 400 });
    }
}
