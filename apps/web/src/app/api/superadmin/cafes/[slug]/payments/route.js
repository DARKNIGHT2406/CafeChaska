import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { requirePlatformAdmin } from '@/lib/platformAuth';
import { isRazorpayConfigured } from '@/lib/razorpay';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function GET(request, context) {
    try {
        const auth = await requirePlatformAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const { slug } = await context.params;
        await ensureSchema();
        const sql = getSql();

        const cafeRows = await sql`
            SELECT
                c.slug,
                c.name,
                COALESCE(c.upi_id, '') AS upi_id,
                COALESCE(c.upi_payee_name, '') AS upi_payee_name,
                COALESCE(c.gst_enabled, false) AS gst_enabled,
                COALESCE(c.gstin, '') AS gstin,
                COALESCE(c.gst_rate, 5) AS gst_rate,
                COALESCE(s.plan_code, 'legacy') AS plan_code,
                COALESCE(p.name, 'Legacy (Grandfathered)') AS plan_name,
                COALESCE(p.price_inr_monthly, 0)::int AS price_inr_monthly,
                COALESCE(s.status, 'active') AS subscription_status,
                s.trial_ends_at,
                s.current_period_end,
                s.grace_ends_at,
                COALESCE(s.cancel_at_period_end, false) AS cancel_at_period_end,
                COALESCE(s.razorpay_subscription_id, '') AS razorpay_subscription_id,
                COALESCE(s.razorpay_customer_id, '') AS razorpay_customer_id,
                s.last_webhook_at
            FROM cafes c
            LEFT JOIN subscriptions s ON s.cafe_slug = c.slug
            LEFT JOIN plans p ON p.code = COALESCE(s.plan_code, 'legacy')
            WHERE c.slug = ${slug}
            LIMIT 1
        `;
        if (cafeRows.length === 0) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }
        const c = cafeRows[0];

        const [summaryRows, billingEventRows, recentOrderRows, upiAuditRows, paymentAuditRows] = await Promise.all([
            sql`
                SELECT
                    COUNT(*) FILTER (WHERE payment_status = 'paid')::int AS paid_orders,
                    COUNT(*) FILTER (WHERE payment_status = 'claimed')::int AS claimed_orders,
                    COUNT(*) FILTER (WHERE payment_status = 'pending')::int AS pending_orders,
                    COUNT(*) FILTER (WHERE payment_status = 'failed')::int AS failed_orders,
                    COALESCE(SUM(ROUND(total_amount * 100)) FILTER (WHERE payment_status = 'paid'), 0)::bigint AS total_paid_paise,
                    COALESCE(SUM(ROUND(total_amount * 100)) FILTER (WHERE payment_status = 'paid' AND payment_method = 'upi'), 0)::bigint AS upi_paid_paise,
                    COALESCE(SUM(ROUND(total_amount * 100)) FILTER (WHERE payment_status = 'paid' AND payment_method <> 'upi'), 0)::bigint AS counter_paid_paise,
                    COUNT(*) FILTER (
                        WHERE payment_status = 'paid'
                          AND created_at >= NOW() - INTERVAL '30 days'
                    )::int AS paid_orders_30d,
                    COALESCE(
                        SUM(ROUND(total_amount * 100)) FILTER (
                            WHERE payment_status = 'paid'
                              AND created_at >= NOW() - INTERVAL '30 days'
                        ),
                        0
                    )::bigint AS total_paid_paise_30d
                FROM orders
                WHERE cafe_id = ${slug}
            `,
            sql`
                SELECT id, provider_event_id, event_type, event_created_at, processed_at
                FROM billing_events
                WHERE cafe_slug = ${slug}
                ORDER BY processed_at DESC
                LIMIT 50
            `.catch((err) => {
                if (err?.code === '42P01') return [];
                throw err;
            }),
            sql`
                SELECT
                    id,
                    table_id,
                    table_number,
                    total_amount,
                    payment_method,
                    payment_status,
                    payment_utr,
                    payment_reference,
                    gst_invoice_number,
                    payment_claimed_at,
                    payment_verified_at,
                    created_at
                FROM orders
                WHERE cafe_id = ${slug}
                ORDER BY created_at DESC
                LIMIT 20
            `,
            sql`
                SELECT id, old_upi_id, new_upi_id, new_payee_name, success, reason, created_at
                FROM upi_settings_audit_logs
                WHERE cafe_slug = ${slug}
                ORDER BY created_at DESC
                LIMIT 10
            `.catch(() => []),
            sql`
                SELECT id, order_id, action, actor, details, created_at
                FROM payment_audit_logs
                WHERE cafe_slug = ${slug}
                ORDER BY created_at DESC
                LIMIT 15
            `.catch(() => []),
        ]);

        const sum = summaryRows[0] || {};
        return NextResponse.json({
            subscriptionBilling: {
                planCode: String(c.plan_code || 'legacy'),
                planName: String(c.plan_name || c.plan_code || 'Legacy'),
                priceInrMonthly: Number(c.price_inr_monthly || 0),
                status: String(c.subscription_status || 'active'),
                trialEndsAt: c.trial_ends_at || null,
                currentPeriodEnd: c.current_period_end || null,
                graceEndsAt: c.grace_ends_at || null,
                cancelAtPeriodEnd: Boolean(c.cancel_at_period_end),
                razorpaySubscriptionId: String(c.razorpay_subscription_id || ''),
                razorpayCustomerId: String(c.razorpay_customer_id || ''),
                lastWebhookAt: c.last_webhook_at || null,
                razorpayConfigured: isRazorpayConfigured(),
            },
            cafePaymentConfig: {
                upiConfigured: Boolean(c.upi_id),
                upiId: String(c.upi_id || ''),
                upiPayeeName: String(c.upi_payee_name || ''),
                gstEnabled: Boolean(c.gst_enabled),
                gstin: String(c.gstin || ''),
                gstRate: Number(c.gst_rate || 5),
            },
            customerPaymentSummary: {
                paidOrders: Number(sum.paid_orders || 0),
                claimedOrders: Number(sum.claimed_orders || 0),
                pendingOrders: Number(sum.pending_orders || 0),
                failedOrders: Number(sum.failed_orders || 0),
                totalPaidPaise: Number(sum.total_paid_paise || 0),
                upiPaidPaise: Number(sum.upi_paid_paise || 0),
                counterPaidPaise: Number(sum.counter_paid_paise || 0),
                paidOrders30d: Number(sum.paid_orders_30d || 0),
                totalPaidPaise30d: Number(sum.total_paid_paise_30d || 0),
            },
            billingEvents: billingEventRows.map((b) => ({
                id: String(b.id),
                providerEventId: String(b.provider_event_id),
                eventType: String(b.event_type),
                eventCreatedAt: b.event_created_at || null,
                processedAt: b.processed_at || null,
            })),
            recentPayments: recentOrderRows.map((o) => ({
                id: String(o.id),
                tableNumber: String(o.table_number || o.table_id || ''),
                amountPaise: Math.round(Number(o.total_amount || 0) * 100),
                paymentMethod: String(o.payment_method || 'counter'),
                paymentStatus: String(o.payment_status || 'pending'),
                paymentUtr: o.payment_utr ? String(o.payment_utr) : null,
                paymentReference: String(o.payment_reference || ''),
                gstInvoiceNumber: String(o.gst_invoice_number || ''),
                paymentClaimedAt: o.payment_claimed_at || null,
                paymentVerifiedAt: o.payment_verified_at || null,
                createdAt: o.created_at,
            })),
            upiSettingsAudit: upiAuditRows.map((u) => ({
                id: String(u.id),
                oldUpiId: String(u.old_upi_id || ''),
                newUpiId: String(u.new_upi_id || ''),
                newPayeeName: String(u.new_payee_name || ''),
                success: Boolean(u.success),
                reason: String(u.reason || ''),
                createdAt: u.created_at,
            })),
            paymentAuditLogs: paymentAuditRows.map((p) => ({
                id: String(p.id),
                orderId: String(p.order_id),
                action: String(p.action),
                actor: String(p.actor),
                details: String(p.details || ''),
                createdAt: p.created_at,
            })),
        });
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/cafes/[slug]/payments', message: 'Platform cafe payments error' });
        return NextResponse.json({ message: 'Failed to load cafe payment details' }, { status: 500 });
    }
}
