import { NextResponse } from 'next/server';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { ensureSchema, getSql } from '@/lib/db';
import { signCafeToken } from '@/lib/serverAuth';

export const runtime = 'nodejs';

export async function POST(request) {
    try {
        const { name, slug, password } = await request.json();
        if (!name || !slug || !password) {
            return NextResponse.json({ message: 'Missing required fields' }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();

        const existing = await sql`SELECT id FROM cafes WHERE slug = ${slug} LIMIT 1`;
        if (existing.length > 0) {
            return NextResponse.json({ message: 'Cafe already exists' }, { status: 400 });
        }

        const hashed = await bcrypt.hash(String(password), 10);
        const id = crypto.randomUUID();

        await sql`
            INSERT INTO cafes (id, slug, name, password, theme)
            VALUES (${id}, ${slug}, ${name}, ${hashed}, 'japandi')
        `;

        const token = signCafeToken({ id, slug });
        return NextResponse.json({ token }, { status: 201 });
    } catch (err) {
        console.error('Register error:', err);
        return NextResponse.json({ message: `Server Error: ${err.message}` }, { status: 500 });
    }
}
