import { ensureSchema, getSql } from '@/lib/db';
import { validateCafeAddress, validateCafeLogoUrl, validateCafeName } from '@/lib/cafeValidation';
import { validateGstConfig } from '@/lib/gst';
import { deleteOwnedCafeBlobsBestEffort, isOwnedCafeBlobUrl } from '@/lib/uploadMagicBytes';

export function mapCafeProfile(row) {
    if (!row) return null;
    const logoUrl = row.logo_url || null;
    return {
        id: row.id,
        slug: row.slug,
        name: row.name || row.slug,
        address: String(row.address || ''),
        logoUrl,
        logo_url: logoUrl,
        theme: row.theme || 'japandi',
        upiId: row.upi_id || '',
        upiPayeeName: row.upi_payee_name || row.name || row.slug,
        upiEnabled: Boolean(row.upi_id),
        orderCodeEnabled: Boolean(row.order_code_enabled),
        gstEnabled: Boolean(row.gst_enabled),
        gstin: row.gstin || '',
        gstRate: row.gst_rate !== undefined && row.gst_rate !== null ? Number(row.gst_rate) : 5,
        recipeInventoryEnabled: Boolean(row.recipe_inventory_enabled),
        createdAt: row.created_at,
    };
}

export async function getCafeBySlug(slug) {
    if (!slug) return null;
    await ensureSchema();
    const sql = getSql();
    let rows;
    try {
        rows = await sql`
            SELECT id, slug, name, COALESCE(address, '') AS address, logo_url, theme, upi_id, upi_payee_name,
                   COALESCE(order_code_enabled, false) AS order_code_enabled,
                   COALESCE(gst_enabled, false) AS gst_enabled,
                   COALESCE(gstin, '') AS gstin,
                   COALESCE(gst_rate, 5) AS gst_rate,
                   COALESCE(recipe_inventory_enabled, false) AS recipe_inventory_enabled,
                   created_at
            FROM cafes
            WHERE slug = ${slug}
            LIMIT 1
        `;
    } catch (err) {
        if (err?.code !== '42703') throw err;
        try {
            rows = await sql`
                SELECT id, slug, name, logo_url, theme, upi_id, upi_payee_name,
                       COALESCE(order_code_enabled, false) AS order_code_enabled,
                       COALESCE(gst_enabled, false) AS gst_enabled,
                       COALESCE(gstin, '') AS gstin,
                       COALESCE(gst_rate, 5) AS gst_rate,
                       COALESCE(recipe_inventory_enabled, false) AS recipe_inventory_enabled,
                       created_at
                FROM cafes
                WHERE slug = ${slug}
                LIMIT 1
            `;
        } catch (err2) {
            if (err2?.code !== '42703') throw err2;
            try {
                rows = await sql`
                    SELECT id, slug, name, COALESCE(address, '') AS address, logo_url, theme, upi_id, upi_payee_name,
                           COALESCE(order_code_enabled, false) AS order_code_enabled,
                           COALESCE(gst_enabled, false) AS gst_enabled,
                           COALESCE(gstin, '') AS gstin,
                           COALESCE(gst_rate, 5) AS gst_rate,
                           created_at
                    FROM cafes
                    WHERE slug = ${slug}
                    LIMIT 1
                `;
            } catch (err3) {
                if (err3?.code !== '42703') throw err3;
                rows = await sql`
                    SELECT id, slug, name, logo_url, theme, upi_id, upi_payee_name,
                           COALESCE(order_code_enabled, false) AS order_code_enabled,
                           COALESCE(gst_enabled, false) AS gst_enabled,
                           COALESCE(gstin, '') AS gstin,
                           COALESCE(gst_rate, 5) AS gst_rate,
                           created_at
                    FROM cafes
                    WHERE slug = ${slug}
                    LIMIT 1
                `;
            }
        }
    }
    return mapCafeProfile(rows[0]);
}

