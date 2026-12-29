import { getSql } from '@/lib/db';

export const DEFAULT_BASE_QR_LIMIT = 20;
export const DEFAULT_EXTRA_QR_QUOTA = 0;

export interface CafeQrQuota {
    baseQrLimit: number;
    extraQrQuota: number;
    effectiveQrLimit: number;
    quotaSchemaReady: boolean;
}

/**
 * Loads `base_qr_limit` and `extra_qr_quota` for a cafe, falling back gracefully
 * to `20 + 0 = 20` if migration `015_cafe_qr_quota.sql` has not been applied yet (`42703`).
 */
export async function getCafeQrQuota(
    sql: ReturnType<typeof getSql>,
    cafeSlug: string
): Promise<CafeQrQuota> {
    try {
        const rows = await sql`
            SELECT
                COALESCE(base_qr_limit, 20)::int AS base_qr_limit,
                COALESCE(extra_qr_quota, 0)::int AS extra_qr_quota
            FROM cafes
            WHERE slug = ${cafeSlug}
            LIMIT 1
        `;
        const row = rows[0];
        const baseQrLimit = Math.max(1, Number(row?.base_qr_limit ?? DEFAULT_BASE_QR_LIMIT));
        const extraQrQuota = Math.max(0, Number(row?.extra_qr_quota ?? DEFAULT_EXTRA_QR_QUOTA));
        return {
            baseQrLimit,
            extraQrQuota,
            effectiveQrLimit: baseQrLimit + extraQrQuota,
            quotaSchemaReady: true,
        };
    } catch (err: unknown) {
        const pgErr = err as { code?: string };
        if (pgErr?.code !== '42703') throw err;
        return {
            baseQrLimit: DEFAULT_BASE_QR_LIMIT,
            extraQrQuota: DEFAULT_EXTRA_QR_QUOTA,
            effectiveQrLimit: DEFAULT_BASE_QR_LIMIT + DEFAULT_EXTRA_QR_QUOTA,
            quotaSchemaReady: false,
        };
    }
}
