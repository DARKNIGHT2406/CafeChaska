import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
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

const { getIndianFinancialYearCode, assignGstInvoiceNumberIfEnabled } = await import('@/lib/gstInvoice');
const { generateOrderToken, hashOrderToken } = await import('@/lib/paymentAudit');
const { POST: loginRoute } = await import('@/app/api/auth/login/route.js');
const { POST: issueAdminInvoice } = await import('@/app/api/orders/[cafeId]/[orderId]/invoice/route.js');
const { POST: issuePublicInvoice } = await import('@/app/api/orders/public/[orderId]/invoice/route.js');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const sql001 = fs.readFileSync(path.join(migrationsDir, '001_schema_and_indexes.sql'), 'utf8');
const sql003 = fs.readFileSync(path.join(migrationsDir, '003_cafe_users_and_roles.sql'), 'utf8');
const sql006 = fs.readFileSync(path.join(migrationsDir, '006_gst_invoice_counters.sql'), 'utf8');

function extractCookieToken(res) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/token=([^;]+)/);
    return match ? match[1] : '';
}

function makeReq(url, { method = 'POST', token, orderToken, body } = {}) {
    const headers = new Headers({
        origin: 'http://localhost:3000',
        'x-forwarded-for': '203.0.113.99',
    });
    if (token) headers.set('cookie', `token=${token}`);
    if (orderToken) headers.set('x-order-token', orderToken);
    if (body !== undefined) headers.set('content-type', 'application/json');
    return new Request(url, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
}

describe('Phase 5: Sequential GST invoice counters & legal compliance (PGlite)', () => {
    let pg;
    let gstAdminToken;
    let noGstAdminToken;
    let customerOrderToken;

    beforeAll(async () => {
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        for (const stmt of splitSqlStatements(sql001)) await activeSql.query(stmt);

        const hash = bcrypt.hashSync('InvoiceTestPass123!', 4);
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, gst_enabled, gstin, gst_rate, token_version)
            VALUES ('cafe-gst', 'GSTCAFE', 'GST Cafe', ${hash}, true, '27AABCU9603R1ZM', 5, 1)
        `;
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, gst_enabled, gstin, gst_rate, token_version)
            VALUES ('cafe-nogst', 'NOGSTCAFE', 'Plain Cafe', ${hash}, false, '', 0, 1)
        `;

        for (const stmt of splitSqlStatements(sql003)) await activeSql.query(stmt);
        for (const stmt of splitSqlStatements(sql006)) await activeSql.query(stmt);
        for (const stmt of splitSqlStatements(sql006)) await activeSql.query(stmt); // idempotent rerun

        customerOrderToken = generateOrderToken('ord-gst-1');
        const gstSnap = JSON.stringify({ enabled: true, rate: 5, taxableAmount: 200, cgstAmount: 5, sgstAmount: 5 });

        await activeSql`
            INSERT INTO orders (id, cafe_id, table_id, items, total_amount, payment_status, gst_breakdown, payment_token_hash)
            VALUES ('ord-gst-1', 'GSTCAFE', 't-1', '[]'::jsonb, 210, 'paid', ${gstSnap}::jsonb, ${hashOrderToken(customerOrderToken)})
        `;
        await activeSql`
            INSERT INTO orders (id, cafe_id, table_id, items, total_amount, payment_status, gst_breakdown)
            VALUES ('ord-gst-2', 'GSTCAFE', 't-1', '[]'::jsonb, 105, 'paid', ${gstSnap}::jsonb)
        `;
        await activeSql`
            INSERT INTO orders (id, cafe_id, table_id, items, total_amount, payment_status, gst_breakdown)
            VALUES ('ord-gst-3', 'GSTCAFE', 't-1', '[]'::jsonb, 150, 'paid', ${gstSnap}::jsonb)
        `;
        await activeSql`
            INSERT INTO orders (id, cafe_id, table_id, items, total_amount, payment_status)
            VALUES ('ord-plain-1', 'NOGSTCAFE', 't-1', '[]'::jsonb, 100, 'paid')
        `;

        const l1 = await loginRoute(
            makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'GSTCAFE', password: 'InvoiceTestPass123!' },
            })
        );
        gstAdminToken = extractCookieToken(l1);

        const l2 = await loginRoute(
            makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'NOGSTCAFE', password: 'InvoiceTestPass123!' },
            })
        );
        noGstAdminToken = extractCookieToken(l2);
    }, 30_000);

    afterAll(async () => {
        await pg?.close();
    });

    it('computes April-March Indian financial year accurately in Asia/Kolkata IST', () => {
        // 2026-03-31 23:59:00 IST (18:29 UTC) -> FY 2025-26 ('2526')
        expect(getIndianFinancialYearCode(new Date('2026-03-31T18:29:00Z'))).toBe('2526');
        // 2026-04-01 00:01:00 IST (18:31 UTC) -> FY 2026-27 ('2627')
        expect(getIndianFinancialYearCode(new Date('2026-03-31T18:31:00Z'))).toBe('2627');
    });

    it('assigns gap-free sequential GST invoice numbers atomically, keeps them immutable, and skips non-GST cafes', async () => {
        // Non-GST cafe gets no invoice number
        const plainRes = await issueAdminInvoice(
            makeReq('http://localhost:3000/api/orders/NOGSTCAFE/ord-plain-1/invoice', {
                token: noGstAdminToken,
                body: {},
            }),
            { params: Promise.resolve({ cafeId: 'NOGSTCAFE', orderId: 'ord-plain-1' }) }
        );
        expect(plainRes.status).toBe(200);
        const plainData = await plainRes.json();
        expect(plainData.gstInvoiceNumber).toBe('');

        // Concurrent calls on the SAME order must produce exactly 1 sequential number without incrementing twice
        const [c1, c2] = await Promise.all([
            assignGstInvoiceNumberIfEnabled(activeSql, { cafeSlug: 'GSTCAFE', orderId: 'ord-gst-1' }),
            assignGstInvoiceNumberIfEnabled(activeSql, { cafeSlug: 'GSTCAFE', orderId: 'ord-gst-1' }),
        ]);
        expect(c1.gstInvoiceNumber).toMatch(/^INV-\d{4}-00001$/);
        expect(c2.gstInvoiceNumber).toBe(c1.gstInvoiceNumber);

        // Public customer endpoint with invalid token fails; with valid token returns the immutable existing number
        const badPub = await issuePublicInvoice(
            makeReq('http://localhost:3000/api/orders/public/ord-gst-1/invoice', {
                orderToken: 'wrong-token',
                body: {},
            }),
            { params: Promise.resolve({ orderId: 'ord-gst-1' }) }
        );
        expect(badPub.status).toBe(403);

        const okPub = await issuePublicInvoice(
            makeReq('http://localhost:3000/api/orders/public/ord-gst-1/invoice', {
                orderToken: customerOrderToken,
                body: {},
            }),
            { params: Promise.resolve({ orderId: 'ord-gst-1' }) }
        );
        expect(okPub.status).toBe(200);
        const okPubData = await okPub.json();
        expect(okPubData.gstInvoiceNumber).toBe(c1.gstInvoiceNumber);
        expect(okPubData.alreadyIssued).toBe(true);

        // Concurrent requests for TWO different orders produce sequential 00002 & 00003 with zero gaps
        const [res2, res3] = await Promise.all([
            issueAdminInvoice(
                makeReq('http://localhost:3000/api/orders/GSTCAFE/ord-gst-2/invoice', {
                    token: gstAdminToken,
                    body: {},
                }),
                { params: Promise.resolve({ cafeId: 'GSTCAFE', orderId: 'ord-gst-2' }) }
            ),
            issueAdminInvoice(
                makeReq('http://localhost:3000/api/orders/GSTCAFE/ord-gst-3/invoice', {
                    token: gstAdminToken,
                    body: {},
                }),
                { params: Promise.resolve({ cafeId: 'GSTCAFE', orderId: 'ord-gst-3' }) }
            ),
        ]);
        const nums = [(await res2.json()).gstInvoiceNumber, (await res3.json()).gstInvoiceNumber].sort();
        expect(nums[0]).toMatch(/^INV-\d{4}-00002$/);
        expect(nums[1]).toMatch(/^INV-\d{4}-00003$/);
    });

    it('rejects unpaid and void orders on both public and admin invoice routes, guards concurrent cancel races, and keeps pre-GST orders unnumbered', async () => {
        const fy = getIndianFinancialYearCode();
        const [beforeCounter] = await activeSql`
            SELECT COALESCE(last_seq, 0) AS last_seq
            FROM gst_invoice_counters
            WHERE cafe_slug = 'GSTCAFE' AND financial_year = ${fy}
        `;
        const seqBefore = Number(beforeCounter?.last_seq || 0);
        const gstSnap = JSON.stringify({ enabled: true, rate: 5, taxableAmount: 100, cgstAmount: 2.5, sgstAmount: 2.5 });

        // 1) Unpaid pending order: public AND admin invoice routes refuse (409) without consuming sequence
        const unpaidToken = generateOrderToken('ord-unpaid-1');
        await activeSql`
            INSERT INTO orders (id, cafe_id, table_id, items, total_amount, payment_status, status, gst_breakdown, payment_token_hash)
            VALUES ('ord-unpaid-1', 'GSTCAFE', 't-1', '[]'::jsonb, 105, 'pending', 'pending', ${gstSnap}::jsonb, ${hashOrderToken(unpaidToken)})
        `;
        const pubUnpaid = await issuePublicInvoice(
            makeReq('http://localhost:3000/api/orders/public/ord-unpaid-1/invoice', {
                orderToken: unpaidToken,
                body: {},
            }),
            { params: Promise.resolve({ orderId: 'ord-unpaid-1' }) }
        );
        expect(pubUnpaid.status).toBe(409);
        expect((await pubUnpaid.json()).gstInvoiceNumber).toBe('');

        const adminUnpaid = await issueAdminInvoice(
            makeReq('http://localhost:3000/api/orders/GSTCAFE/ord-unpaid-1/invoice', {
                token: gstAdminToken,
                body: {},
            }),
            { params: Promise.resolve({ cafeId: 'GSTCAFE', orderId: 'ord-unpaid-1' }) }
        );
        expect(adminUnpaid.status).toBe(409);
        expect((await adminUnpaid.json()).gstInvoiceNumber).toBe('');

        // 2) Void orders (cancelled, canceled, rejected, expired even if payment_status was paid) skipped without consuming sequence
        await activeSql`
            INSERT INTO orders (id, cafe_id, table_id, items, total_amount, payment_status, status, gst_breakdown)
            VALUES
                ('ord-void-1', 'GSTCAFE', 't-1', '[]'::jsonb, 105, 'paid', 'cancelled', ${gstSnap}::jsonb),
                ('ord-void-2', 'GSTCAFE', 't-1', '[]'::jsonb, 105, 'paid', 'canceled', ${gstSnap}::jsonb),
                ('ord-void-3', 'GSTCAFE', 't-1', '[]'::jsonb, 105, 'rejected', 'pending', ${gstSnap}::jsonb),
                ('ord-void-4', 'GSTCAFE', 't-1', '[]'::jsonb, 105, 'expired', 'pending', ${gstSnap}::jsonb)
        `;
        for (const oid of ['ord-void-1', 'ord-void-2', 'ord-void-3', 'ord-void-4']) {
            const voidRes = await assignGstInvoiceNumberIfEnabled(activeSql, { cafeSlug: 'GSTCAFE', orderId: oid });
            expect(voidRes.gstInvoiceNumber).toBe('');
            expect(voidRes.ineligibleReason).toBe('void_order');
        }

        // 3) Pre-GST order created before cafe enabled GST stays unnumbered even now when cafe gst_enabled = true
        await activeSql`
            INSERT INTO orders (id, cafe_id, table_id, items, total_amount, payment_status, status, gst_breakdown)
            VALUES ('ord-pregst-1', 'GSTCAFE', 't-1', '[]'::jsonb, 100, 'paid', 'completed', NULL)
        `;
        const preGstRes = await assignGstInvoiceNumberIfEnabled(activeSql, { cafeSlug: 'GSTCAFE', orderId: 'ord-pregst-1' });
        expect(preGstRes.gstInvoiceNumber).toBe('');
        expect(preGstRes.gstEnabled).toBe(false);

        // 4) Concurrent cancel + invoice race: if cancel wins, no invoice is minted and counter never advances;
        //    if invoice wins first and cancel happens after, counter matches the single minted invoice with zero gaps.
        await activeSql`
            INSERT INTO orders (id, cafe_id, table_id, items, total_amount, payment_status, status, gst_breakdown)
            VALUES ('ord-race-1', 'GSTCAFE', 't-1', '[]'::jsonb, 105, 'paid', 'pending', ${gstSnap}::jsonb)
        `;
        const [raceInvoice] = await Promise.all([
            assignGstInvoiceNumberIfEnabled(activeSql, { cafeSlug: 'GSTCAFE', orderId: 'ord-race-1' }),
            activeSql`UPDATE orders SET status = 'cancelled', updated_at = NOW() WHERE id = 'ord-race-1'`,
        ]);

        const [afterCounter] = await activeSql`
            SELECT COALESCE(last_seq, 0) AS last_seq
            FROM gst_invoice_counters
            WHERE cafe_slug = 'GSTCAFE' AND financial_year = ${fy}
        `;
        const seqAfter = Number(afterCounter?.last_seq || 0);
        if (raceInvoice.gstInvoiceNumber) {
            expect(seqAfter).toBe(seqBefore + 1);
        } else {
            expect(seqAfter).toBe(seqBefore);
        }
    });

    it('uses LEGAL_CONFIG on legal pages without exposing raw template placeholders or DRAFT notice in rendered JSX', () => {
        const privacy = fs.readFileSync(path.join(process.cwd(), 'src/app/privacy/page.js'), 'utf8');
        const terms = fs.readFileSync(path.join(process.cwd(), 'src/app/terms/page.js'), 'utf8');
        const refund = fs.readFileSync(path.join(process.cwd(), 'src/app/refund-policy/page.js'), 'utf8');
        const contact = fs.readFileSync(path.join(process.cwd(), 'src/app/contact/page.js'), 'utf8');

        for (const content of [privacy, terms, refund, contact]) {
            expect(content).toContain('LEGAL_CONFIG');
            expect(content).not.toContain('{{');
            const firstLine = content.split('\n')[0];
            expect(firstLine).toContain('DRAFT - must be reviewed by a lawyer before launch');
            expect(content.slice(firstLine.length)).not.toContain('DRAFT');
        }
        expect(privacy).toContain('<code>localStorage</code>');
        expect(refund).toContain('not a party to transactions between customers and cafes');
    });
});
