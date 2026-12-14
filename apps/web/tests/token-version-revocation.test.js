import { describe, it, expect, beforeEach, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { createMockDbState, createMockSql, seedTestCafe, buildRealDbModuleExports } from './helpers/mockDb.js';

let dbState;
let mockSql;

vi.mock('@/lib/db', () => buildRealDbModuleExports(() => mockSql));

const { requireCafeAdmin, signCafeToken, getJwtSecret } = await import('@/lib/serverAuth.js');
const { PATCH: changePassword } = await import('@/app/api/cafe/password/route.js');

describe('token_version revocation and fail-closed admin auth', () => {
    let cafe;
    let tokenV1;

    beforeEach(() => {
        dbState = createMockDbState();
        mockSql = createMockSql(dbState);
        cafe = seedTestCafe(dbState, { slug: 'CAFE001', password: 'OldPassphrase123', tokenVersion: 1 });
        tokenV1 = signCafeToken(cafe);
    });

    it('revokes prior sessions when password changes and issues a fresh incremented token', async () => {
        const legacyTokenNoVersion = jwt.sign({ cafe: { id: cafe.id, slug: cafe.slug } }, getJwtSecret(), { expiresIn: '1d' });

        // Both v1 and legacy token work initially
        expect((await requireCafeAdmin(new Request('http://localhost:3000', { headers: { cookie: `token=${tokenV1}` } }))).cafe.slug).toBe('CAFE001');
        expect((await requireCafeAdmin(new Request('http://localhost:3000', { headers: { cookie: `token=${legacyTokenNoVersion}` } }))).cafe.slug).toBe('CAFE001');

        const changeRes = await changePassword(
            new Request('http://localhost:3000/api/cafe/password', {
                method: 'PATCH',
                headers: {
                    origin: 'http://localhost:3000',
                    cookie: `token=${tokenV1}`,
                    'content-type': 'application/json',
                    'x-forwarded-for': '198.51.100.77',
                },
                body: JSON.stringify({
                    currentPassword: 'OldPassphrase123',
                    newPassword: 'correct horse battery new pass',
                }),
            })
        );
        expect(changeRes.status).toBe(200);
        expect(dbState.cafes[0].token_version).toBe(2);
        expect(bcrypt.compareSync('correct horse battery new pass', dbState.cafes[0].password)).toBe(true);

        // Old token v1 and legacy token without version are now rejected (401)
        const oldCheck = await requireCafeAdmin(new Request('http://localhost:3000', { headers: { cookie: `token=${tokenV1}` } }));
        expect(oldCheck.errorResponse?.status).toBe(401);

        const legacyCheck = await requireCafeAdmin(new Request('http://localhost:3000', { headers: { cookie: `token=${legacyTokenNoVersion}` } }));
        expect(legacyCheck.errorResponse?.status).toBe(401);

        // Fresh cookie from response works
        const setCookie = changeRes.headers.get('set-cookie') || '';
        const match = setCookie.match(/token=([^;]+)/);
        expect(match).not.toBeNull();
        const freshCheck = await requireCafeAdmin(new Request('http://localhost:3000', { headers: { cookie: `token=${match[1]}` } }));
        expect(freshCheck.errorResponse).toBeUndefined();
        expect(freshCheck.cafe.tokenVersion).toBe(2);
    });

    it('fails closed with 503 if database token_version lookup throws', async () => {
        dbState.failNextQuery = true;
        const res = await requireCafeAdmin(new Request('http://localhost:3000', { headers: { cookie: `token=${tokenV1}` } }));
        expect(res.errorResponse?.status).toBe(503);
    });
});
