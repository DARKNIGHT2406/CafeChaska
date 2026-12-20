export function roundMoneyText(value: unknown): string {
    return (Math.round((Number(value) || 0) * 100) / 100).toFixed(2);
}

export function formatBillIstDateTime(iso: string | Date | null | undefined): string {
    if (!iso) return 'Just now (IST)';
    const date = iso instanceof Date ? iso : new Date(iso);
    if (Number.isNaN(date.getTime())) return 'Just now (IST)';
    const formatted = new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
    }).format(date);
    return `${formatted} IST`;
}

export function getBillPaymentSummary(order: {
    paymentMethod?: string;
    paymentStatus?: string;
}): { methodLabel: string; statusLabel: string } {
    const method = String(order?.paymentMethod || 'counter').toLowerCase();
    const pStatus = String(order?.paymentStatus || 'pending').toLowerCase();
    const methodLabel = method === 'upi' ? 'UPI Online' : 'Counter / Waiter';

    let statusLabel = 'PENDING VERIFICATION';
    if (pStatus === 'paid') {
        statusLabel = 'PAID';
    } else if (method !== 'upi' && pStatus === 'pending') {
        statusLabel = 'PAY AT COUNTER';
    } else if (pStatus === 'claimed') {
        statusLabel = 'PENDING VERIFICATION';
    } else if (pStatus === 'rejected' || pStatus === 'failed' || pStatus === 'expired') {
        statusLabel = pStatus.toUpperCase();
    }

    return { methodLabel, statusLabel };
}
