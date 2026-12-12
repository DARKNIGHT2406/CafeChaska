import { NextResponse } from 'next/server';
import crypto from 'crypto';
import QRCode from 'qrcode';
import { ensureSchema, getSql, mapTable } from '@/lib/db';

export const runtime = 'nodejs';

function resolveFrontendUrl(request) {
    if (process.env.FRONTEND_URL) {
        return process.env.FRONTEND_URL.replace(/\/$/, '');
    }
    const proto = request.headers.get('x-forwarded-proto') || 'https';
    const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
    if (host) {
        return `${proto}://${host}`;
    }
    return 'https://cafe-chaska-nine.vercel.app';
}

// GET /api/tables/:cafeId
export async function GET(_request, context) {
    try {
        const { id: cafeId } = await context.params;
        await ensureSchema();
        const sql = getSql();
        const rows = await sql`
            SELECT * FROM cafe_tables
            WHERE cafe_id = ${cafeId}
            ORDER BY table_number ASC
        `;
        return NextResponse.json(rows.map(mapTable));
    } catch (err) {
        return NextResponse.json({ error: err.message }, { status: 500 });
    }
}

// POST /api/tables/:cafeId
export async function POST(request, context) {
    try {
        const { id: cafeId } = await context.params;
        const { tableNumber } = await request.json();
        const trimmed = String(tableNumber || '').trim();
        if (!trimmed) {
            return NextResponse.json({ message: 'Table number is required' }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();

        const existing = await sql`
            SELECT id FROM cafe_tables
            WHERE cafe_id = ${cafeId} AND table_number = ${trimmed}
            LIMIT 1
        `;
        if (existing.length > 0) {
            return NextResponse.json({ message: 'Table number already exists' }, { status: 400 });
        }

        const id = crypto.randomUUID();
        const frontendUrl = resolveFrontendUrl(request);
        const scanUrl = `${frontendUrl}/scan/${cafeId}/${id}`;
        const qrCodeData = await QRCode.toDataURL(scanUrl);

        const rows = await sql`
            INSERT INTO cafe_tables (id, table_number, cafe_id, qr_code_data)
            VALUES (${id}, ${trimmed}, ${cafeId}, ${qrCodeData})
            RETURNING *
        `;
        return NextResponse.json(mapTable(rows[0]), { status: 201 });
    } catch (err) {
        console.error('Create table error:', err);
        return NextResponse.json({ error: 'Failed to create table' }, { status: 500 });
    }
}

// DELETE /api/tables/:id
export async function DELETE(_request, context) {
    try {
        const { id } = await context.params;
        await ensureSchema();
        const sql = getSql();
        await sql`DELETE FROM cafe_tables WHERE id = ${id}`;
        return NextResponse.json({ message: 'Table deleted' });
    } catch (err) {
        return NextResponse.json({ error: err.message }, { status: 500 });
    }
}
