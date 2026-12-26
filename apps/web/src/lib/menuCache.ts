import { isCafeAcceptingCustomerOrders } from '@/lib/billing';

const DEFAULT_MENU_CACHE_SECONDS = 30;
const MAX_MENU_CACHE_SECONDS = 3600;

export function getMenuCacheSeconds(): number {
    const raw = process.env.MENU_CACHE_SECONDS;
    if (raw === undefined || raw === null || String(raw).trim() === '') {
        return DEFAULT_MENU_CACHE_SECONDS;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
        return DEFAULT_MENU_CACHE_SECONDS;
    }
    return Math.min(Math.floor(parsed), MAX_MENU_CACHE_SECONDS);
}

export function isFreshOrAuthenticatedMenuRequest(request: Request): boolean {
    try {
        const url = new URL(request.url);
        if (url.searchParams.get('fresh') === '1') {
            return true;
        }
    } catch {
        // Ignore unparseable URL
    }

    if (request.headers.get('x-cafe-fresh') === '1') {
        return true;
    }
    if (request.headers.get('authorization')) {
        return true;
    }

    const cookieHeader = request.headers.get('cookie') || '';
    if (/(?:^|;\s*)(?:token|platform_token)=([^;]+)/.test(cookieHeader)) {
        return true;
    }

    return false;
}

export async function canCachePublicCafeMenu(
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, unknown>[]>,
    cafeSlug: string
): Promise<boolean> {
    if (!cafeSlug) return false;
    try {
        return await isCafeAcceptingCustomerOrders(sql, cafeSlug);
    } catch {
        return false;
    }
}

export function buildMenuCacheHeaders({
    isFreshOrAuth,
    canCache,
    cacheSeconds = getMenuCacheSeconds(),
}: {
    isFreshOrAuth: boolean;
    canCache: boolean;
    cacheSeconds?: number;
}): Record<string, string> {
    if (isFreshOrAuth) {
        return { 'Cache-Control': 'private, no-store' };
    }
    if (!canCache || cacheSeconds <= 0) {
        return { 'Cache-Control': 'no-store' };
    }
    const swrSeconds = cacheSeconds * 2;
    return {
        'Cache-Control': `public, s-maxage=${cacheSeconds}, stale-while-revalidate=${swrSeconds}`,
    };
}
