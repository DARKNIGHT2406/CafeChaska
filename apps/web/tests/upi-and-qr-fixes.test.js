import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockDbState, createMockSql, seedTestCafe, buildRealDbModuleExports } from './helpers/mockDb.js';
import { buildUpiUri, buildUpiPaymentPayload } from '@/lib/upi';
import { isActionablePending } from '@/lib/orderUiHelpers.js';

let dbState;
let mockSql;

vi.mock('@/lib/db', () => buildRealDbModuleExports(() => mockSql));

const { GET: getPublicTable } = await import('@/app/api/tables/[id]/[tableId]/route.js');
const { verifySameOrigin } = await import('@/lib/serverAuth.js');

describe('NPCI UPI URI format, public table UPI metadata, and origin handling', () => {
    beforeEach(() => {
        dbState = createMockDbState();
        mockSql = createMockSql(dbState);
        seedTestCafe(dbState, {
            slug: 'CAFE001',
            name: 'Qwerty & Sons',
            upiId: 'q165488849@ybl',
            upiPayeeName: 'QWERTY CAFE',
        });
        dbState.tables.push({
            id: 'tbl-1',
            table_number: 'Table 1',
            cafe_id: 'CAFE001',
        });
    });

    it('builds strictly minimal NPCI upi://pay links (pa, pn, am, cu) without unsigned tr/mc/tn/url params', async () => {
        const uri = buildUpiUri({
            upiId: 'demo.cafe@okaxis',
            payeeName: 'QWERTY & Sons Cafe!',
            amount: 1,
            reference: 'CC1234ABCD',
        });
        expect(uri).toBe('upi://pay?pa=demo.cafe%40okaxis&pn=QWERTY%20Sons%20Cafe&am=1.00&cu=INR');
        expect(uri).not.toContain('+');
        expect(uri).not.toContain('&tr=');
        expect(uri).not.toContain('&mc=');
        expect(uri).not.toContain('&tn=');
        expect(uri).not.toContain('&url=');

        const payload = await buildUpiPaymentPayload({
            upiId: 'demo.cafe@okaxis',
            payeeName: 'QWERTY CAFE',
            cafeName: 'Qwerty & Sons',
            amount: 120.5,
            reference: 'CC9988AABB',
        });
        expect(payload.upiUri).toBe('upi://pay?pa=demo.cafe%40okaxis&pn=QWERTY%20CAFE&am=120.50&cu=INR');
        expect(payload.upiUri).not.toContain('&tr=');
        expect(payload.upiUri).not.toContain('&tn=');
        expect(payload.qrCodeData.startsWith('data:image/png;base64,')).toBe(true);
    });

    it('exposes cafe UPI display config on public table lookup without leaking secrets', async () => {
        const res = await getPublicTable(
            new Request('http://localhost:3000/api/tables/CAFE001/tbl-1'),
            { params: Promise.resolve({ id: 'CAFE001', tableId: 'tbl-1' }) }
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.upiEnabled).toBe(true);
        expect(body.upiId).toBe('q165488849@ybl');
        expect(body.upiPayeeName).toBe('QWERTY CAFE');
        expect(body.password).toBeUndefined();
        expect(body.gstin).toBeUndefined();
    });

    it('allows www/apex sibling origin when FRONTEND_URL is set while blocking foreign origins', () => {
        const prev = process.env.FRONTEND_URL;
        process.env.FRONTEND_URL = 'https://cafechaska.in';
        try {
            const wwwReq = new Request('https://www.cafechaska.in/api/cafe/settings', {
                method: 'PATCH',
                headers: { origin: 'https://www.cafechaska.in' },
            });
            expect(verifySameOrigin(wwwReq)).toBeNull();

            const evilReq = new Request('https://www.cafechaska.in/api/cafe/settings', {
                method: 'PATCH',
                headers: { origin: 'https://evil.example' },
            });
            expect(verifySameOrigin(evilReq)?.status).toBe(403);
        } finally {
            if (prev === undefined) delete process.env.FRONTEND_URL;
            else process.env.FRONTEND_URL = prev;
        }
    });

    it('marks claimed UPI orders as actionable pending for staff badge attention', () => {
        expect(isActionablePending({ paymentMethod: 'upi', paymentStatus: 'claimed', status: 'pending' })).toBe(true);
        expect(isActionablePending({ paymentMethod: 'upi', paymentStatus: 'pending', status: 'pending' })).toBe(false);
        expect(isActionablePending({ paymentMethod: 'upi', paymentStatus: 'claimed', status: 'cancelled' })).toBe(false);
    });

    it('guides owners to use a business/merchant UPI ID and prioritizes QR + Copy UPI ID before deep-links', () => {
        const settingsSrc = fs.readFileSync(
            path.join(process.cwd(), 'src/components/settings/UpiSettingsSection.js'),
            'utf8'
        );
        expect(settingsSrc).toMatch(/Business \/ Merchant UPI ID/i);
        expect(settingsSrc).toMatch(/Payment received/i);

        const orderViewSrc = fs.readFileSync(
            path.join(process.cwd(), 'src/components/scan/OrderStatusView.js'),
            'utf8'
        );
        const qrIdx = orderViewSrc.indexOf('upiPayload.qrCodeData');
        const copyUpiIdx = orderViewSrc.indexOf('Copy UPI ID');
        const openUpiIdx = orderViewSrc.indexOf('Open UPI app');
        expect(qrIdx).toBeGreaterThan(-1);
        expect(copyUpiIdx).toBeGreaterThan(qrIdx);
        expect(openUpiIdx).toBeGreaterThan(copyUpiIdx);

        const claimSrc = fs.readFileSync(
            path.join(process.cwd(), 'src/app/api/orders/public/[orderId]/claim-payment/route.js'),
            'utf8'
        );
        expect(claimSrc).toContain("payment_status = 'claimed'");
        expect(claimSrc).not.toContain("payment_status = 'paid'");
    });
});
