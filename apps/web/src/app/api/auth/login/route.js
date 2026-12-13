import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { ensureSchema, getSql } from '@/lib/db';
import { enforceRateLimit } from '@/lib/rateLimit';
import { attachAuthCookie, signCafeToken } from '@/lib/serverAuth';

export const runtime = 'nodejs';

export async function POST(request) {
    try {
        const { cafeId, password } = await request.json();
        if (!cafeId || !password) {
            return NextResponse.json({ message: 'Cafe ID and password are required' }, { status: 400 });
        }

        const trimmedCafeId = String(cafeId).trim();
        const limited =
            enforceRateLimit(request, { keyPrefix: 'login-cafe', identifier: trimmedCafeId, maxRequests: 15, windowMs: 15 * 60_000 }) ||
            enforceRateLimit(request, { keyPrefix: 'login-ip', maxRequests: 40, windowMs: 15 * 60_000 });
        if (limited) return limited;

        await ensureSchema();
        const sql = getSql();
        const rows = await sql`
            SELECT id, slug, name, password, theme
            FROM cafes
            WHERE slug = ${trimmedCafeId}
            LIMIT 1
        `;

        const cafe = rows[0];
        if (!cafe) {
            return NextResponse.json({ message: 'Invalid Cafe ID' }, { status: 400 });
        }

        const isMatch = await bcrypt.compare(String(password), cafe.password);
        if (!isMatch) {
            return NextResponse.json({ message: 'Invalid Credentials' }, { status: 400 });
        }

        const token = signCafeToken(cafe);
        const response = NextResponse.json({
            token,
            cafe: {
                id: cafe.id,
                slug: cafe.slug,
                name: cafe.name || cafe.slug,
                theme: cafe.theme || 'japandi',
            },
        });
        return attachAuthCookie(response, token, request);
    } catch (err) {
        console.error('Login error:', err);
        return NextResponse.json({ message: 'Unable to sign in right now' }, { status: 500 });
    }
}
