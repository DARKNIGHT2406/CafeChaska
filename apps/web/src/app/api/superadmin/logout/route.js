import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { clearPlatformCookie, recordPlatformAudit, requirePlatformAdmin } from '@/lib/platformAuth';
import { getClientIp } from '@/lib/rateLimit';
import { verifySameOrigin } from '@/lib/serverAuth';

export const runtime = 'nodejs';

export async function POST(request) {
    const originErr = verifySameOrigin(request);
    if (originErr) return originErr;

    const auth = await requirePlatformAdmin(request).catch(() => ({ admin: null }));
    if (auth?.admin) {
        try {
            await ensureSchema();
            const sql = getSql();
            await recordPlatformAudit(sql, {
                adminId: auth.admin.id,
                adminEmail: auth.admin.email,
                action: 'platform_logout',
                ip: getClientIp(request),
            });
        } catch {
            // Non-blocking audit failure on logout
        }
    }

    const response = NextResponse.json({ ok: true });
    return clearPlatformCookie(response, request);
}
