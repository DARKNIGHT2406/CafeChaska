import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { evaluateEntitlement } from '@/lib/billing';
import { signCafeToken } from '@/lib/serverAuth';
import { signPlatformToken } from '@/lib/platformAuth';
import { deriveDailyOrderCode } from '@/lib/orderCode';
import { LEGAL_CONFIG } from '@/lib/legalConfig';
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

const { loadAuthenticatedCafeSession } = await import('@/lib/cafeSession');
const { assignGstInvoiceNumberIfEnabled } = await import('@/lib/gstInvoice');
const { GET: meRoute } = await import('@/app/api/auth/me/route.js');
const { GET: settingsRoute } = await import('@/app/api/cafe/settings/route.js');
const { GET: cafeByIdRoute } = await import('@/app/api/cafe/[cafeId]/route.js');
const { POST: requestCodeRoute } = await import('@/app/api/cafe/contact/request-code/route.js');
const { POST: superActionRoute } = await import('@/app/api/superadmin/cafes/[slug]/action/route.js');

const migrationsDir = path.resolve(process.cwd(), 'migrations');

function makeReq(url, { method = 'GET', token, platformToken, body } = {}) {
    const headers = new Headers({
        origin: 'http://localhost:3000',
        'x-forwarded-for': '198.51.100.77',
    });
    if (token) headers.set('cookie', `token=${token}`);
    if (platformToken) headers.set('cookie', `platform_token=${platformToken}`);
    if (body !== undefined) headers.set('content-type', 'application/json');
    return new Request(url, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
}

describe('Deep website audit fixes (PGlite)', () => {
    let pg;
    let ownerToken;
    let adminCookie;

    beforeAll(async () => {
        process.env.PLATFORM_JWT_SECRET = 'platform-test-secret-at-least-32-chars';
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        const files = fs
            .readdirSync(migrationsDir)
            .filter((f) => f.endsWith('.sql') && !f.includes('foreign_keys'))
            .sort();
        for (const file of files) {
            const sqlText = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
            for (const stmt of splitSqlStatements(sqlText)) {
                await activeSql.query(stmt);
            }
        }

        const hash = bcrypt.hashSync('DeepAuditPass!2026', 4);
        await activeSql`
            INSERT INTO cafes (
                id, slug, name, password, order_code_enabled,
                gst_enabled, gstin, gst_rate, token_version
            ) VALUES (
                'cafe-audit-1', 'AUDIT1', 'Audit Cafe', ${hash}, true,
                true, '27AABCU9603R1ZM', 5, 1
            )
        `;
        await activeSql`
            INSERT INTO cafe_users (
                id, cafe_id, name, username, email, email_verified_at,
                password_hash, role, is_active, must_change_password, token_version
            ) VALUES (
                'owner-AUDIT1', 'AUDIT1', 'Audit Owner', 'owner', 'verified@audit.local', NOW(),
                ${hash}, 'owner', true, false, 1
            )
        `;
        await activeSql`
            INSERT INTO subscriptions (id, cafe_slug, plan_code, status)
            VALUES ('sub-audit-1', 'AUDIT1', 'legacy', 'suspended')
        `;
        await activeSql`
            INSERT INTO platform_admins (id, email, password_hash, name)
            VALUES ('pa-1', 'ops@audit.local', ${hash}, 'Ops Admin')
        `;
        await activeSql`
            INSERT INTO orders (id, cafe_id, table_id, items, total_amount, status, payment_status)
            VALUES
              ('ord-cancel-1', 'AUDIT1', 't1', '[]'::jsonb, 120, 'cancelled', 'pending'),
              ('ord-reject-1', 'AUDIT1', 't1', '[]'::jsonb, 150, 'pending', 'rejected'),
              ('ord-exp-1', 'AUDIT1', 't1', '[]'::jsonb, 180, 'cancelled', 'expired')
        `;

        ownerToken = signCafeToken(
            { id: 'cafe-audit-1', slug: 'AUDIT1', name: 'Audit Cafe', tokenVersion: 1 },
            { id: 'owner-AUDIT1', role: 'owner', name: 'Audit Owner', tokenVersion: 1 }
        );
        adminCookie = signPlatformToken({ id: 'pa-1', email: 'ops@audit.local', name: 'Ops Admin' });
    });

    afterAll(async () => {
        if (pg) await pg.close();
    });

    beforeEach(() => {
        process.env.BILLING_ENABLED = 'true';
        process.env.PLATFORM_JWT_SECRET = 'platform-test-secret-at-least-32-chars';
        delete process.env.RESEND_API_KEY;
        delete process.env.MAIL_FROM;
    });

    it('unwraps entitlement shape and surfaces dailyOrderCode in cafeSession, /api/auth/me, and read-only /api/cafe/settings', async () => {
        const session = await loadAuthenticatedCafeSession('AUDIT1', ownerToken);
        expect(session).toBeTruthy();
        expect(session.cafe.dailyOrderCode).toBe(deriveDailyOrderCode('AUDIT1'));
        expect(session.entitlement).toMatchObject({
            allowed: false,
            readOnly: true,
            effectiveStatus: 'suspended',
            grandfathered: true,
        });
        expect(session.entitlement.entitlement).toBeUndefined();

        const meRes = await meRoute(makeReq('http://localhost:3000/api/auth/me', { token: ownerToken }));
        expect(meRes.status).toBe(200);
        const meJson = await meRes.json();
        expect(meJson.entitlement.effectiveStatus).toBe('suspended');
        expect(meJson.entitlement.readOnly).toBe(true);
        expect(meJson.entitlement.warning).toBeTruthy();

        const settingsRes = await settingsRoute(makeReq('http://localhost:3000/api/cafe/settings', { token: ownerToken }));
        expect(settingsRes.status).toBe(200);
        const settingsJson = await settingsRes.json();
        expect(settingsJson.dailyOrderCode).toBe(deriveDailyOrderCode('AUDIT1'));
        expect(settingsJson.billingEnabled).toBe(true);
        expect(settingsJson.entitlement.effectiveStatus).toBe('suspended');

        const cafeRes = await cafeByIdRoute(
            makeReq('http://localhost:3000/api/cafe/AUDIT1', { token: ownerToken }),
            { params: Promise.resolve({ cafeId: 'AUDIT1' }) }
        );
        expect(cafeRes.status).toBe(200);
    });

    it('enforces suspension on legacy cafes while keeping active legacy cafes grandfathered', () => {
        const activeLegacy = evaluateEntitlement(
            { plan_code: 'legacy', status: 'active' },
            { billingEnabled: true }
        );
        expect(activeLegacy).toMatchObject({ allowed: true, readOnly: false, grandfathered: true });

        const suspendedLegacy = evaluateEntitlement(
            { plan_code: 'legacy', status: 'suspended' },
            { billingEnabled: true }
        );
        expect(suspendedLegacy).toMatchObject({
            allowed: false,
            readOnly: true,
            effectiveStatus: 'suspended',
            grandfathered: true,
        });
    });

    it('does not wipe existing verified owner email on request-code and fails loudly when generate_reset_link cannot email', async () => {
        const reqCodeRes = await requestCodeRoute(
            makeReq('http://localhost:3000/api/cafe/contact/request-code', {
                method: 'POST',
                token: ownerToken,
                body: { email: 'new-unverified@audit.local', phone: '9876543210' },
            })
        );
        expect([200, 503]).toContain(reqCodeRes.status);

        const userRows = await activeSql`SELECT email, email_verified_at FROM cafe_users WHERE id = 'owner-AUDIT1'`;
        expect(userRows[0].email).toBe('verified@audit.local');
        expect(userRows[0].email_verified_at).toBeTruthy();

        const resetFailRes = await superActionRoute(
            makeReq('http://localhost:3000/api/superadmin/cafes/AUDIT1/action', {
                method: 'POST',
                platformToken: adminCookie,
                body: { action: 'generate_reset_link' },
            }),
            { params: Promise.resolve({ slug: 'AUDIT1' }) }
        );
        expect(resetFailRes.status).toBe(502);
        const resetFailJson = await resetFailRes.json();
        expect(resetFailJson.sentToVerifiedEmail).toBe(false);
    });

    it('does not mint GST invoice numbers on cancelled, rejected, or expired orders', async () => {
        for (const ordId of ['ord-cancel-1', 'ord-reject-1', 'ord-exp-1']) {
            const res = await assignGstInvoiceNumberIfEnabled(activeSql, {
                cafeSlug: 'AUDIT1',
                orderId: ordId,
            });
            expect(res.gstInvoiceNumber).toBe('');
        }
        const counters = await activeSql`SELECT * FROM gst_invoice_counters WHERE cafe_slug = 'AUDIT1'`;
        expect(counters).toHaveLength(0);
    });

    it('ships self-hosted Tesseract worker/core files and resolves clean legal defaults', () => {
        expect(fs.existsSync(path.join(process.cwd(), 'public/workers/tesseract-worker.min.js'))).toBe(true);
        expect(fs.existsSync(path.join(process.cwd(), 'public/workers/tesseract-core-lstm.wasm.js'))).toBe(true);
        expect(LEGAL_CONFIG.companyName).not.toContain('{{');
        expect(LEGAL_CONFIG.supportEmail).not.toContain('{{');
        expect(LEGAL_CONFIG.grievanceOfficer).not.toContain('{{');
        expect(LEGAL_CONFIG.address).not.toContain('{{');
    });
});
