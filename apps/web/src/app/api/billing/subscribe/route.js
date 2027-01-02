import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { isBillingEnabled } from '@/lib/billing';
import { PERMISSIONS } from '@/lib/permissions';
import { getClientIp } from '@/lib/rateLimit';
import { getRazorpayTransport, RazorpayGatewayError, resolveRazorpayPlanId } from '@/lib/razorpay';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const SubscribeSchema = z.object({
    planCode: z.string().trim().min(1).max(40),
});

export async function POST(request) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireAuth(request, { permission: PERMISSIONS.BILLING_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        if (!isBillingEnabled()) {
            return NextResponse.json({ message: 'Subscription billing is currently disabled' }, { status: 403 });
        }

        const body = await request.json().catch(() => ({}));
        const parsed = SubscribeSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ message: 'Valid planCode is required' }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();

        const planRows = await sql`
            SELECT code, name, price_inr_monthly, razorpay_plan_id
            FROM plans
            WHERE code = ${parsed.data.planCode} AND is_active = true
            LIMIT 1
        `;
        if (planRows.length === 0) {
            return NextResponse.json({ message: 'Selected plan is unavailable' }, { status: 404 });
        }

        const plan = planRows[0];
        const razorpayPlanId = resolveRazorpayPlanId(plan.code, plan.razorpay_plan_id);
        if (!razorpayPlanId) {
            return NextResponse.json(
                { message: `Razorpay plan ID is not yet configured for plan "${plan.code}". Set plans.razorpay_plan_id or RAZORPAY_PLAN_ID_${plan.code.toUpperCase()}.` },
                { status: 503 }
            );
        }

        const rzpSub = await getRazorpayTransport().createSubscription({
            planId: razorpayPlanId,
            totalCount: 120,
            cafeId: auth.cafe.id,
            cafeSlug: auth.cafe.slug,
            planCode: plan.code,
            ownerEmail: auth.user.email || undefined,
        });

        await sql`
            INSERT INTO subscriptions (
                id, cafe_slug, plan_code, status, razorpay_subscription_id, razorpay_customer_id, updated_at
            )
            VALUES (
                ${crypto.randomUUID()}, ${auth.cafe.slug}, ${plan.code}, 'trialing', ${rzpSub.id}, ${rzpSub.customerId || ''}, NOW()
            )
            ON CONFLICT (cafe_slug) DO UPDATE SET
                plan_code = ${plan.code},
                razorpay_subscription_id = ${rzpSub.id},
                razorpay_customer_id = COALESCE(NULLIF(${rzpSub.customerId || ''}, ''), subscriptions.razorpay_customer_id),
                cancel_at_period_end = false,
                updated_at = NOW()
        `;

        await recordCafeAudit(sql, {
            cafeSlug: auth.cafe.slug,
            actorUserId: auth.user.id,
            actorName: auth.user.name,
            actorRole: auth.user.role,
            action: 'subscription_checkout_created',
            targetType: 'subscription',
            targetId: rzpSub.id,
            ip: getClientIp(request),
            details: `plan=${plan.code};cafeId=${auth.cafe.id}`,
        });

        return NextResponse.json({
            subscriptionId: rzpSub.id,
            checkoutUrl: rzpSub.shortUrl,
            keyId: process.env.RAZORPAY_KEY_ID || '',
            planCode: plan.code,
        });
    } catch (err) {
        if (err instanceof RazorpayGatewayError) {
            captureServerError({ err, route: '/api/billing/subscribe', message: 'Razorpay subscribe gateway error' });
            return NextResponse.json({ message: err.message, code: err.code }, { status: err.status });
        }
        captureServerError({ err, route: '/api/billing/subscribe', message: 'Billing subscribe error' });
        return NextResponse.json({ message: 'Failed to initiate subscription checkout' }, { status: 500 });
    }
}
