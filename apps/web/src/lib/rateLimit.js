import { NextResponse } from 'next/server';

const buckets = new Map();
const MAX_BUCKETS = 5000;

export function getClientIp(request) {
    const vercelForwarded = request?.headers?.get?.('x-vercel-forwarded-for');
    if (vercelForwarded) {
        return vercelForwarded.split(',')[0].trim() || 'unknown';
    }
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

function buildRateLimitKey(request, { keyPrefix, identifier = '', includeIp = true }) {
    const cleanId = String(identifier || '').slice(0, 80);
    if (!includeIp) {
        return `${keyPrefix}:${cleanId}`;
    }
    const ip = getClientIp(request);
    return `${keyPrefix}:${ip}:${cleanId}`;
}

function buildRateLimitResponse(retryAfterSec, fallbackSeconds) {
    return NextResponse.json(
        { message: 'Too many requests. Please try again later.' },
        {
            status: 429,
            headers: { 'Retry-After': String(retryAfterSec || fallbackSeconds) },
        }
    );
}

/**
 * Persistent Postgres-backed rate limiter shared across all serverless instances.
 */
export async function enforcePersistentRateLimit(
    sql,
    request,
    { keyPrefix, identifier = '', includeIp = true, maxRequests = 15, windowMs = 15 * 60_000 }
) {
    const key = buildRateLimitKey(request, { keyPrefix, identifier, includeIp });
    const windowSeconds = Math.max(1, Math.ceil(windowMs / 1000));

    if (Math.random() < 0.05) {
        sql`DELETE FROM rate_limits WHERE reset_at <= NOW()`.catch(() => {});
    }

    const rows = await sql`
        INSERT INTO rate_limits (key, count, reset_at)
        VALUES (${key}, 1, NOW() + (${windowSeconds} * INTERVAL '1 second'))
        ON CONFLICT (key) DO UPDATE SET
            count = CASE
                WHEN rate_limits.reset_at <= NOW() THEN 1
                ELSE rate_limits.count + 1
            END,
            reset_at = CASE
                WHEN rate_limits.reset_at <= NOW() THEN NOW() + (${windowSeconds} * INTERVAL '1 second')
                ELSE rate_limits.reset_at
            END
        RETURNING count, GREATEST(1, CEIL(EXTRACT(EPOCH FROM (reset_at - NOW()))))::int AS retry_after_sec
    `;

    const row = rows[0];
    if (row && Number(row.count) > maxRequests) {
        return buildRateLimitResponse(row.retry_after_sec, windowSeconds);
    }

    return null;
}

export async function checkPersistentRateLimit(
    sql,
    request,
    { keyPrefix, identifier = '', includeIp = true, maxRequests = 5, windowMs = 15 * 60_000 }
) {
    const key = buildRateLimitKey(request, { keyPrefix, identifier, includeIp });
    const windowSeconds = Math.max(1, Math.ceil(windowMs / 1000));

    const rows = await sql`
        SELECT count, GREATEST(1, CEIL(EXTRACT(EPOCH FROM (reset_at - NOW()))))::int AS retry_after_sec
        FROM rate_limits
        WHERE key = ${key} AND reset_at > NOW()
        LIMIT 1
    `;
    const row = rows[0];
    if (row && Number(row.count) >= maxRequests) {
        return buildRateLimitResponse(row.retry_after_sec, windowSeconds);
    }
    return null;
}

export async function incrementPersistentRateLimit(
    sql,
    request,
    { keyPrefix, identifier = '', includeIp = true, windowMs = 15 * 60_000 }
) {
    const key = buildRateLimitKey(request, { keyPrefix, identifier, includeIp });
    const windowSeconds = Math.max(1, Math.ceil(windowMs / 1000));

    await sql`
        INSERT INTO rate_limits (key, count, reset_at)
        VALUES (${key}, 1, NOW() + (${windowSeconds} * INTERVAL '1 second'))
        ON CONFLICT (key) DO UPDATE SET
            count = CASE
                WHEN rate_limits.reset_at <= NOW() THEN 1
                ELSE rate_limits.count + 1
            END,
            reset_at = CASE
                WHEN rate_limits.reset_at <= NOW() THEN NOW() + (${windowSeconds} * INTERVAL '1 second')
                ELSE rate_limits.reset_at
            END
    `;
}

export async function clearPersistentRateLimit(sql, request, { keyPrefix, identifier = '', includeIp = true }) {
    const key = buildRateLimitKey(request, { keyPrefix, identifier, includeIp });
    await sql`DELETE FROM rate_limits WHERE key = ${key}`.catch(() => {});
}

export async function getPersistentRateLimitCount(sql, request, { keyPrefix, identifier = '', includeIp = true }) {
    const key = buildRateLimitKey(request, { keyPrefix, identifier, includeIp });
    const rows = await sql`
        SELECT count
        FROM rate_limits
        WHERE key = ${key} AND reset_at > NOW()
        LIMIT 1
    `;
    return rows[0] ? Number(rows[0].count) || 0 : 0;
}
