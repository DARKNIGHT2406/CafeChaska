export const ORDER_STEPS = ['pending', 'confirmed', 'preparing', 'ready', 'completed'] as const;

export const MAX_TRACKED_TABLE_ORDERS = 15;

export interface TrackedOrderEntry {
    orderId: string;
    paymentToken: string;
    createdAt: string;
    status?: string;
    paymentStatus?: string;
    totalAmount?: number | null;
}

export interface StorageLike {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

export interface OrderStateLike {
    id?: string;
    status?: string;
    paymentStatus?: string;
}

export function getLegacyOrderKey(cafeSlug: string, tableId: string): string {
    return cafeSlug && tableId ? `cafechaska_qr_order_${cafeSlug}_${tableId}` : '';
}

export function getTrackedOrdersKey(cafeSlug: string, tableId: string): string {
    return cafeSlug && tableId ? `cafechaska_qr_orders_${cafeSlug}_${tableId}` : '';
}

export function isTerminalOrderState(order: OrderStateLike | null | undefined): boolean {
    if (!order) return true;
    const status = String(order.status || '').toLowerCase();
    const paymentStatus = String(order.paymentStatus || '').toLowerCase();
    if (status === 'completed' || status === 'cancelled') return true;
    if (paymentStatus === 'rejected' || paymentStatus === 'expired') return true;
    return false;
}

export function shouldAutoOpenOrderView(
    order: (OrderStateLike & { paymentMethod?: string; expiresAt?: string | null }) | null | undefined,
    nowMs = Date.now(),
    graceMs = 30 * 60_000
): boolean {
    if (!order?.id) return false;
    const status = String(order.status || '').toLowerCase();
    const paymentStatus = String(order.paymentStatus || '').toLowerCase();
    const paymentMethod = String(order.paymentMethod || '').toLowerCase();

    if (paymentStatus === 'rejected') return false;
    if (paymentMethod === 'upi' && paymentStatus === 'expired' && order.expiresAt) {
        const expMs = new Date(order.expiresAt).getTime();
        return Number.isFinite(expMs) && expMs + graceMs > nowMs;
    }
    return !isTerminalOrderState(order);
}

export function formatTableLabel(rawTable: unknown): string {
    const clean = String(rawTable || '').trim();
    if (!clean) return 'Table';
    return /^table\b/i.test(clean) ? clean : `Table ${clean}`;
}

export function shouldPollPublicOrder(order: OrderStateLike | null | undefined): boolean {
    if (!order?.id) return false;
    return !isTerminalOrderState(order);
}

export function getOrderStatusLabel(status: unknown): string {
    const map: Record<string, string> = {
        pending: 'Pending confirmation',
        confirmed: 'Confirmed',
        preparing: 'Preparing in kitchen',
        ready: 'Ready to serve',
        completed: 'Completed',
        cancelled: 'Cancelled',
    };
    return map[String(status || '').toLowerCase()] || 'Pending';
}

export function readTrackedOrders(
    storage: StorageLike | null | undefined,
    cafeSlug: string,
    tableId: string
): TrackedOrderEntry[] {
    if (!storage || !cafeSlug || !tableId) return [];
    const listKey = getTrackedOrdersKey(cafeSlug, tableId);
    const legacyKey = getLegacyOrderKey(cafeSlug, tableId);

    let entries: TrackedOrderEntry[] = [];
    try {
        const raw = storage.getItem(listKey);
        if (raw) {
            const parsed: unknown = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                entries = parsed.filter(
                    (e): e is TrackedOrderEntry =>
                        Boolean(e && typeof e === 'object' && 'orderId' in e && 'paymentToken' in e && e.orderId && e.paymentToken)
                );
            }
        }
    } catch {
        entries = [];
    }

    try {
        const legacyRaw = storage.getItem(legacyKey);
        if (legacyRaw) {
            const legacy = JSON.parse(legacyRaw) as Partial<TrackedOrderEntry> | null;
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

export function upsertTrackedOrder(
    storage: StorageLike | null | undefined,
    cafeSlug: string,
    tableId: string,
    entry: Partial<TrackedOrderEntry>
): TrackedOrderEntry[] {
    if (!storage || !cafeSlug || !tableId || !entry?.orderId || !entry?.paymentToken) {
        return [];
    }
    const listKey = getTrackedOrdersKey(cafeSlug, tableId);
    const current = readTrackedOrders(storage, cafeSlug, tableId);
    const existing = current.find((item) => item.orderId === entry.orderId);
    const merged: TrackedOrderEntry = {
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

export function removeTrackedOrder(
    storage: StorageLike | null | undefined,
    cafeSlug: string,
    tableId: string,
    orderId: string
): TrackedOrderEntry[] {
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
