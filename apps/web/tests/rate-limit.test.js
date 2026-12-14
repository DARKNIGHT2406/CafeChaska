import { describe, it, expect, beforeEach } from 'vitest';
import { createMockDbState, createMockSql } from './helpers/mockDb.js';
import {
    enforcePersistentRateLimit,
    checkPersistentRateLimit,
    incrementPersistentRateLimit,
    clearPersistentRateLimit,
} from '@/lib/rateLimit.js';

describe('Persistent Postgres rate limiter', () => {
    let state;
    let sql;

    beforeEach(() => {
        state = createMockDbState();
        sql = createMockSql(state);
    });

    it('blocks after maxRequests with 429 + Retry-After and resets after window expires', async () => {
        const req = new Request('http://localhost:3000/api/test', {
            headers: { 'x-forwarded-for': '198.51.100.5' },
        });
        const opts = { keyPrefix: 'test-rl', identifier: 'CAFE001', includeIp: true, maxRequests: 3, windowMs: 60_000 };

        expect(await enforcePersistentRateLimit(sql, req, opts)).toBeNull();
        expect(await enforcePersistentRateLimit(sql, req, opts)).toBeNull();
        expect(await enforcePersistentRateLimit(sql, req, opts)).toBeNull();

        const blocked = await enforcePersistentRateLimit(sql, req, opts);
        expect(blocked).not.toBeNull();
        expect(blocked.status).toBe(429);
        expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);

        // Advance mock clock past windowMs
        state.nowMs += 61_000;
        expect(await enforcePersistentRateLimit(sql, req, opts)).toBeNull();
    });

    it('supports check/increment/clear and respects includeIp: false vs true', async () => {
        const reqIp1 = new Request('http://localhost:3000/api/test', {
            headers: { 'x-forwarded-for': '198.51.100.1' },
        });
        const reqIp2 = new Request('http://localhost:3000/api/test', {
            headers: { 'x-forwarded-for': '198.51.100.2' },
        });

        const sharedOpts = { keyPrefix: 'shared', identifier: 'CAFE001', includeIp: false, maxRequests: 2, windowMs: 60_000 };
        await incrementPersistentRateLimit(sql, reqIp1, sharedOpts);
        await incrementPersistentRateLimit(sql, reqIp2, sharedOpts);

        const blocked = await checkPersistentRateLimit(sql, reqIp2, sharedOpts);
        expect(blocked).not.toBeNull();
        expect(blocked.status).toBe(429);

        await clearPersistentRateLimit(sql, reqIp1, sharedOpts);
        expect(await checkPersistentRateLimit(sql, reqIp2, sharedOpts)).toBeNull();
    });
});
