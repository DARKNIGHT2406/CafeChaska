import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockDbState, createMockSql, seedTestCafe, buildRealDbModuleExports } from './helpers/mockDb.js';

let dbState;
let mockSql;

vi.mock('@/lib/db', () => buildRealDbModuleExports(() => mockSql));

const { hashOrderToken } = await import('@/lib/paymentAudit.js');
const { POST: claimPayment } = await import('@/app/api/orders/public/[orderId]/claim-payment/route.js');
const { GET: getPublicOrder } = await import('@/app/api/orders/public/[orderId]/route.js');

describe('UTR claim states & public order token verification', () => {
    const validToken = 'order-secret-token-123';

    beforeEach(() => {
        dbState = createMockDbState();
        mockSql = createMockSql(dbState);
        seedTestCafe(dbState, { slug: 'CAFE001', upiId: 'cafe1@okaxis' });

        dbState.orders.push(
            {
                id: 'ord-upi-1',
                cafe_id: 'CAFE001',
                table_id: 'tbl-1',
                table_number: 'T1',
                items: [{ itemId: 'i1', name: 'Coffee', price: 100, quantity: 1 }],
                total_amount: 100,
                payment_status: 'pending',
                payment_method: 'upi',
                payment_utr: null,
                payment_token_hash: hashOrderToken(validToken),
                expires_at: new Date(dbState.nowMs + 15 * 60_000).toISOString(),
                status: 'pending',
                created_at: new Date(dbState.nowMs).toISOString(),
                updated_at: new Date(dbState.nowMs).toISOString(),
            },
            {
                id: 'ord-upi-2',
                cafe_id: 'CAFE001',
                table_id: 'tbl-1',
                table_number: 'T1',
                items: [{ itemId: 'i1', name: 'Coffee', price: 100, quantity: 1 }],
                total_amount: 100,
                payment_status: 'pending',
                payment_method: 'upi',
                payment_utr: null,
                payment_token_hash: hashOrderToken(validToken),
                expires_at: new Date(dbState.nowMs + 15 * 60_000).toISOString(),
                status: 'pending',
                created_at: new Date(dbState.nowMs).toISOString(),
                updated_at: new Date(dbState.nowMs).toISOString(),
            },
            {
                id: 'ord-counter',
                cafe_id: 'CAFE001',
                table_id: 'tbl-1',
                table_number: 'T1',
                items: [{ itemId: 'i1', name: 'Coffee', price: 100, quantity: 1 }],
                total_amount: 100,
                payment_status: 'pending',
                payment_method: 'counter',
                payment_token_hash: hashOrderToken(validToken),
                status: 'pending',
                created_at: new Date(dbState.nowMs).toISOString(),
                updated_at: new Date(dbState.nowMs).toISOString(),
            }
        );
    });

    it('requires a valid order token for public status and UTR submission', async () => {
        const missingRes = await getPublicOrder(new Request('http://localhost:3000/api/orders/public/ord-upi-1'), {
            params: Promise.resolve({ orderId: 'ord-upi-1' }),
        });
        expect(missingRes.status).toBe(401);

        const wrongRes = await claimPayment(
            new Request('http://localhost:3000/api/orders/public/ord-upi-1/claim-payment', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-order-token': 'wrong-token' },
                body: JSON.stringify({ utr: '412345678901' }),
            }),
            { params: Promise.resolve({ orderId: 'ord-upi-1' }) }
        );
        expect(wrongRes.status).toBe(403);
    });

    it('accepts a valid 12-digit UTR once and blocks re-submission, duplicate UTR, and counter orders', async () => {
        const badUtrRes = await claimPayment(
            new Request('http://localhost:3000/api/orders/public/ord-upi-1/claim-payment', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-order-token': validToken },
                body: JSON.stringify({ utr: '12345' }),
            }),
            { params: Promise.resolve({ orderId: 'ord-upi-1' }) }
        );
        expect(badUtrRes.status).toBe(400);

        const claimRes = await claimPayment(
            new Request('http://localhost:3000/api/orders/public/ord-upi-1/claim-payment', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-order-token': validToken },
                body: JSON.stringify({ utr: '412345678901' }),
            }),
            { params: Promise.resolve({ orderId: 'ord-upi-1' }) }
        );
        expect(claimRes.status).toBe(200);
        const claimed = await claimRes.json();
        expect(claimed.order.paymentStatus).toBe('claimed');
        expect(claimed.order.paymentUtr).toBe('412345678901');

        // Re-submitting on same order fails 409
        const secondClaim = await claimPayment(
            new Request('http://localhost:3000/api/orders/public/ord-upi-1/claim-payment', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-order-token': validToken },
                body: JSON.stringify({ utr: '499999999999' }),
            }),
            { params: Promise.resolve({ orderId: 'ord-upi-1' }) }
        );
        expect(secondClaim.status).toBe(409);

        // Reusing same UTR on another order in the same cafe fails 409
        const dupRes = await claimPayment(
            new Request('http://localhost:3000/api/orders/public/ord-upi-2/claim-payment', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-order-token': validToken },
                body: JSON.stringify({ utr: '412345678901' }),
            }),
            { params: Promise.resolve({ orderId: 'ord-upi-2' }) }
        );
        expect(dupRes.status).toBe(409);

        // Counter order cannot claim UTR
        const counterRes = await claimPayment(
            new Request('http://localhost:3000/api/orders/public/ord-counter/claim-payment', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-order-token': validToken },
                body: JSON.stringify({ utr: '488888888888' }),
            }),
            { params: Promise.resolve({ orderId: 'ord-counter' }) }
        );
        expect(counterRes.status).toBe(400);
    });

    it('allows late UTR within 30 minutes of expiry and returns 410 after 30 minutes', async () => {
        // Order expired 15 minutes ago (within 30-min grace window)
        dbState.orders.push({
            id: 'ord-upi-late-ok',
            cafe_id: 'CAFE001',
            table_id: 'tbl-1',
            table_number: 'T1',
            items: [{ itemId: 'i1', name: 'Coffee', price: 100, quantity: 1 }],
            total_amount: 100,
            payment_status: 'expired',
            payment_method: 'upi',
            payment_utr: null,
            payment_token_hash: hashOrderToken(validToken),
            expires_at: new Date(dbState.nowMs - 15 * 60_000).toISOString(),
            status: 'cancelled',
            created_at: new Date(dbState.nowMs - 35 * 60_000).toISOString(),
            updated_at: new Date(dbState.nowMs - 15 * 60_000).toISOString(),
        });

        // Order expired 31 minutes ago (past 30-min grace window)
        dbState.orders.push({
            id: 'ord-upi-too-late',
            cafe_id: 'CAFE001',
            table_id: 'tbl-1',
            table_number: 'T1',
            items: [{ itemId: 'i1', name: 'Coffee', price: 100, quantity: 1 }],
            total_amount: 100,
            payment_status: 'expired',
            payment_method: 'upi',
            payment_utr: null,
            payment_token_hash: hashOrderToken(validToken),
            expires_at: new Date(dbState.nowMs - 31 * 60_000).toISOString(),
            status: 'cancelled',
            created_at: new Date(dbState.nowMs - 51 * 60_000).toISOString(),
            updated_at: new Date(dbState.nowMs - 31 * 60_000).toISOString(),
        });

        const withinGraceRes = await claimPayment(
            new Request('http://localhost:3000/api/orders/public/ord-upi-late-ok/claim-payment', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-order-token': validToken },
                body: JSON.stringify({ utr: '411111111111' }),
            }),
            { params: Promise.resolve({ orderId: 'ord-upi-late-ok' }) }
        );
        expect(withinGraceRes.status).toBe(200);
        expect((await withinGraceRes.json()).order.paymentStatus).toBe('claimed');

        const tooLateRes = await claimPayment(
            new Request('http://localhost:3000/api/orders/public/ord-upi-too-late/claim-payment', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-order-token': validToken },
                body: JSON.stringify({ utr: '422222222222' }),
            }),
            { params: Promise.resolve({ orderId: 'ord-upi-too-late' }) }
        );
        expect(tooLateRes.status).toBe(410);
        const tooLateBody = await tooLateRes.json();
        expect(tooLateBody.message.toLowerCase()).toContain('staff');
    });
});
