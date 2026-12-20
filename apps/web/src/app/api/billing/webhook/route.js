import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { getGraceDays } from '@/lib/billing';
import { verifyRazorpayWebhookSignature } from '@/lib/razorpay';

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

        // Atomic idempotency check: process each provider event at most once
        const insertedEvent = await sql`
            INSERT INTO billing_events (id, provider_event_id, event_type, cafe_slug, event_created_at)
            VALUES (${crypto.randomUUID()}, ${eventId}, ${eventName || 'unknown'}, ${noteSlug}, ${eventCreatedIso})
            ON CONFLICT (provider_event_id) DO NOTHING
            RETURNING id
        `;
        if (insertedEvent.length === 0) {
            return NextResponse.json({ ok: true, deduplicated: true });
        }

        if (!nextStatus || (!rzpSubId && !noteSlug)) {
            return NextResponse.json({ ok: true, ignored: true });
        }

        const existingRows = rzpSubId
            ? await sql`
                SELECT id, cafe_slug, plan_code, status, last_webhook_at
                FROM subscriptions
                WHERE razorpay_subscription_id = ${rzpSubId} OR (${noteSlug !== ''} AND cafe_slug = ${noteSlug})
                LIMIT 1
            `
            : await sql`
                SELECT id, cafe_slug, plan_code, status, last_webhook_at
                FROM subscriptions
                WHERE cafe_slug = ${noteSlug}
                LIMIT 1
            `;

        if (existingRows.length === 0) {
            return NextResponse.json({ ok: true, unmatched: true });
        }

        const targetSub = existingRows[0];
        if (targetSub.plan_code === 'legacy') {
            return NextResponse.json({ ok: true, grandfathered: true });
        }

        // Ignore out-of-order stale events older than the last applied webhook timestamp
        if (targetSub.last_webhook_at && new Date(eventCreatedIso).getTime() < new Date(targetSub.last_webhook_at).getTime()) {
            await recordCafeAudit(sql, {
                cafeSlug: targetSub.cafe_slug,
                action: 'subscription_webhook_ignored_stale',
                targetType: 'subscription',
                targetId: targetSub.id,
                details: `event=${eventName}`,
            });
            return NextResponse.json({ ok: true, outOfOrderIgnored: true });
        }

        const periodEndIso = subEntity?.current_end
            ? new Date(Number(subEntity.current_end) * 1000).toISOString()
            : null;
        const graceDays = getGraceDays();

        await sql`
            UPDATE subscriptions
            SET
                status = ${nextStatus},
                current_period_end = COALESCE(${periodEndIso}, current_period_end),
                grace_ends_at = CASE
                    WHEN ${nextStatus === 'past_due'} THEN COALESCE(grace_ends_at, NOW() + (${graceDays} * INTERVAL '1 day'))
                    WHEN ${nextStatus === 'active'} THEN NULL
                    ELSE grace_ends_at
                END,
                razorpay_subscription_id = CASE WHEN ${rzpSubId !== ''} THEN ${rzpSubId} ELSE razorpay_subscription_id END,
                razorpay_customer_id = CASE WHEN ${rzpCustomerId !== ''} THEN ${rzpCustomerId} ELSE razorpay_customer_id END,
                last_webhook_at = ${eventCreatedIso},
                updated_at = NOW()
            WHERE id = ${targetSub.id}
        `;

        await recordCafeAudit(sql, {
            cafeSlug: targetSub.cafe_slug,
            action: `subscription_${nextStatus}`,
            targetType: 'subscription',
            targetId: targetSub.id,
            details: `event=${eventName}`,
        });

        return NextResponse.json({ ok: true, status: nextStatus });
    } catch (err) {
        console.error('Billing webhook error:', err?.code || 'unknown');
        return NextResponse.json({ message: 'Webhook processing failed' }, { status: 500 });
    }
}
