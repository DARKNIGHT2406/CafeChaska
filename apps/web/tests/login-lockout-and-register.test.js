import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockDbState, createMockSql, seedTestCafe, buildRealDbModuleExports } from './helpers/mockDb.js';

let dbState;
let mockSql;

vi.mock('@/lib/db', () => buildRealDbModuleExports(() => mockSql));

const { POST: login } = await import('@/app/api/auth/login/route.js');
const { POST: register } = await import('@/app/api/auth/register/route.js');

function makeLoginReq(cafeId, password, ip = '198.51.100.1') {
    return new Request('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'x-forwarded-for': ip,
        },
        body: JSON.stringify({ cafeId, password }),
    });
}

describe('2.2 Login lockout isolation, uniform auth errors & register validation', () => {
    beforeEach(() => {
        dbState = createMockDbState();
        mockSql = createMockSql(dbState);
        seedTestCafe(dbState, { slug: 'CAFE001', password: 'OwnerStrongPassword123' });
    });

    it('blocks cafe+IP after 10 FAILED attempts without locking out the legitimate owner from another IP', async () => {
        for (let i = 0; i < 10; i++) {
            const bad = await login(makeLoginReq('CAFE001', 'wrong-pass', '198.51.100.10'));
            expect(bad.status).toBe(401);
        }

        // 11th attempt from attacker IP is rate limited
        const blockedAttacker = await login(makeLoginReq('CAFE001', 'wrong-pass', '198.51.100.10'));
        expect(blockedAttacker.status).toBe(429);

        // Owner logging in from legitimate IP is NOT locked out!
        const ownerRes = await login(makeLoginReq('CAFE001', 'OwnerStrongPassword123', '203.0.113.77'));
        expect(ownerRes.status).toBe(200);
    });

    it('counts ONLY failed login attempts (12 valid logins from same IP succeed)', async () => {
        for (let i = 0; i < 12; i++) {
            const res = await login(makeLoginReq('CAFE001', 'OwnerStrongPassword123', '198.51.100.20'));
            expect(res.status).toBe(200);
        }
    });

    it('enforces IP-wide limit of 40 failed attempts across different cafes', async () => {
        for (let c = 0; c < 5; c++) {
            seedTestCafe(dbState, { slug: `CAFE_IP_${c}`, password: 'SomePassword123' });
        }
        // 8 failed attempts on each of 5 cafes = 40 total fails on one IP (none hit the per-cafe+IP limit of 10)
        for (let i = 0; i < 40; i++) {
            const slug = `CAFE_IP_${i % 5}`;
            const res = await login(makeLoginReq(slug, 'wrong-pass', '198.51.100.30'));
            expect(res.status).toBe(401);
        }
        const blocked = await login(makeLoginReq('CAFE_IP_0', 'wrong-pass', '198.51.100.30'));
        expect(blocked.status).toBe(429);
    }, 15000);

    it('returns identical 401 status and message for unknown cafe vs wrong password', async () => {
        const unknownRes = await login(makeLoginReq('NONEXISTENT99', 'some-password', '198.51.100.40'));
        const wrongPwRes = await login(makeLoginReq('CAFE001', 'some-password', '198.51.100.41'));

        expect(unknownRes.status).toBe(401);
        expect(wrongPwRes.status).toBe(401);
        expect(await unknownRes.json()).toEqual(await wrongPwRes.json());
    });

    it('validates register slug format ^[A-Za-z0-9-]{3,40}$ and uses persistent rate_limits table', async () => {
        const badSlugs = ['ab', 'bad_slug', 'no space', '../admin', 'A'.repeat(41)];
        for (const slug of badSlugs) {
            const res = await register(
                new Request('http://localhost:3000/api/auth/register', {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        'x-registration-secret': process.env.REGISTRATION_SECRET,
                        'x-forwarded-for': '198.51.100.55',
                    },
                    body: JSON.stringify({
                        name: 'Bad Slug Cafe',
                        slug,
                        password: 'StrongUniquePassphrase99',
                    }),
                })
            );
            expect(res.status).toBe(400);
        }

        const goodRes = await register(
            new Request('http://localhost:3000/api/auth/register', {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-registration-secret': process.env.REGISTRATION_SECRET,
                    'x-forwarded-for': '198.51.100.56',
                },
                body: JSON.stringify({
                    name: 'Good Cafe',
                    slug: 'CAFE-GOOD-01',
                    password: 'StrongUniquePassphrase99',
                }),
            })
        );
        expect(goodRes.status).toBe(201);
        // Persistent rate limit entry recorded in Postgres rate_limits table
        const registerRateKey = Array.from(dbState.rateLimits.keys()).find((k) => k.startsWith('register:'));
        expect(registerRateKey).toBeTruthy();
    });

    it('adds progressive delay on distributed guessing across IPs without returning 429', async () => {
        for (let i = 0; i < 5; i++) {
            const bad = await login(makeLoginReq('CAFE001', 'wrong-pass', `203.0.114.${i + 1}`));
            expect(bad.status).toBe(401);
        }

        const start = Date.now();
        const sixthRes = await login(makeLoginReq('CAFE001', 'wrong-pass', '203.0.114.99'));
        const elapsedMs = Date.now() - start;
        expect(sixthRes.status).toBe(401);
        expect(elapsedMs).toBeGreaterThanOrEqual(150);

        // Legitimate owner still succeeds from fresh IP
        const ownerRes = await login(makeLoginReq('CAFE001', 'OwnerStrongPassword123', '203.0.114.200'));
        expect(ownerRes.status).toBe(200);
    });
});
