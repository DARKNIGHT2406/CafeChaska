export const AUDIT_ACTION_LABELS: Record<string, string> = {
    platform_update_qr_quota: 'QR Quota Updated',
    platform_update_cafe_metadata: 'Cafe Profile Updated',
    platform_suspend_cafe: 'Cafe Suspended',
    platform_reactivate_cafe: 'Cafe Reactivated',
    platform_change_plan: 'Plan Changed',
    platform_extend_trial: 'Trial Extended',
    revert: 'Revert Applied',
    platform_add_cafe: 'Cafe Provisioned',
    platform_create_cafe_user: 'Cafe User Created',
    platform_update_cafe_user: 'Cafe User Updated',
    platform_generate_reset_link: 'Reset Link Issued',
    platform_login_success: 'Admin Login',
    platform_login_failed: 'Failed Login',
    platform_2fa_enabled: '2FA Enabled',
    platform_2fa_disabled: '2FA Disabled',
    platform_2fa_recovery_used: '2FA Recovery Used',
    platform_create_admin: 'Platform Admin Created',
    platform_update_admin: 'Platform Admin Updated',
};

export function formatAuditActionLabel(action: string): string {
    return AUDIT_ACTION_LABELS[action] || action.replace(/^platform_/, '').replace(/_/g, ' ');
}

export function formatInrFromPaise(paise: number | string | null | undefined): string {
    const numPaise = Number(paise || 0);
    if (!Number.isFinite(numPaise)) return '₹0.00';
    const negative = numPaise < 0;
    const absPaise = Math.round(Math.abs(numPaise));
    const whole = Math.floor(absPaise / 100);
    const frac = String(absPaise % 100).padStart(2, '0');
    const formattedWhole = whole.toLocaleString('en-IN');
    return `${negative ? '-' : ''}₹${formattedWhole}.${frac}`;
}

export function formatAuditDiffLines(
    beforeState: Record<string, unknown> | null | undefined,
    afterState: Record<string, unknown> | null | undefined
): { key: string; before: string; after: string }[] {
    if (!beforeState && !afterState) return [];
    const beforeObj = beforeState && typeof beforeState === 'object' ? beforeState : {};
    const afterObj = afterState && typeof afterState === 'object' ? afterState : {};
    const keys = Array.from(new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)]));
    const lines: { key: string; before: string; after: string }[] = [];

    for (const key of keys) {
        const bVal = beforeObj[key];
        const aVal = afterObj[key];
        const bStr = formatDiffScalar(key, bVal);
        const aStr = formatDiffScalar(key, aVal);
        if (bStr !== aStr) {
            lines.push({ key, before: bStr, after: aStr });
        }
    }

    if (lines.length === 0) {
        for (const key of keys.slice(0, 4)) {
            lines.push({
                key,
                before: formatDiffScalar(key, beforeObj[key]),
                after: formatDiffScalar(key, afterObj[key]),
            });
        }
    }

    return lines;
}

function formatDiffScalar(key: string, value: unknown): string {
    if (value === null || value === undefined || value === '') return '—';
    if (key === 'logoUrl' && typeof value === 'string' && value.startsWith('data:')) {
        return `[data URL (${value.length} chars)]`;
    }
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
        const d = new Date(value);
        if (!Number.isNaN(d.getTime())) {
            return d.toLocaleString('en-IN', {
                timeZone: 'Asia/Kolkata',
                dateStyle: 'medium',
                timeStyle: 'short',
            });
        }
    }
    return String(value);
}
