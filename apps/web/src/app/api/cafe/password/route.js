import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { ensureSchema, getSql } from '@/lib/db';
import { enforceRateLimit } from '@/lib/rateLimit';
import { requireCafeAdmin } from '@/lib/serverAuth';

export const runtime = 'nodejs';

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

export async function PATCH(request) {
    try {
        const auth = requireCafeAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const limited = enforceRateLimit(request, {
            keyPrefix: 'change-password',
            identifier: auth.cafe.slug,
            maxRequests: 10,
            windowMs: 15 * 60_000,
        });
        if (limited) return limited;

        const body = await request.json().catch(() => ({}));
        const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
        const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

        if (!currentPassword || !newPassword) {
            return NextResponse.json({ message: 'Current and new passwords are required' }, { status: 400 });
        }

        if (newPassword.length < MIN_PASSWORD_LENGTH || newPassword.length > MAX_PASSWORD_LENGTH) {
            return NextResponse.json(
                { message: `New password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters` },
                { status: 400 }
            );
        }

        if (currentPassword === newPassword) {
            return NextResponse.json({ message: 'New password must be different from current password' }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();
        const rows = await sql`
            SELECT id, password
            FROM cafes
            WHERE slug = ${auth.cafe.slug}
            LIMIT 1
        `;

        if (rows.length === 0) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }

        const isMatch = await bcrypt.compare(currentPassword, rows[0].password);
        if (!isMatch) {
            return NextResponse.json({ message: 'Current password is incorrect' }, { status: 400 });
        }

        const hashed = await bcrypt.hash(newPassword, 10);
        await sql`
            UPDATE cafes
            SET password = ${hashed}
            WHERE slug = ${auth.cafe.slug}
        `;

        return NextResponse.json({ message: 'Password updated successfully' });
    } catch (err) {
        console.error('Change password error:', err);
        return NextResponse.json({ message: 'Failed to update password' }, { status: 500 });
    }
}
