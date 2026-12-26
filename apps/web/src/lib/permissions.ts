export type CafeRole = 'owner' | 'manager' | 'staff';

export const CAFE_ROLES: readonly CafeRole[] = ['owner', 'manager', 'staff'] as const;

export const PERMISSIONS = {
    ORDERS_VIEW: 'orders:view',
    ORDERS_MANAGE: 'orders:manage',
    MENU_READ: 'menu:read',
    MENU_AVAILABILITY: 'menu:availability',
    MENU_MANAGE: 'menu:manage',
    CATEGORIES_MANAGE: 'categories:manage',
    TABLES_VIEW: 'tables:view',
    TABLES_MANAGE: 'tables:manage',
    UPLOAD_MEDIA: 'media:upload',
    DASHBOARD_VIEW: 'dashboard:view',
    SETTINGS_VIEW: 'settings:view',
    SETTINGS_MANAGE: 'settings:manage',
    UPI_MANAGE: 'upi:manage',
    PASSWORD_OWNER_CHANGE: 'password:owner',
    TEAM_MANAGE: 'team:manage',
    BILLING_MANAGE: 'billing:manage',
    INVENTORY_MANAGE: 'inventory:manage',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

const ROLE_PERMISSION_MAP: Record<CafeRole, ReadonlySet<Permission>> = {
    owner: new Set<Permission>(Object.values(PERMISSIONS)),
    manager: new Set<Permission>([
        PERMISSIONS.ORDERS_VIEW,
        PERMISSIONS.ORDERS_MANAGE,
        PERMISSIONS.MENU_READ,
        PERMISSIONS.MENU_AVAILABILITY,
        PERMISSIONS.MENU_MANAGE,
        PERMISSIONS.CATEGORIES_MANAGE,
        PERMISSIONS.TABLES_VIEW,
        PERMISSIONS.TABLES_MANAGE,
        PERMISSIONS.UPLOAD_MEDIA,
        PERMISSIONS.DASHBOARD_VIEW,
        PERMISSIONS.INVENTORY_MANAGE,
    ]),
    staff: new Set<Permission>([
        PERMISSIONS.ORDERS_VIEW,
        PERMISSIONS.ORDERS_MANAGE,
        PERMISSIONS.MENU_READ,
        PERMISSIONS.MENU_AVAILABILITY,
    ]),
};

export function normalizeRole(raw: unknown): CafeRole | null {
    const clean = String(raw || '').trim().toLowerCase();
    if (clean === 'owner' || clean === 'manager' || clean === 'staff') {
        return clean;
    }
    return null;
}

export function hasPermission(role: unknown, permission: Permission | undefined): boolean {
    if (!permission) return true;
    const normalized = normalizeRole(role);
    if (!normalized) return false;
    return ROLE_PERMISSION_MAP[normalized].has(permission);
}

export function formatVerifiedByActor(user: { id?: string; name?: string; username?: string } | null | undefined, fallbackSlug = ''): string {
    const name = String(user?.name || user?.username || fallbackSlug || 'staff').trim().slice(0, 60);
    const id = String(user?.id || '').trim().slice(0, 64);
    return id ? `${name} (${id})` : name;
}

export function getDefaultRouteForRole(cafeSlug: string, role: unknown): string {
    const normalized = normalizeRole(role);
    if (normalized === 'staff') {
        return `/${cafeSlug}/order-management`;
    }
    return `/${cafeSlug}/dashboard`;
}
