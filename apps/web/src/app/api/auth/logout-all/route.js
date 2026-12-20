import { NextResponse } from 'next/server';
import { recordCafeAudit } from '@/lib/auditLog';
import { ensureSchema, getSql } from '@/lib/db';
import { getClientIp } from '@/lib/rateLimit';
import { clearAuthCookie, requireAuth, verifySameOrigin } from '@/lib/serverAuth';

export const runtime = 'nodejs';

export async function POST(request) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireAuth(request, {
            allowMustChangePassword: true,
            allowUnverifiedEmail: true,
        });
        if (auth.errorResponse) return auth.errorResponse;

        const body = await request.json().catch(() => ({}));
        if (body?.cafeId && body.cafeId !== auth.cafe.slug) {
            return NextResponse.json({ message: 'Forbidden: cross-cafe access denied' }, { status: 403 });
        }
        if (body?.userId && body.userId !== auth.user.id) {
            return NextResponse.json({ message: 'Forbidden: you can only revoke your own sessions' }, { status: 403 });
        }

        await ensureSchema();
        const sql = getSql();
        const cafeSlug = auth.cafe.slug;
        const userId = auth.user.id;

        let updatedRows = [];
        let cafeUsersMissing = false;
        try {
            updatedRows = await sql`
                UPDATE cafe_users
                SET token_version = COALESCE(token_version, 1) + 1
                WHERE id = ${userId} AND cafe_id = ${cafeSlug}
                RETURNING id, token_version
            `;
        } catch (err) {
            if (err?.code === '42P01' || err?.code === '42703') {
                cafeUsersMissing = true;
            } else {
                throw err;
            }
        }

        if (updatedRows.length === 0 && auth.user.role === 'owner' && (cafeUsersMissing || userId === `owner-${cafeSlug}`)) {
            await sql`
                UPDATE cafes
                SET token_version = COALESCE(token_version, 1) + 1
                WHERE slug = ${cafeSlug}
            `;
        } else if (updatedRows.length === 0) {
            return NextResponse.json({ message: 'Account not found' }, { status: 404 });
        }

        await recordCafeAudit(sql, {
            cafeSlug,
            actorUserId: auth.user.id,
            actorName: auth.user.name,
            actorRole: auth.user.role,
            action: 'logout_all_devices',
            targetType: 'cafe_user',
            targetId: auth.user.id,
            ip: getClientIp(request),
            details: 'User revoked all active sessions',
        });

        const response = NextResponse.json({ message: 'Signed out from all devices' });
        return clearAuthCookie(response, request);
    } catch (err) {
        console.error('Logout all devices error:', err?.code || 'unknown');
        return NextResponse.json({ message: 'Failed to sign out from all devices' }, { status: 500 });
    }
}
