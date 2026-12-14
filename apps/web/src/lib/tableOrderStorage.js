export const ORDER_STEPS = ['pending', 'confirmed', 'preparing', 'ready', 'completed'];

export const MAX_TRACKED_TABLE_ORDERS = 15;

export function getLegacyOrderKey(cafeSlug, tableId) {
    return cafeSlug && tableId ? `cafechaska_qr_order_${cafeSlug}_${tableId}` : '';
}

export function getTrackedOrdersKey(cafeSlug, tableId) {
    return cafeSlug && tableId ? `cafechaska_qr_orders_${cafeSlug}_${tableId}` : '';
}

export function isTerminalOrderState(order) {
    if (!order) return true;
    const status = String(order.status || '').toLowerCase();
    const paymentStatus = String(order.paymentStatus || '').toLowerCase();
    if (status === 'completed' || status === 'cancelled') return true;
    if (paymentStatus === 'rejected' || paymentStatus === 'expired') return true;
    return false;
}

export function shouldPollPublicOrder(order) {
    if (!order?.id) return false;
    return !isTerminalOrderState(order);
}

export function getOrderStatusLabel(status) {
    const map = {
        pending: 'Pending confirmation',
        confirmed: 'Confirmed',
        preparing: 'Preparing in kitchen',
        ready: 'Ready to serve',
        completed: 'Completed',
        cancelled: 'Cancelled',
    };
    return map[String(status || '').toLowerCase()] || 'Pending';
}

export function readTrackedOrders(storage, cafeSlug, tableId) {
    if (!storage || !cafeSlug || !tableId) return [];
    const listKey = getTrackedOrdersKey(cafeSlug, tableId);
    const legacyKey = getLegacyOrderKey(cafeSlug, tableId);

    let entries = [];
    try {
        const raw = storage.getItem(listKey);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                entries = parsed.filter((e) => e?.orderId && e?.paymentToken);
            }
        }
    } catch {
        entries = [];
    }

    // Migrate legacy single-order key cleanly
    try {
        const legacyRaw = storage.getItem(legacyKey);
        if (legacyRaw) {
            const legacy = JSON.parse(legacyRaw);
            if (legacy?.orderId && legacy?.paymentToken) {
                const exists = entries.some((e) => e.orderId === legacy.orderId);
                if (!exists) {
                    entries = [
                        {
                            orderId: legacy.orderId,
                            paymentToken: legacy.paymentToken,
                            createdAt: legacy.createdAt || new Date().toISOString(),
                        },
                        ...entries,
                    ].slice(0, MAX_TRACKED_TABLE_ORDERS);
                    storage.setItem(listKey, JSON.stringify(entries));
                }
            }
            storage.removeItem(legacyKey);
        }
    } catch {
        // Ignore storage migration errors
    }

    return entries;
}

export function upsertTrackedOrder(storage, cafeSlug, tableId, entry) {
    if (!storage || !cafeSlug || !tableId || !entry?.orderId || !entry?.paymentToken) {
        return [];
    }
    const listKey = getTrackedOrdersKey(cafeSlug, tableId);
    const current = readTrackedOrders(storage, cafeSlug, tableId);
    const existing = current.find((item) => item.orderId === entry.orderId);
    const merged = {
        orderId: entry.orderId,
        paymentToken: entry.paymentToken,
        createdAt: entry.createdAt || existing?.createdAt || new Date().toISOString(),
        status: entry.status || existing?.status || 'pending',
        paymentStatus: entry.paymentStatus || existing?.paymentStatus || 'pending',
        totalAmount: entry.totalAmount ?? existing?.totalAmount ?? null,
    };
    const next = [merged, ...current.filter((item) => item.orderId !== entry.orderId)].slice(
        0,
        MAX_TRACKED_TABLE_ORDERS
    );
    try {
        storage.setItem(listKey, JSON.stringify(next));
    } catch {
        // Ignore storage errors
    }
    return next;
}

export function removeTrackedOrder(storage, cafeSlug, tableId, orderId) {
    if (!storage || !cafeSlug || !tableId || !orderId) return [];
    const listKey = getTrackedOrdersKey(cafeSlug, tableId);
    const next = readTrackedOrders(storage, cafeSlug, tableId).filter(
        (item) => item.orderId !== orderId
    );
    try {
        if (next.length === 0) {
            storage.removeItem(listKey);
        } else {
            storage.setItem(listKey, JSON.stringify(next));
        }
    } catch {
        // Ignore storage errors
    }
    return next;
}
