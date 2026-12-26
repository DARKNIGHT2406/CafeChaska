import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { isBillingEnabled } from '@/lib/billing';
import { PERMISSIONS } from '@/lib/permissions';
import { getClientIp } from '@/lib/rateLimit';
import { getRazorpayTransport, RazorpayGatewayError } from '@/lib/razorpay';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function POST(request) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireAuth(request, { permission: PERMISSIONS.BILLING_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        if (!isBillingEnabled()) {
            return NextResponse.json({ message: 'Subscription billing is currently disabled' }, { status: 403 });
        }

        await ensureSchema();
        const sql = getSql();

        const rows = await sql`
            SELECT id, plan_code, status, razorpay_subscription_id
            FROM subscriptions
            WHERE cafe_slug = ${auth.cafe.slug}
            LIMIT 1
        `;
        if (rows.length === 0 || rows[0].plan_code === 'legacy') {
            return NextResponse.json({ message: 'No paid subscription to cancel' }, { status: 400 });
        }

        const sub = rows[0];
        if (sub.razorpay_subscription_id) {
            await getRazorpayTransport().cancelSubscription(sub.razorpay_subscription_id);
        }

        await sql`
            UPDATE subscriptions
            SET cancel_at_period_end = true, updated_at = NOW()
            WHERE cafe_slug = ${auth.cafe.slug}
        `;

        await recordCafeAudit(sql, {
            cafeSlug: auth.cafe.slug,
            actorUserId: auth.user.id,
            actorName: auth.user.name,
            actorRole: auth.user.role,
            action: 'subscription_cancel_requested',
            targetType: 'subscription',
            targetId: sub.id,
            ip: getClientIp(request),
            details: `plan=${sub.plan_code}`,
        });

        return NextResponse.json({
            message: 'Subscription will cancel at the end of the current billing period.',
            cancelAtPeriodEnd: true,
        });
    } catch (err) {
        if (err instanceof RazorpayGatewayError) {
            captureServerError({ err, route: '/api/billing/cancel', message: 'Razorpay cancel gateway error' });
            return NextResponse.json({ message: err.message, code: err.code }, { status: err.status });
        }
        captureServerError({ err, route: '/api/billing/cancel', message: 'Cancel subscription error' });
        return NextResponse.json({ message: 'Failed to cancel subscription' }, { status: 500 });
    }
}