export async function updateCafeProfile(slug, { name, address, logoUrl, orderCodeEnabled, gstEnabled, gstin, gstRate, recipeInventoryEnabled }) {
    let nextName = null;
    if (name !== undefined) {
        const nameCheck = validateCafeName(name);
        if (!nameCheck.valid) {
            return { error: nameCheck.error, status: 400 };
        }
        nextName = nameCheck.name;
    }

    const hasAddressUpdate = address !== undefined;
    let nextAddress = '';
    if (hasAddressUpdate) {
        const addrCheck = validateCafeAddress(address);
        if (!addrCheck.valid) {
            return { error: addrCheck.error, status: 400 };
        }
        nextAddress = addrCheck.address;
    }

    const hasLogoUpdate = logoUrl !== undefined;
    let nextLogoUrl = null;
    let previousLogoUrl = null;
    if (hasLogoUpdate) {
        const logoCheck = validateCafeLogoUrl(logoUrl);
        if (!logoCheck.valid) {
            return { error: logoCheck.error, status: 400 };
        }
        nextLogoUrl = logoCheck.logoUrl;
        const curLogo = await getCafeBySlug(slug);
        if (curLogo?.logoUrl && isOwnedCafeBlobUrl(curLogo.logoUrl, slug) && curLogo.logoUrl !== nextLogoUrl) {
            previousLogoUrl = curLogo.logoUrl;
        }
    }

    const hasOrderCodeUpdate = orderCodeEnabled !== undefined;
    if (hasOrderCodeUpdate && typeof orderCodeEnabled !== 'boolean') {
        return { error: 'orderCodeEnabled must be a boolean', status: 400 };
    }
    const nextOrderCodeEnabled = Boolean(orderCodeEnabled);

    const hasRecipeInventoryUpdate = recipeInventoryEnabled !== undefined;
    if (hasRecipeInventoryUpdate && typeof recipeInventoryEnabled !== 'boolean') {
        return { error: 'recipeInventoryEnabled must be a boolean', status: 400 };
    }
    const nextRecipeInventoryEnabled = Boolean(recipeInventoryEnabled);

    const hasGstUpdate = gstEnabled !== undefined || gstin !== undefined || gstRate !== undefined;
    let nextGstEnabled = false;
    let nextGstin = '';
    let nextGstRate = 5;

    if (hasGstUpdate) {
        const existing = await getCafeBySlug(slug);
        if (!existing) {
            return { error: 'Cafe not found', status: 404 };
        }
        const gstCheck = validateGstConfig({
            gstEnabled: gstEnabled !== undefined ? gstEnabled : existing.gstEnabled,
            gstin: gstin !== undefined ? gstin : existing.gstin,
            gstRate: gstRate !== undefined ? gstRate : existing.gstRate,
        });
        if (!gstCheck.valid) {
            return { error: gstCheck.error, status: 400 };
        }
        nextGstEnabled = gstCheck.gstEnabled;
        nextGstin = gstCheck.gstin;
        nextGstRate = gstCheck.gstRate;
    }

    if (nextName === null && !hasAddressUpdate && !hasLogoUpdate && !hasOrderCodeUpdate && !hasGstUpdate && !hasRecipeInventoryUpdate) {
        return { error: 'Nothing to update', status: 400 };
    }

    await ensureSchema();
    const sql = getSql();
    let rows;
    if (hasRecipeInventoryUpdate) {
        try {
            rows = await sql`
                UPDATE cafes
                SET
                    name = COALESCE(${nextName}, name),
                    logo_url = CASE WHEN ${hasLogoUpdate} THEN ${nextLogoUrl} ELSE logo_url END,
                    order_code_enabled = CASE WHEN ${hasOrderCodeUpdate} THEN ${nextOrderCodeEnabled} ELSE order_code_enabled END,
                    gst_enabled = CASE WHEN ${hasGstUpdate} THEN ${nextGstEnabled} ELSE gst_enabled END,
                    gstin = CASE WHEN ${hasGstUpdate} THEN ${nextGstin} ELSE gstin END,
                    gst_rate = CASE WHEN ${hasGstUpdate} THEN ${nextGstRate} ELSE gst_rate END,
                    recipe_inventory_enabled = ${nextRecipeInventoryEnabled}
                WHERE slug = ${slug}
                RETURNING id, slug, name, logo_url, theme, upi_id, upi_payee_name,
                          COALESCE(order_code_enabled, false) AS order_code_enabled,
                          COALESCE(gst_enabled, false) AS gst_enabled,
                          COALESCE(gstin, '') AS gstin,
                          COALESCE(gst_rate, 5) AS gst_rate,
                          COALESCE(recipe_inventory_enabled, false) AS recipe_inventory_enabled,
                          created_at
            `;
        } catch (err) {
            if (err?.code === '42703') {
                return { error: 'Recipe auto-deduction requires database migration 012. Please run npm run migrate first.', status: 503 };
            }
            throw err;
        }
        if (hasAddressUpdate) {
            try {
                await sql`UPDATE cafes SET address = ${nextAddress} WHERE slug = ${slug}`;
            } catch (addrErr) {
                if (addrErr?.code === '42703') {
                    return { error: 'Cafe address column requires database migration 009. Please run npm run migrate first.', status: 503 };
                }
                throw addrErr;
            }
        }
        const refreshed = await getCafeBySlug(slug);
        if (refreshed && previousLogoUrl) {
            await deleteOwnedCafeBlobsBestEffort({
                urls: [previousLogoUrl],
                cafeSlug: slug,
                excludeUrls: refreshed.logoUrl ? [refreshed.logoUrl] : [],
            });
        }
        return refreshed ? { cafe: refreshed } : { error: 'Cafe not found', status: 404 };
    } else if (hasAddressUpdate) {
        try {
            rows = await sql`
                UPDATE cafes
                SET
                    name = COALESCE(${nextName}, name),
                    address = ${nextAddress},
                    logo_url = CASE WHEN ${hasLogoUpdate} THEN ${nextLogoUrl} ELSE logo_url END,
                    order_code_enabled = CASE WHEN ${hasOrderCodeUpdate} THEN ${nextOrderCodeEnabled} ELSE order_code_enabled END,
                    gst_enabled = CASE WHEN ${hasGstUpdate} THEN ${nextGstEnabled} ELSE gst_enabled END,
                    gstin = CASE WHEN ${hasGstUpdate} THEN ${nextGstin} ELSE gstin END,
                    gst_rate = CASE WHEN ${hasGstUpdate} THEN ${nextGstRate} ELSE gst_rate END
                WHERE slug = ${slug}
                RETURNING id, slug, name, COALESCE(address, '') AS address, logo_url, theme, upi_id, upi_payee_name,
                          COALESCE(order_code_enabled, false) AS order_code_enabled,
                          COALESCE(gst_enabled, false) AS gst_enabled,
                          COALESCE(gstin, '') AS gstin,
                          COALESCE(gst_rate, 5) AS gst_rate,
                          created_at
            `;
        } catch (err) {
            if (err?.code === '42703') {
                return { error: 'Cafe address column requires database migration 009. Please run npm run migrate first.', status: 503 };
            }
            throw err;
        }
    } else {
        try {
            rows = await sql`
                UPDATE cafes
                SET
                    name = COALESCE(${nextName}, name),
                    logo_url = CASE WHEN ${hasLogoUpdate} THEN ${nextLogoUrl} ELSE logo_url END,
                    order_code_enabled = CASE WHEN ${hasOrderCodeUpdate} THEN ${nextOrderCodeEnabled} ELSE order_code_enabled END,
                    gst_enabled = CASE WHEN ${hasGstUpdate} THEN ${nextGstEnabled} ELSE gst_enabled END,
                    gstin = CASE WHEN ${hasGstUpdate} THEN ${nextGstin} ELSE gstin END,
                    gst_rate = CASE WHEN ${hasGstUpdate} THEN ${nextGstRate} ELSE gst_rate END
                WHERE slug = ${slug}
                RETURNING id, slug, name, COALESCE(address, '') AS address, logo_url, theme, upi_id, upi_payee_name,
                          COALESCE(order_code_enabled, false) AS order_code_enabled,
                          COALESCE(gst_enabled, false) AS gst_enabled,
                          COALESCE(gstin, '') AS gstin,
                          COALESCE(gst_rate, 5) AS gst_rate,
                          created_at
            `;
        } catch (err) {
            if (err?.code !== '42703') throw err;
            rows = await sql`
                UPDATE cafes
                SET
                    name = COALESCE(${nextName}, name),
                    logo_url = CASE WHEN ${hasLogoUpdate} THEN ${nextLogoUrl} ELSE logo_url END,
                    order_code_enabled = CASE WHEN ${hasOrderCodeUpdate} THEN ${nextOrderCodeEnabled} ELSE order_code_enabled END,
                    gst_enabled = CASE WHEN ${hasGstUpdate} THEN ${nextGstEnabled} ELSE gst_enabled END,
                    gstin = CASE WHEN ${hasGstUpdate} THEN ${nextGstin} ELSE gstin END,
                    gst_rate = CASE WHEN ${hasGstUpdate} THEN ${nextGstRate} ELSE gst_rate END
                WHERE slug = ${slug}
                RETURNING id, slug, name, logo_url, theme, upi_id, upi_payee_name,
                          COALESCE(order_code_enabled, false) AS order_code_enabled,
                          COALESCE(gst_enabled, false) AS gst_enabled,
                          COALESCE(gstin, '') AS gstin,
                          COALESCE(gst_rate, 5) AS gst_rate,
                          created_at
            `;
        }
    }

    if (rows.length === 0) {
        return { error: 'Cafe not found', status: 404 };
    }

    const updatedCafe = mapCafeProfile(rows[0]);
    if (previousLogoUrl) {
        await deleteOwnedCafeBlobsBestEffort({
            urls: [previousLogoUrl],
            cafeSlug: slug,
            excludeUrls: updatedCafe?.logoUrl ? [updatedCafe.logoUrl] : [],
        });
    }
    return { cafe: updatedCafe };
}

export async function updateCafeProfileName(slug, rawName) {
    return updateCafeProfile(slug, { name: rawName });
}
