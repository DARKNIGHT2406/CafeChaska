import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockDbState, createMockSql, buildRealDbModuleExports } from './helpers/mockDb.js';

let dbState;
let mockSql;

vi.mock('@/lib/db', () => buildRealDbModuleExports(() => mockSql));

const { POST: registerCafe } = await import('@/app/api/auth/register/route.js');

describe('2.1 Default password prevention', () => {
    beforeEach(() => {
        dbState = createMockDbState();
        mockSql = createMockSql(dbState);
    });

    it('rejects cafe registration if password equals or contains the cafe slug', async () => {
        const resExact = await registerCafe(
            new Request('http://localhost:3000/api/auth/register', {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-registration-secret': process.env.REGISTRATION_SECRET,
                    'x-forwarded-for': '203.0.113.50',
                },
                body: JSON.stringify({
                    name: 'Test Cafe',
                    slug: 'CAFE-LONG-SLUG',
                    password: 'CAFE-LONG-SLUG',
                }),
            })
        );
        expect(resExact.status).toBe(400);
        expect(dbState.cafes).toHaveLength(0);

        const resCaseInsensitive = await registerCafe(
            new Request('http://localhost:3000/api/auth/register', {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-registration-secret': process.env.REGISTRATION_SECRET,
                    'x-forwarded-for': '203.0.113.51',
                },
                body: JSON.stringify({
                    name: 'Test Cafe',
                    slug: 'CAFE099',
                    password: 'my-cafe099-passphrase',
                }),
            })
        );
        expect(resCaseInsensitive.status).toBe(400);
        expect(dbState.cafes).toHaveLength(0);
    });
});
