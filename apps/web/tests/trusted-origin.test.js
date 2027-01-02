import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { describe, it, expect, vi } from 'vitest';
import { createInMemoryPostgres } from './helpers/pgliteAdapter.js';
import { splitSqlStatements } from '../scripts/migrate.mjs';

let activeSql;

vi.mock('@/lib/db', async () => {
    const actual = await vi.importActual('@/lib/db');
    return {
        ...actual,
        getSql: () => activeSql,
        ensureSchema: async () => undefined,
    };
});

const { resolveTrustedFrontendOrigin } = await import('@/lib/trustedOrigin');
const { verifySameOrigin } = await import('@/lib/serverAuth');
const { setEmailProviderForTests } = await import('@/lib/emailProvider');
const { POST: forgotPasswordRoute } = await import('@/app/api/auth/forgot-password/route.js');

describe('P1-10: Trusted frontend origin resolution (Host/X-Forwarded-Host poisoning prevention)', () => {
    it('prefers validated FRONTEND_URL and ignores spoofed Host / X-Forwarded-Host headers', () => {
        const req = new Request('http://evil.vercel.app/api/tables/CAFE001', {
            headers: {
                'x-forwarded-host': 'evil.vercel.app',
                host: '192.168.1.5',
                'x-forwarded-proto': 'http',
            },
        });
        expect(
            resolveTrustedFrontendOrigin(req, {
                env: { NODE_ENV: 'production', FRONTEND_URL: 'https://cafechaska.com/some-path' },
            })
        ).toBe('https://cafechaska.com');
    });

    it('in production with unset FRONTEND_URL rejects wildcard *.vercel.app, RFC1918, and localhost headers, while allowing exact Vercel host', () => {
        const evilReq = new Request('https://evil.vercel.app/api/auth/forgot-password', {
            headers: { 'x-forwarded-host': 'evil.vercel.app', host: 'evil.vercel.app' },
        });
        expect(
            resolveTrustedFrontendOrigin(evilReq, {
                env: {
                    NODE_ENV: 'production',
                    VERCEL_PROJECT_PRODUCTION_URL: 'cafe-chaska-nine.vercel.app',
                },
            })
        ).toBe('https://cafe-chaska-nine.vercel.app');

        const rfcReq = new Request('http://192.168.1.5:3000/api/tables/CAFE001', {
            headers: { host: '192.168.1.5:3000' },
        });
        expect(
            resolveTrustedFrontendOrigin(rfcReq, {
                env: {
                    NODE_ENV: 'production',
                    VERCEL_URL: 'preview-123-cafechaska.vercel.app',
                },
            })
        ).toBe('https://preview-123-cafechaska.vercel.app');

        const exactReq = new Request('https://preview-123-cafechaska.vercel.app/api/tables/CAFE001', {
            headers: { 'x-forwarded-host': 'preview-123-cafechaska.vercel.app' },
        });
        expect(
            resolveTrustedFrontendOrigin(exactReq, {
                env: {
                    NODE_ENV: 'production',
                    VERCEL_PROJECT_PRODUCTION_URL: 'cafe-chaska-nine.vercel.app',
                    VERCEL_URL: 'preview-123-cafechaska.vercel.app',
                },
            })
        ).toBe('https://preview-123-cafechaska.vercel.app');
    });

    it('allows strict loopback only when NODE_ENV !== production and rejects arbitrary hosts even in dev/test', () => {
        const loopbackReq = new Request('http://localhost:3000/api/tables/CAFE001', {
            headers: { host: 'localhost:3000' },
        });
        expect(resolveTrustedFrontendOrigin(loopbackReq, { env: { NODE_ENV: 'test' } })).toBe('http://localhost:3000');
        expect(resolveTrustedFrontendOrigin(loopbackReq, { env: { NODE_ENV: 'production' } })).toBe(
            'https://cafe-chaska-nine.vercel.app'
        );

        const spoofedDevReq = new Request('http://192.168.1.5/api/auth/forgot-password', {
            headers: { 'x-forwarded-host': 'evil.vercel.app', host: '192.168.1.5' },
        });
        expect(resolveTrustedFrontendOrigin(spoofedDevReq, { env: { NODE_ENV: 'test' } })).toBe('http://localhost:3000');
    });

    it('prevents X-Forwarded-Host poisoning in POST /api/auth/forgot-password emails', async () => {
        const { pg, sql } = await createInMemoryPostgres();
        activeSql = sql;
        const sentEmails = [];
        setEmailProviderForTests(async (msg) => {
            sentEmails.push(msg);
            return { ok: true, provider: 'fake', status: 'sent', messageId: 'm1' };
        });

        try {
            const migrationsDir = path.resolve(process.cwd(), 'migrations');
            for (const f of ['001_schema_and_indexes.sql', '003_cafe_users_and_roles.sql', '004_owner_contact_and_reset_tokens.sql']) {
                for (const stmt of splitSqlStatements(fs.readFileSync(path.join(migrationsDir, f), 'utf8'))) {
                    await sql.query(stmt);
                }
            }
            const hash = bcrypt.hashSync('OriginOwnerPass123!', 4);
            await sql`INSERT INTO cafes (id, slug, name, password, owner_email, owner_email_verified_at) VALUES ('c-orig', 'ORIGCAFE', 'Orig Cafe', ${hash}, 'orig@cafe.test', NOW())`;
            await sql`INSERT INTO cafe_users (id, cafe_id, name, username, email, email_verified_at, password_hash, role, is_active) VALUES ('u-orig', 'ORIGCAFE', 'Owner', 'owner', 'orig@cafe.test', NOW(), ${hash}, 'owner', true)`;

            const prevFrontend = process.env.FRONTEND_URL;
            delete process.env.FRONTEND_URL;
            try {
                const res = await forgotPasswordRoute(
                    new Request('http://evil.vercel.app/api/auth/forgot-password', {
                        method: 'POST',
                        headers: {
                            'content-type': 'application/json',
                            'x-forwarded-host': 'evil.vercel.app',
                            host: 'evil.vercel.app',
                            'x-forwarded-for': '198.51.108.1',
                        },
                        body: JSON.stringify({ cafeId: 'ORIGCAFE', email: 'orig@cafe.test' }),
                    })
                );
                expect(res.status).toBe(200);
                expect(sentEmails).toHaveLength(1);
                expect(sentEmails[0].text).not.toContain('evil.vercel.app');
                expect(sentEmails[0].text).toContain('http://localhost:3000/reset-password?token=');
            } finally {
                if (prevFrontend !== undefined) process.env.FRONTEND_URL = prevFrontend;
            }
        } finally {
            setEmailProviderForTests(null);
            await pg.close();
        }
    }, 30000);

    it('verifySameOrigin ignores spoofed Host headers in production when FRONTEND_URL is unset', () => {
        const prevEnv = {
            NODE_ENV: process.env.NODE_ENV,
            FRONTEND_URL: process.env.FRONTEND_URL,
            VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_PROJECT_PRODUCTION_URL,
            VERCEL_URL: process.env.VERCEL_URL,
        };
        try {
            process.env.NODE_ENV = 'production';
            delete process.env.FRONTEND_URL;
            process.env.VERCEL_PROJECT_PRODUCTION_URL = 'cafe-chaska-nine.vercel.app';
            delete process.env.VERCEL_URL;

            const spoofedReq = new Request('https://evil.example.com/api/cafe/settings', {
                method: 'PATCH',
                headers: {
                    origin: 'https://evil.example.com',
                    host: 'evil.example.com',
                    'x-forwarded-host': 'evil.example.com',
                },
            });
            expect(verifySameOrigin(spoofedReq)?.status).toBe(403);

            const validReq = new Request('https://cafe-chaska-nine.vercel.app/api/cafe/settings', {
                method: 'PATCH',
                headers: {
                    origin: 'https://cafe-chaska-nine.vercel.app',
                    host: 'cafe-chaska-nine.vercel.app',
                },
            });
            expect(verifySameOrigin(validReq)).toBeNull();
        } finally {
            for (const [k, v] of Object.entries(prevEnv)) {
                if (v === undefined) delete process.env[k];
                else process.env[k] = v;
            }
        }
    });
});
