import crypto from 'node:crypto';

export interface RazorpaySubscriptionResult {
    id: string;
    shortUrl: string;
    customerId: string;
    status: string;
}

export interface RazorpayTransport {
    createSubscription(params: {
        planId: string;
        totalCount: number;
        cafeSlug: string;
        planCode: string;
        ownerEmail?: string;
    }): Promise<RazorpaySubscriptionResult>;
    cancelSubscription(subscriptionId: string): Promise<{ status: string }>;
}

let customTransport: RazorpayTransport | null = null;

export function setRazorpayTransportForTests(transport: RazorpayTransport | null): void {
    customTransport = transport;
}

export function verifyRazorpayWebhookSignature(
    rawBody: string,
    signatureHeader: string | null | undefined,
    webhookSecret: string | undefined = process.env.RAZORPAY_WEBHOOK_SECRET
): boolean {
    if (!rawBody || !signatureHeader || !webhookSecret || !webhookSecret.trim()) {
        return false;
    }
    const expectedHex = crypto
        .createHmac('sha256', webhookSecret.trim())
        .update(rawBody, 'utf8')
        .digest('hex');

    const provided = String(signatureHeader).trim().toLowerCase();
    if (provided.length !== expectedHex.length) {
        return false;
    }
    return crypto.timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(expectedHex, 'utf8'));
}

function getRazorpayAuthHeader(): string {
    const keyId = process.env.RAZORPAY_KEY_ID?.trim();
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
    if (!keyId || !keySecret) {
        throw new Error('RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET is not configured');
    }
    return `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;
}

const defaultRazorpayTransport: RazorpayTransport = {
    async createSubscription({ planId, totalCount, cafeSlug, planCode, ownerEmail }) {
        const res = await fetch('https://api.razorpay.com/v1/subscriptions', {
            method: 'POST',
            headers: {
                Authorization: getRazorpayAuthHeader(),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                plan_id: planId,
                total_count: totalCount,
                customer_notify: 1,
                notes: {
                    cafe_slug: cafeSlug,
                    plan_code: planCode,
                    ...(ownerEmail ? { owner_email: ownerEmail } : {}),
                },
            }),
        });
        const data = (await res.json().catch(() => ({}))) as {
            id?: string;
            short_url?: string;
            customer_id?: string;
            status?: string;
            error?: { description?: string };
        };
        if (!res.ok || !data?.id) {
            throw new Error(data?.error?.description || `Razorpay subscription failed (${res.status})`);
        }
        return {
            id: data.id,
            shortUrl: data.short_url || '',
            customerId: data.customer_id || '',
            status: data.status || 'created',
        };
    },
    async cancelSubscription(subscriptionId: string) {
        const res = await fetch(`https://api.razorpay.com/v1/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, {
            method: 'POST',
            headers: {
                Authorization: getRazorpayAuthHeader(),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ cancel_at_cycle_end: 1 }),
        });
        const data = (await res.json().catch(() => ({}))) as { status?: string; error?: { description?: string } };
        if (!res.ok) {
            throw new Error(data?.error?.description || `Razorpay cancel failed (${res.status})`);
        }
        return { status: data.status || 'cancelled' };
    },
};

export function getRazorpayTransport(): RazorpayTransport {
    return customTransport || defaultRazorpayTransport;
}
