import { NextResponse } from 'next/server';

export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'suspended' | 'canceled';

export interface SubscriptionRowLike {
    id?: string;
    cafe_slug?: string;
    plan_code?: string;
    status?: string;
    trial_ends_at?: string | Date | null;
    current_period_end?: string | Date | null;
    grace_ends_at?: string | Date | null;
    cancel_at_period_end?: boolean;
    razorpay_subscription_id?: string;
    razorpay_customer_id?: string;
}

export interface EntitlementResult {
    allowed: boolean;
    readOnly: boolean;
    effectiveStatus: SubscriptionStatus;
    warning: string | null;
    grandfathered: boolean;
}

export function isSignupEnabled(): boolean {
    return process.env.SIGNUP_ENABLED === 'true';
}

export function isBillingEnabled(): boolean {
    return process.env.BILLING_ENABLED === 'true';
}

export function getTrialDays(): number {
    const n = Number(process.env.TRIAL_DAYS || 14);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 14;
}

export function getGraceDays(): number {
    const n = Number(process.env.BILLING_GRACE_DAYS || 7);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 7;
}

export function evaluateEntitlement(
    sub: SubscriptionRowLike | null | undefined,
    { billingEnabled = isBillingEnabled(), now = new Date() }: { billingEnabled?: boolean; now?: Date } = {}
): EntitlementResult {
    if (!billingEnabled) {
        return {
            allowed: true,
            readOnly: false,
            effectiveStatus: (sub?.status as SubscriptionStatus) || 'active',
            warning: null,
            grandfathered: sub?.plan_code === 'legacy',
        };
    }

    const nowMs = now.getTime();
    const rawStatus = (String(sub?.status || 'active').toLowerCase()) as SubscriptionStatus;

    if (sub?.plan_code === 'legacy' && rawStatus === 'suspended') {
        return {
            allowed: false,
            readOnly: true,
            effectiveStatus: 'suspended',
            warning: 'Account is currently suspended in read-only mode. Contact support for assistance.',
            grandfathered: true,
        };
    }

    if (!sub || sub.plan_code === 'legacy') {
        return {
            allowed: true,
            readOnly: false,
            effectiveStatus: 'active',
            warning: null,
            grandfathered: true,
        };
    }

    if (rawStatus === 'active') {
        return {
            allowed: true,
            readOnly: false,
            effectiveStatus: 'active',
            warning: sub.cancel_at_period_end && sub.current_period_end
                ? `Subscription scheduled to cancel on ${new Date(sub.current_period_end).toLocaleDateString('en-IN')}.`
                : null,
            grandfathered: false,
        };
    }

    if (rawStatus === 'trialing') {
        const trialEndMs = sub.trial_ends_at ? new Date(sub.trial_ends_at).getTime() : null;
        if (trialEndMs !== null && trialEndMs <= nowMs) {
            return {
                allowed: false,
                readOnly: true,
                effectiveStatus: 'suspended',
                warning: 'Your free trial has ended. Subscribe to a plan in Settings > Billing to resume ordering and edits.',
                grandfathered: false,
            };
        }
        return {
            allowed: true,
            readOnly: false,
            effectiveStatus: 'trialing',
            warning: null,
            grandfathered: false,
        };
    }

    if (rawStatus === 'past_due') {
        const graceEndMs = sub.grace_ends_at ? new Date(sub.grace_ends_at).getTime() : null;
        if (graceEndMs !== null && graceEndMs <= nowMs) {
            return {
                allowed: false,
                readOnly: true,
                effectiveStatus: 'suspended',
                warning: 'Your payment grace period expired. Update your subscription in Settings > Billing to reactivate.',
                grandfathered: false,
            };
        }
        const deadlineLabel = graceEndMs ? new Date(graceEndMs).toLocaleDateString('en-IN') : 'soon';
        return {
            allowed: true,
            readOnly: false,
            effectiveStatus: 'past_due',
            warning: `Subscription payment is past due. Complete payment by ${deadlineLabel} to avoid read-only mode.`,
            grandfathered: false,
        };
    }

    if (rawStatus === 'canceled') {
        const periodEndMs = sub.current_period_end ? new Date(sub.current_period_end).getTime() : null;
        if (periodEndMs !== null && periodEndMs > nowMs) {
            return {
                allowed: true,
                readOnly: false,
                effectiveStatus: 'canceled',
                warning: `Subscription canceled; access continues until ${new Date(periodEndMs).toLocaleDateString('en-IN')}.`,
                grandfathered: false,
            };
        }
        return {
            allowed: false,
            readOnly: true,
            effectiveStatus: 'suspended',
            warning: 'Your subscription has ended. Reactivate a plan in Settings > Billing to resume full access.',
            grandfathered: false,
        };
    }

    return {
        allowed: false,
        readOnly: true,
        effectiveStatus: 'suspended',
        warning: 'Account is currently suspended in read-only mode. Renew your subscription in Settings > Billing.',
        grandfathered: false,
    };
}

export async function loadCafeEntitlement(
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, unknown>[]>,
    cafeSlug: string
): Promise<{ subscription: SubscriptionRowLike | null; entitlement: EntitlementResult }> {
    if (!isBillingEnabled()) {
        return {
            subscription: null,
            entitlement: evaluateEntitlement(null, { billingEnabled: false }),
        };
    }

    try {
        const rows = await sql`
            SELECT id, cafe_slug, plan_code, status, trial_ends_at, current_period_end,
                   grace_ends_at, cancel_at_period_end, razorpay_subscription_id, razorpay_customer_id
            FROM subscriptions
            WHERE cafe_slug = ${cafeSlug}
            LIMIT 1
        `;
        const sub = (rows[0] as SubscriptionRowLike | undefined) || null;
        return {
            subscription: sub,
            entitlement: evaluateEntitlement(sub, { billingEnabled: true }),
        };
    } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code === '42P01') {
            return {
                subscription: null,
                entitlement: evaluateEntitlement(null, { billingEnabled: false }),
            };
        }
        throw err;
    }
}

export async function requireActiveSubscriptionWrite(
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, unknown>[]>,
    cafeSlug: string
): Promise<NextResponse | null> {
    if (!isBillingEnabled()) return null;

    const { entitlement } = await loadCafeEntitlement(sql, cafeSlug);
    if (!entitlement.allowed) {
        return NextResponse.json(
            {
                message: 'Subscription suspended: workspace is read-only. Renew in Settings > Billing (data export remains available).',
                billingReadOnly: true,
                status: entitlement.effectiveStatus,
            },
            { status: 402 }
        );
    }
    return null;
}

export async function isCafeAcceptingCustomerOrders(
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, unknown>[]>,
    cafeSlug: string
): Promise<boolean> {
    try {
        const unverifiedRows = await sql`
            SELECT id, COALESCE(email_verification_required, false) AS email_verification_required, email_verified_at
            FROM cafe_users
            WHERE cafe_id = ${cafeSlug}
              AND role = 'owner'
              AND email_verification_required = true
              AND email_verified_at IS NULL
            LIMIT 1
        `;
        if (unverifiedRows.some((r) => Boolean(r.email_verification_required) && !r.email_verified_at)) {
            return false;
        }
    } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code !== '42P01' && code !== '42703') {
            throw err;
        }
    }

    if (!isBillingEnabled()) return true;
    const { entitlement } = await loadCafeEntitlement(sql, cafeSlug);
    return entitlement.allowed;
}
