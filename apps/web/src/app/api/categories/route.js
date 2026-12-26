import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { ensureSchema, getSql, mapCategory } from '@/lib/db';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import { PERMISSIONS } from '@/lib/permissions';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function POST(request) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireAuth(request, { permission: PERMISSIONS.CATEGORIES_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        const body = await request.json().catch(() => ({}));
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name || name.length > 60) {
            return NextResponse.json({ message: 'Valid category name (1-60 chars) is required' }, { status: 400 });
        }

        const cafeId = auth.cafe.slug;
        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, cafeId);
        if (billingErr) return billingErr;
        const id = crypto.randomUUID();
        const rows = await sql`
            INSERT INTO categories (id, name, cafe_id)
            VALUES (${id}, ${name}, ${cafeId})
            RETURNING *
        `;
        return NextResponse.json(mapCategory(rows[0]), { status: 201 });
    } catch (err) {
        captureServerError({ err, route: '/api/categories', message: 'Create category error' });
        return NextResponse.json({ message: 'Failed to create category' }, { status: 500 });
    }
}
