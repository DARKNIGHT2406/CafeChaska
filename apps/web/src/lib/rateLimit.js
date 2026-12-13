import { NextResponse } from 'next/server';

const buckets = new Map();
const MAX_BUCKETS = 5000;

export function getClientIp(request) {
    const forwarded = request?.headers?.get?.('x-forwarded-for');
    if (forwarded) {
        return forwarded.split(',')[0].trim() || 'unknown';
    }
    return request?.headers?.get?.('x-real-ip')?.trim() || 'unknown';
}

function pruneExpired(now) {
    if (buckets.size < MAX_BUCKETS) return;
    for (const [k, entry] of buckets.entries()) {
        if (entry.resetAt <= now) {
            buckets.delete(k);
        }
    }
}

/**
 * In-memory per-instance rate limiter.
 * Returns a 429 NextResponse if exceeded, or null when allowed.
 */
export function enforceRateLimit(request, { keyPrefix, identifier = '', maxRequests = 20, windowMs = 60_000 }) {
    const now = Date.now();
    pruneExpired(now);

    const ip = getClientIp(request);
    const key = `${keyPrefix}:${ip}:${String(identifier || '').slice(0, 80)}`;
    const existing = buckets.get(key);

    if (!existing || existing.resetAt <= now) {
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return null;
    }

    if (existing.count >= maxRequests) {
        const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
        return NextResponse.json(
            { message: 'Too many requests. Please try again later.' },
            {
                status: 429,
                headers: { 'Retry-After': String(retryAfterSec) },
            }
        );
    }

    existing.count += 1;
    return null;
}
