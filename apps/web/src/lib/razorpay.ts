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
        cafeId?: string;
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

export class RazorpayGatewayError extends Error {
    status: number;
    code: string;

    constructor(message: string, { status = 502, code = 'RAZORPAY_ERROR' }: { status?: number; code?: string } = {}) {
        super(message);
        this.name = 'RazorpayGatewayError';
        this.status = status;
        this.code = code;
    }
}

export function isRazorpayConfigured(): boolean {
    const keyId = process.env.RAZORPAY_KEY_ID?.trim();
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
    return Boolean(keyId && keySecret);
}

export function resolveRazorpayPlanId(planCode: string, dbPlanId?: string | null): string {
    const trimmedDb = String(dbPlanId || '').trim();
    if (trimmedDb) return trimmedDb;
    const cleanCode = String(planCode || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    if (!cleanCode) return '';
    return String(process.env[`RAZORPAY_PLAN_ID_${cleanCode}`] || '').trim();
}

function getRazorpayAuthHeader(): string {
    const keyId = process.env.RAZORPAY_KEY_ID?.trim();
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
    if (!keyId || !keySecret) {
        throw new RazorpayGatewayError(
            'Razorpay gateway credentials are not configured on the server',
            { status: 503, code: 'RAZORPAY_NOT_CONFIGURED' }
        );
    }
    return `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;
}

const defaultRazorpayTransport: RazorpayTransport = {
    async createSubscription({ planId, totalCount, cafeId, cafeSlug, planCode, ownerEmail }) {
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
                    ...(cafeId ? { cafe_id: cafeId } : {}),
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
            throw new RazorpayGatewayError(
                data?.error?.description || `Razorpay subscription failed (${res.status})`,
                { status: 502, code: 'RAZORPAY_UPSTREAM_ERROR' }
            );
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
            throw new RazorpayGatewayError(
                data?.error?.description || `Razorpay cancel failed (${res.status})`,
                { status: 502, code: 'RAZORPAY_UPSTREAM_ERROR' }
            );
        }
        return { status: data.status || 'cancelled' };
    },
};

export function getRazorpayTransport(): RazorpayTransport {
    return customTransport || defaultRazorpayTransport;
}
