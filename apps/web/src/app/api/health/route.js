import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';

export const runtime = 'nodejs';

export async function GET() {
    try {
        await ensureSchema();
        const sql = getSql();
        await sql`SELECT 1`;
        return new NextResponse('Cafe Chaska API is running...', {
            status: 200,
            headers: { 'Content-Type': 'text/plain' },
        });
    } catch (err) {
        console.error('Health check failed:', err);
        return NextResponse.json({ message: 'Database unavailable' }, { status: 500 });
    }
}
