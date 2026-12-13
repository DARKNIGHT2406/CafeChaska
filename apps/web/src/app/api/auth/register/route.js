import { NextResponse } from 'next/server';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { ensureSchema, getSql } from '@/lib/db';
import { signCafeToken } from '@/lib/serverAuth';
import { MAX_CAFE_NAME_LENGTH, sanitizeCafeName } from '@/lib/cafeValidation';

export const runtime = 'nodejs';

export async function POST(request) {
    try {
        const { name, slug, password } = await request.json();
        const trimmedSlug = String(slug || '').trim();
        if (!trimmedSlug || !password) {
            return NextResponse.json({ message: 'slug and password are required' }, { status: 400 });
        }

        const displayName = sanitizeCafeName(name) || trimmedSlug;
        if (displayName.length > MAX_CAFE_NAME_LENGTH) {
            return NextResponse.json({ message: `Cafe name must be ${MAX_CAFE_NAME_LENGTH} characters or fewer` }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();

        const existing = await sql`SELECT id FROM cafes WHERE slug = ${trimmedSlug} LIMIT 1`;
        if (existing.length > 0) {
            return NextResponse.json({ message: 'Cafe already exists' }, { status: 400 });
        }

        const hashed = await bcrypt.hash(String(password), 10);
        const id = crypto.randomUUID();

        await sql`
            INSERT INTO cafes (id, slug, name, password, theme)
            VALUES (${id}, ${trimmedSlug}, ${displayName}, ${hashed}, 'japandi')
        `;

        const token = signCafeToken({ id, slug: trimmedSlug });
        return NextResponse.json({
            token,
            cafe: { id, slug: trimmedSlug, name: displayName, theme: 'japandi' },
        }, { status: 201 });
    } catch (err) {
        console.error('Register error:', err);
        return NextResponse.json({ message: `Server Error: ${err.message}` }, { status: 500 });
    }
}
