import { describe, it, expect } from 'vitest';
import {
    readTrackedOrders,
    upsertTrackedOrder,
    removeTrackedOrder,
    shouldPollPublicOrder,
    shouldAutoOpenOrderView,
    formatTableLabel,
    isTerminalOrderState,
    getTrackedOrdersKey,
    getLegacyOrderKey,
} from '@/lib/tableOrderStorage';

function createMemoryStorage() {
    const store = new Map();
    return {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
    };
}

describe('Multi-order localStorage tracking & polling states', () => {
    it('keeps multiple active orders per table and migrates legacy single key', () => {
        const storage = createMemoryStorage();
        const legacyKey = getLegacyOrderKey('CAFE001', 'tbl-1');
        storage.setItem(legacyKey, JSON.stringify({ orderId: 'ord-1', paymentToken: 'tok-1' }));

        const migrated = readTrackedOrders(storage, 'CAFE001', 'tbl-1');
        expect(migrated).toHaveLength(1);
        expect(migrated[0].orderId).toBe('ord-1');
        expect(storage.getItem(legacyKey)).toBeNull();
        expect(storage.getItem(getTrackedOrdersKey('CAFE001', 'tbl-1'))).toBeTruthy();

        const updated = upsertTrackedOrder(storage, 'CAFE001', 'tbl-1', {
            orderId: 'ord-2',
            paymentToken: 'tok-2',
            status: 'pending',
            paymentStatus: 'pending',
            totalAmount: 180,
        });
        expect(updated.map((o) => o.orderId)).toEqual(['ord-2', 'ord-1']);

        const afterRemove = removeTrackedOrder(storage, 'CAFE001', 'tbl-1', 'ord-1');
        expect(afterRemove.map((o) => o.orderId)).toEqual(['ord-2']);
    });

    it('polls counter and paid UPI orders until terminal states (completed/cancelled/rejected)', () => {
        expect(shouldPollPublicOrder({ id: 'o1', paymentMethod: 'counter', status: 'pending', paymentStatus: 'pending' })).toBe(true);
        expect(shouldPollPublicOrder({ id: 'o1', paymentMethod: 'counter', status: 'confirmed', paymentStatus: 'pending' })).toBe(true);
        expect(shouldPollPublicOrder({ id: 'o1', paymentMethod: 'counter', status: 'preparing', paymentStatus: 'pending' })).toBe(true);
        expect(shouldPollPublicOrder({ id: 'o1', paymentMethod: 'counter', status: 'ready', paymentStatus: 'pending' })).toBe(true);
        expect(shouldPollPublicOrder({ id: 'o1', paymentMethod: 'upi', status: 'preparing', paymentStatus: 'paid' })).toBe(true);

        expect(isTerminalOrderState({ id: 'o1', status: 'completed', paymentStatus: 'paid' })).toBe(true);
        expect(shouldPollPublicOrder({ id: 'o1', paymentMethod: 'counter', status: 'completed', paymentStatus: 'pending' })).toBe(false);
        expect(shouldPollPublicOrder({ id: 'o1', paymentMethod: 'counter', status: 'cancelled', paymentStatus: 'pending' })).toBe(false);
        expect(shouldPollPublicOrder({ id: 'o1', paymentMethod: 'upi', status: 'pending', paymentStatus: 'rejected' })).toBe(false);
    });

    it('auto-opens order view only for active orders or expired UPI orders still in grace window, and formats table labels', () => {
        const now = 1_700_000_000_000;
        expect(shouldAutoOpenOrderView({ id: 'o1', paymentMethod: 'counter', status: 'pending', paymentStatus: 'pending' }, now)).toBe(true);
        expect(shouldAutoOpenOrderView({ id: 'o2', paymentMethod: 'upi', status: 'pending', paymentStatus: 'claimed' }, now)).toBe(true);
        expect(shouldAutoOpenOrderView({ id: 'o3', paymentMethod: 'upi', status: 'cancelled', paymentStatus: 'expired', expiresAt: new Date(now - 5 * 60_000).toISOString() }, now, 30 * 60_000)).toBe(true);
        expect(shouldAutoOpenOrderView({ id: 'o4', paymentMethod: 'upi', status: 'cancelled', paymentStatus: 'expired', expiresAt: new Date(now - 35 * 60_000).toISOString() }, now, 30 * 60_000)).toBe(false);
        expect(shouldAutoOpenOrderView({ id: 'o5', paymentMethod: 'counter', status: 'completed', paymentStatus: 'paid' }, now)).toBe(false);
        expect(shouldAutoOpenOrderView({ id: 'o6', paymentMethod: 'upi', status: 'cancelled', paymentStatus: 'rejected' }, now)).toBe(false);

        expect(formatTableLabel('Table 1')).toBe('Table 1');
        expect(formatTableLabel('5')).toBe('Table 5');
        expect(formatTableLabel('')).toBe('Table');
    });
});
