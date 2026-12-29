import { NextResponse } from 'next/server';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { requirePlatformAdmin } from '@/lib/platformAuth';
import { getClientIp } from '@/lib/rateLimit';
import { verifySameOrigin } from '@/lib/serverAuth';
import { executeAtomicAuditRevert } from '@/lib/superadminRevert';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const RevertBodySchema = z.object({
    reason: z
        .string()
        .trim()
        .min(3, 'Revert reason is required (min 3 characters)')
        .max(200, 'Revert reason must be at most 200 characters'),
});

export async function POST(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requirePlatformAdmin(request, { allowedRoles: ['super_admin'] });
        if (auth.errorResponse) return auth.errorResponse;

        const { id } = await context.params;
        const logId = String(id || '').trim();
        if (!logId || logId.length > 128) {
            return NextResponse.json({ message: 'Invalid audit log ID' }, { status: 400 });
        }

        const body = await request.json().catch(() => ({}));
        const parsed = RevertBodySchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { message: parsed.error.issues[0]?.message || 'Revert reason is required' },
                { status: 400 }
            );
        }

        await ensureSchema();
        const sql = getSql();
        const ip = getClientIp(request);

        const result = await executeAtomicAuditRevert(sql, {
            logId,
            admin: auth.admin,
            ip,
            reason: parsed.data.reason,
        });

        if (!result.ok) {
            return NextResponse.json({ message: result.message }, { status: result.status });
        }

        return NextResponse.json({
            ok: true,
            message: result.message,
            revertLogId: result.revertLogId,
            targetLogId: result.targetLogId,
            targetCafeSlug: result.targetCafeSlug,
            beforeState: result.beforeState,
            afterState: result.afterState,
        });
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/logs/[id]/revert', message: 'Platform audit revert error' });
        return NextResponse.json({ message: 'Failed to revert audit log action' }, { status: 500 });
    }
}
