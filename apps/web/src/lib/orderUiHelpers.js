export const STATUS_TABS = [
    { id: 'counter_pending', label: 'Unconfirmed Counter' },
    { id: 'pending', label: 'Confirmed Kitchen' },
    { id: 'awaiting_payment', label: 'Awaiting UPI Payment' },
    { id: 'preparing', label: 'Preparing' },
    { id: 'ready', label: 'Ready / Served' },
    { id: 'history', label: 'Completed / Cancelled' },
];

export function isUnpaidOnlineUpi(order) {
    return order?.paymentMethod === 'upi' && order?.paymentStatus !== 'paid' && order?.status !== 'cancelled';
}

export function isUnconfirmedCounter(order) {
    return !isUnpaidOnlineUpi(order) && order?.paymentMethod === 'counter' && order?.status === 'pending';
}

export function isConfirmedKitchen(order) {
    if (!order || isUnpaidOnlineUpi(order)) return false;
    if (order.status === 'confirmed') return true;
    return order.paymentMethod !== 'counter' && order.status === 'pending';
}

export function isActionablePending(order) {
    if (isUnconfirmedCounter(order) || isConfirmedKitchen(order)) return true;
    return order?.paymentMethod === 'upi' && order?.paymentStatus === 'claimed' && order?.status !== 'cancelled';
}

export function formatElapsedTime(isoDate, nowMs) {
    if (!isoDate) return 'Just now';
    const diffSec = Math.max(0, Math.floor((nowMs - new Date(isoDate).getTime()) / 1000));
    if (diffSec < 60) return 'Just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} min${diffMin === 1 ? '' : 's'} ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr} hr${diffHr === 1 ? '' : 's'} ago`;
    const diffDays = Math.floor(diffHr / 24);
    return `${diffDays} day${diffDays === 1 ? '' : 's'} ago`;
}

export function playNewOrderChime() {
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
        const ctx = new AudioCtx();
        const now = ctx.currentTime;
        const notes = [587.33, 880]; // D5 -> A5 chime
        notes.forEach((freq, index) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(freq, now + index * 0.12);
            gain.gain.setValueAtTime(0.001, now + index * 0.12);
            gain.gain.exponentialRampToValueAtTime(0.14, now + index * 0.12 + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, now + index * 0.12 + 0.28);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(now + index * 0.12);
            osc.stop(now + index * 0.12 + 0.3);
        });
    } catch {
        // Ignore browser autoplay restrictions before user interaction
    }
}
