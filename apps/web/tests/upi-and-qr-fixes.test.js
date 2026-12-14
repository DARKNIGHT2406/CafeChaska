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

    it('builds NPCI-clean upi://pay links with %20 spaces and no tr/mc PG-only params', async () => {
        const uri = buildUpiUri({
            upiId: 'q165488849@ybl',
            payeeName: 'QWERTY CAFE',
            amount: 1,
            reference: 'CC1234ABCD',
        });
        expect(uri).toBe('upi://pay?pa=q165488849%40ybl&pn=QWERTY%20CAFE&am=1.00&cu=INR&tn=Order%20CC1234ABCD');
        expect(uri).not.toContain('+');
        expect(uri).not.toContain('&tr=');
        expect(uri).not.toContain('&mc=');

        const payload = await buildUpiPaymentPayload({
            upiId: 'q165488849@ybl',
            payeeName: 'QWERTY CAFE',
            cafeName: 'Qwerty & Sons',
            amount: 120.5,
            reference: 'CC9988AABB',
        });
        expect(payload.upiUri).toContain('pn=QWERTY%20CAFE');
        expect(payload.upiUri).toContain('am=120.50');
        expect(payload.upiUri).not.toContain('&tr=');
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
});
