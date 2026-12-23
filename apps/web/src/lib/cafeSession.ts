import { isBillingEnabled, loadCafeEntitlement } from '@/lib/billing';
import { getCafeBySlug } from '@/lib/cafeSettings';
import { ensureSchema, getSql } from '@/lib/db';
import { deriveDailyOrderCode } from '@/lib/orderCode';
import { normalizeRole } from '@/lib/permissions';
import { getTokenVersionFromPayload, verifyJwtToken } from '@/lib/serverAuth';

export function isMissingSchemaPart(err: unknown): boolean {
    const record = err && typeof err === 'object' ? (err as { code?: string; message?: string }) : {};
    const code = record.code;
    const msg = String(record.message || '').toLowerCase();
    return code === '42P01' || code === '42703' || (msg.includes('relation') && msg.includes('does not exist'));
}

export async function loadAuthenticatedCafeSession(cafeSlug: string, token: string | undefined) {
    try {
        if (!token) return null;

        const decoded = verifyJwtToken(token) as Record<string, any>;
        const tokenSlug = decoded?.cafeSlug || decoded?.cafe?.slug;
        const tokenRole = normalizeRole(decoded?.role || 'owner');
        const userId = decoded?.userId || (tokenSlug ? `owner-${tokenSlug}` : '');
        const tokenVersion = getTokenVersionFromPayload(decoded);
        if (tokenSlug !== cafeSlug || !tokenRole || !userId || tokenVersion === null) return null;

        await ensureSchema();
        const sql = getSql();

        let userRow: Record<string, any> | null = null;
        let cafeUsersMissing = false;
        try {
            const userRows = await sql`
                SELECT id, cafe_id, name, username, email, email_verified_at, phone, role,
                       is_active, must_change_password,
                       COALESCE(email_verification_required, false) AS email_verification_required,
                       COALESCE(token_version, 1) AS token_version
                FROM cafe_users
                WHERE id = ${userId} AND cafe_id = ${cafeSlug}
                LIMIT 1
            `;
            userRow = userRows[0] || null;
        } catch (err) {
            const errCode = err && typeof err === 'object' ? (err as { code?: string }).code : undefined;
            if (errCode === '42703') {
                try {
                    const pre007Rows = await sql`
                        SELECT id, cafe_id, name, username, email, email_verified_at, phone, role,
                               is_active, must_change_password, COALESCE(token_version, 1) AS token_version
                        FROM cafe_users
                        WHERE id = ${userId} AND cafe_id = ${cafeSlug}
                        LIMIT 1
                    `;
                    userRow = pre007Rows[0] || null;
                } catch (err2) {
                    const err2Code = err2 && typeof err2 === 'object' ? (err2 as { code?: string }).code : undefined;
                    if (err2Code === '42703') {
                        const pre004Rows = await sql`
                            SELECT id, cafe_id, name, username, email, role,
                                   is_active, must_change_password, COALESCE(token_version, 1) AS token_version
                            FROM cafe_users
                            WHERE id = ${userId} AND cafe_id = ${cafeSlug}
                            LIMIT 1
                        `;
                        userRow = pre004Rows[0] || null;
                    } else {
                        throw err2;
                    }
                }
            } else if (isMissingSchemaPart(err)) {
                cafeUsersMissing = true;
            } else {
                throw err;
            }
        }

        let user: Record<string, any> | null = null;
        if (userRow) {
            if (userRow.is_active === false || Number(userRow.token_version) !== tokenVersion) {
                return null;
            }
            const liveRole = normalizeRole(userRow.role);
            if (!liveRole) return null;
            user = {
                id: userRow.id,
                cafeId: userRow.cafe_id,
                name: userRow.name,
                username: userRow.username,
                email: userRow.email || null,
                emailVerified: Boolean(userRow.email_verified_at),
                emailVerificationRequired: Boolean(userRow.email_verification_required && !userRow.email_verified_at),
                phone: userRow.phone || '',
                role: liveRole,
                isActive: true,
                mustChangePassword: Boolean(userRow.must_change_password),
                tokenVersion: Number(userRow.token_version),
            };
        } else if (
            tokenRole === 'owner' &&
            (cafeUsersMissing || !decoded?.userId || userId === `owner-${cafeSlug}`)
        ) {
            if (!cafeUsersMissing) {
                const existingOwner = await sql`
                    SELECT id FROM cafe_users
                    WHERE cafe_id = ${cafeSlug} AND username = 'owner'
                    LIMIT 1
                `;
                if (existingOwner.length > 0) {
                    return null;
                }
            }
            const rows = await sql`
                SELECT COALESCE(token_version, 1) AS token_version
                FROM cafes
                WHERE slug = ${cafeSlug}
                LIMIT 1
            `;
            if (rows.length === 0 || Number(rows[0].token_version) !== tokenVersion) {
                return null;
            }
            user = {
                id: `owner-${cafeSlug}`,
                cafeId: cafeSlug,
                name: decoded?.name || cafeSlug,
                username: 'owner',
                email: null,
                role: 'owner',
                isActive: true,
                mustChangePassword: false,
                tokenVersion: Number(rows[0].token_version),
            };
        } else {
            return null;
        }

        const cafeData = await getCafeBySlug(cafeSlug);
        if (!cafeData) return null;
        const dailyOrderCode =
            cafeData.orderCodeEnabled && !user.mustChangePassword && !user.emailVerificationRequired
                ? deriveDailyOrderCode(cafeData.slug)
                : null;
        const cafe = { ...cafeData, dailyOrderCode };

        const billingEnabled = isBillingEnabled();
        let entitlement: Record<string, any> | null = null;
        if (billingEnabled) {
            try {
                const loaded = await loadCafeEntitlement(sql as never, cafeSlug);
                entitlement = loaded?.entitlement || null;
            } catch (billingErr) {
                if (!isMissingSchemaPart(billingErr)) throw billingErr;
            }
        }
        return { cafe, user, billingEnabled, entitlement };
    } catch {
        return null;
    }
}
