import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { ensureSchema, getSql } from '@/lib/db';
import { getGraceDays } from '@/lib/billing';
import { verifyRazorpayWebhookSignature } from '@/lib/razorpay';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const MAX_WEBHOOK_AGE_SEC = 24 * 3600;

function mapRazorpayEventToStatus(eventName) {
    switch (eventName) {
        case 'subscription.activated':
        case 'subscription.charged':
            return 'active';
        case 'subscription.pending':
            return 'past_due';
        case 'subscription.halted':
            return 'suspended';
        case 'subscription.cancelled':
        case 'subscription.completed':
            return 'canceled';
        default:
            return null;
    }
}

export async function POST(request) {
    try {
        const rawBody = await request.text();
        const sig = request.headers.get('x-razorpay-signature');
        if (!verifyRazorpayWebhookSignature(rawBody, sig)) {
            return NextResponse.json({ message: 'Invalid webhook signature' }, { status: 401 });
        }

        let payload;
        try {
            payload = JSON.parse(rawBody);
        } catch {
            return NextResponse.json({ message: 'Invalid JSON payload' }, { status: 400 });
        }

        const eventName = String(payload?.event || '').trim();
        const createdAtSec = Number(payload?.created_at || 0);
        if (createdAtSec > 0) {
            const ageSec = Math.floor(Date.now() / 1000) - createdAtSec;
            if (ageSec > MAX_WEBHOOK_AGE_SEC) {
                return NextResponse.json({ message: 'Stale webhook event rejected' }, { status: 400 });
            }
        }

        const subEntity = payload?.payload?.subscription?.entity || {};
        const rzpSubId = String(subEntity?.id || '').trim();
        const rzpCustomerId = String(subEntity?.customer_id || '').trim();
        const noteSlug = String(subEntity?.notes?.cafe_slug || '').trim();
        const nextStatus = mapRazorpayEventToStatus(eventName);

        const eventId =
            request.headers.get('x-razorpay-event-id')?.trim() ||
            crypto.createHash('sha256').update(rawBody, 'utf8').digest('hex');

        const eventCreatedIso = createdAtSec > 0
            ? new Date(createdAtSec * 1000).toISOString()
            : new Date().toISOString();

        await ensureSchema();
        const sql = getSql();

        const eventRowId = crypto.randomUUID();
        const hasTargetSub = Boolean(nextStatus && (rzpSubId || noteSlug));
        const periodEndIso = subEntity?.current_end
            ? new Date(Number(subEntity.current_end) * 1000).toISOString()
            : null;
        const graceDays = getGraceDays();

        const txResults = await sql.transaction((tx) => [
            tx`
                INSERT INTO billing_events (id, provider_event_id, event_type, cafe_slug, event_created_at)
                VALUES (${eventRowId}, ${eventId}, ${eventName || 'unknown'}, ${noteSlug}, ${eventCreatedIso})
                ON CONFLICT (provider_event_id) DO NOTHING
                RETURNING id
            `,
            tx`
                SELECT id, cafe_slug, plan_code, status, last_webhook_at
                FROM subscriptions
                WHERE ${hasTargetSub} = true
                  AND (
                      (${rzpSubId !== ''} AND razorpay_subscription_id = ${rzpSubId})
                      OR (${noteSlug !== ''} AND cafe_slug = ${noteSlug})
                  )
                ORDER BY CASE WHEN ${rzpSubId !== ''} AND razorpay_subscription_id = ${rzpSubId} THEN 0 ELSE 1 END
                LIMIT 1
            `,
            tx`
                UPDATE subscriptions s
                SET
                    status = ${nextStatus || 'active'},
                    current_period_end = COALESCE(${periodEndIso}::timestamptz, s.current_period_end),
                    grace_ends_at = CASE
                        WHEN ${nextStatus === 'past_due'} THEN COALESCE(s.grace_ends_at, NOW() + (${graceDays} * INTERVAL '1 day'))
                        WHEN ${nextStatus === 'active'} THEN NULL
                        ELSE s.grace_ends_at
                    END,
                    razorpay_subscription_id = CASE WHEN ${rzpSubId !== ''} THEN ${rzpSubId} ELSE s.razorpay_subscription_id END,
                    razorpay_customer_id = CASE WHEN ${rzpCustomerId !== ''} THEN ${rzpCustomerId} ELSE s.razorpay_customer_id END,
                    last_webhook_at = ${eventCreatedIso}::timestamptz,
                    updated_at = NOW()
                WHERE ${hasTargetSub} = true
                  AND EXISTS (SELECT 1 FROM billing_events be WHERE be.id = ${eventRowId})
                  AND (
                      (${rzpSubId !== ''} AND s.razorpay_subscription_id = ${rzpSubId})
                      OR (${noteSlug !== ''} AND s.cafe_slug = ${noteSlug})
                  )
                  AND s.plan_code <> 'legacy'
                  AND (s.last_webhook_at IS NULL OR ${eventCreatedIso}::timestamptz >= s.last_webhook_at)
                RETURNING s.id, s.cafe_slug, s.status
            `,
            tx`
                INSERT INTO cafe_audit_logs (
                    id, cafe_slug, actor_name, actor_role, action, target_type, target_id, details
                )
                SELECT
                    ${crypto.randomUUID()},
                    s.cafe_slug,
                    'razorpay',
                    'webhook',
                    CASE
                        WHEN s.last_webhook_at IS NOT NULL AND ${eventCreatedIso}::timestamptz < s.last_webhook_at THEN 'subscription_webhook_ignored_stale'
                        ELSE ${`subscription_${nextStatus || 'ignored'}`}
                    END,
                    'subscription',
                    s.id,
                    ${`event=${eventName}`}
                FROM subscriptions s
                WHERE ${hasTargetSub} = true
                  AND EXISTS (SELECT 1 FROM billing_events be WHERE be.id = ${eventRowId})
                  AND (
                      (${rzpSubId !== ''} AND s.razorpay_subscription_id = ${rzpSubId})
                      OR (${noteSlug !== ''} AND s.cafe_slug = ${noteSlug})
                  )
                  AND s.plan_code <> 'legacy'
                LIMIT 1
            `,
        ]);

        const insertedEvent = txResults[0] || [];
        if (insertedEvent.length === 0) {
            return NextResponse.json({ ok: true, deduplicated: true });
        }

        if (!hasTargetSub) {
            return NextResponse.json({ ok: true, ignored: true });
        }

        const existingRows = txResults[1] || [];
        if (existingRows.length === 0) {
            return NextResponse.json({ ok: true, unmatched: true });
        }

        const targetSub = existingRows[0];
        if (targetSub.plan_code === 'legacy') {
            return NextResponse.json({ ok: true, grandfathered: true });
        }

        const updatedRows = txResults[2] || [];
        if (updatedRows.length === 0) {
            return NextResponse.json({ ok: true, outOfOrderIgnored: true });
        }

        return NextResponse.json({ ok: true, status: updatedRows[0].status || nextStatus });
    } catch (err) {
        captureServerError({ err, route: '/api/billing/webhook', message: 'Billing webhook error' });
        return NextResponse.json({ message: 'Webhook processing failed' }, { status: 500 });
    }
}
