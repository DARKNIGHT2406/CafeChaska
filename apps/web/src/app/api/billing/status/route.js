import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { isBillingEnabled, loadCafeEntitlement } from '@/lib/billing';
import { PERMISSIONS } from '@/lib/permissions';
import { isRazorpayConfigured, resolveRazorpayPlanId } from '@/lib/razorpay';
import { requireAuth } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function GET(request) {
    try {
        const auth = await requireAuth(request, { permission: PERMISSIONS.BILLING_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();
        const billingEnabled = isBillingEnabled();

        const [{ subscription, entitlement }, planRows] = await Promise.all([
            loadCafeEntitlement(sql, auth.cafe.slug),
            sql`
                SELECT code, name, price_inr_monthly, razorpay_plan_id, limits, is_active
                FROM plans
                WHERE is_active = true
                ORDER BY price_inr_monthly ASC
            `.catch(() => []),
        ]);

        const plans = planRows.map((p) => ({
            code: p.code,
            name: p.name,
            priceInrMonthly: Number(p.price_inr_monthly) || 0,
            hasRazorpayPlan: Boolean(resolveRazorpayPlanId(p.code, p.razorpay_plan_id)),
            limits: p.limits || {},
        }));

        return NextResponse.json({
            billingEnabled,
            razorpayConfigured: isRazorpayConfigured(),
            subscription: subscription
                ? {
                    planCode: subscription.plan_code,
                    status: subscription.status,
                    trialEndsAt: subscription.trial_ends_at || null,
                    currentPeriodEnd: subscription.current_period_end || null,
                    graceEndsAt: subscription.grace_ends_at || null,
                    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
                    hasRazorpaySubscription: Boolean(subscription.razorpay_subscription_id),
                }
                : null,
            entitlement,
            plans,
        }, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (err) {
        captureServerError({ err, route: '/api/billing/status', message: 'Get billing status error' });
        return NextResponse.json({ message: 'Failed to load billing status' }, { status: 500 });
    }
}
