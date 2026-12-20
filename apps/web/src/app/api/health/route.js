import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { captureServerError } from '@/lib/logger';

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
        captureServerError({ err, route: '/api/health', message: 'Health check failed' });
        return NextResponse.json({ message: 'Database unavailable' }, { status: 500 });
    }
}
