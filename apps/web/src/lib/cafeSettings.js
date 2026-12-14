import { ensureSchema, getSql } from '@/lib/db';
import { validateCafeLogoUrl, validateCafeName } from '@/lib/cafeValidation';

export function mapCafeProfile(row) {
    if (!row) return null;
    const logoUrl = row.logo_url || null;
    return {
        id: row.id,
        slug: row.slug,
        name: row.name || row.slug,
        logoUrl,
        logo_url: logoUrl,
        theme: row.theme || 'japandi',
        upiId: row.upi_id || '',
        upiPayeeName: row.upi_payee_name || row.name || row.slug,
        upiEnabled: Boolean(row.upi_id),
        orderCodeEnabled: Boolean(row.order_code_enabled),
        createdAt: row.created_at,
    };
}

export async function getCafeBySlug(slug) {
    if (!slug) return null;
    await ensureSchema();
    const sql = getSql();
    const rows = await sql`
        SELECT id, slug, name, logo_url, theme, upi_id, upi_payee_name, COALESCE(order_code_enabled, false) AS order_code_enabled, created_at
        FROM cafes
        WHERE slug = ${slug}
        LIMIT 1
    `;
    return mapCafeProfile(rows[0]);
}

export async function updateCafeProfile(slug, { name, logoUrl, orderCodeEnabled }) {
    let nextName = null;
    if (name !== undefined) {
        const nameCheck = validateCafeName(name);
        if (!nameCheck.valid) {
            return { error: nameCheck.error, status: 400 };
        }
        nextName = nameCheck.name;
    }

    const hasLogoUpdate = logoUrl !== undefined;
    let nextLogoUrl = null;
    if (hasLogoUpdate) {
        const logoCheck = validateCafeLogoUrl(logoUrl);
        if (!logoCheck.valid) {
            return { error: logoCheck.error, status: 400 };
        }
        nextLogoUrl = logoCheck.logoUrl;
    }

    const hasOrderCodeUpdate = orderCodeEnabled !== undefined;
    if (hasOrderCodeUpdate && typeof orderCodeEnabled !== 'boolean') {
        return { error: 'orderCodeEnabled must be a boolean', status: 400 };
    }
    const nextOrderCodeEnabled = Boolean(orderCodeEnabled);

    if (nextName === null && !hasLogoUpdate && !hasOrderCodeUpdate) {
        return { error: 'Nothing to update', status: 400 };
    }

    await ensureSchema();
    const sql = getSql();
    const rows = await sql`
        UPDATE cafes
        SET
            name = COALESCE(${nextName}, name),
            logo_url = CASE WHEN ${hasLogoUpdate} THEN ${nextLogoUrl} ELSE logo_url END,
            order_code_enabled = CASE WHEN ${hasOrderCodeUpdate} THEN ${nextOrderCodeEnabled} ELSE order_code_enabled END
        WHERE slug = ${slug}
        RETURNING id, slug, name, logo_url, theme, upi_id, upi_payee_name, COALESCE(order_code_enabled, false) AS order_code_enabled, created_at
    `;

    if (rows.length === 0) {
        return { error: 'Cafe not found', status: 404 };
    }

    return { cafe: mapCafeProfile(rows[0]) };
}

export async function updateCafeProfileName(slug, rawName) {
    return updateCafeProfile(slug, { name: rawName });
}
