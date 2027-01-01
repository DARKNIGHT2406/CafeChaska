import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import { retryFailedRecipeSync } from '@/lib/recipeOrderDeduction';
import { PERMISSIONS } from '@/lib/permissions';
import { getClientIp } from '@/lib/rateLimit';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function POST(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const { cafeId, failureId } = await context.params;
        const auth = await requireAuth(request, { cafeId, permission: PERMISSIONS.INVENTORY_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, cafeId);
        if (billingErr) return billingErr;

        const actorLabel = String(auth.user.name || auth.user.username || auth.cafe.slug).slice(0, 80);
        const result = await retryFailedRecipeSync({
            sql,
            cafeSlug: cafeId,
            failureId,
            actor: actorLabel,
        });

        if (!result.found) {
            return NextResponse.json({ message: 'Failed sync record not found' }, { status: 404 });
        }

        if (result.conflict) {
            return NextResponse.json(
                { ok: false, resolved: false, message: 'A retry for this stock sync is already in progress', result },
                { status: 409 }
            );
        }

        await recordCafeAudit(sql, {
            cafeSlug: cafeId,
            actorUserId: auth.user.id,
            actorName: auth.user.name,
            actorRole: auth.user.role,
            action: 'recipe_sync_retried',
            targetType: 'recipe_sync_failure',
            targetId: failureId,
            ip: getClientIp(request),
            details: `op=${result.operation};resolved=${result.resolved};reason=${result.reason || ''}`,
        });

        if (!result.resolved) {
            return NextResponse.json(
                {
                    ok: false,
                    resolved: false,
                    message: 'Stock retry did not complete cleanly. Check recipe mapping/DB connectivity and try again.',
                    result,
                },
                { status: 502 }
            );
        }

        return NextResponse.json({
            ok: true,
            resolved: true,
            message:
                result.affectedIngredients && result.affectedIngredients > 0
                    ? `Stock sync recovered (${result.affectedIngredients} ingredient(s) updated).`
                    : `Sync marked resolved (${result.reason || 'no changes needed'}).`,
            result,
        });
    } catch (err) {
        if (err?.code === '42P01') {
            return NextResponse.json(
                { message: 'Recipe sync retry requires database migration 013. Run npm run migrate first.' },
                { status: 503 }
            );
        }
        captureServerError({ err, route: '/api/inventory/[cafeId]/sync-failures/[failureId]/retry', message: 'Retry recipe sync error' });
        return NextResponse.json({ message: 'Failed to retry stock sync' }, { status: 500 });
    }
}
