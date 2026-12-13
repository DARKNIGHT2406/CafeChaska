import { ensureSchema, getSql } from '@/lib/db';
import { validateCafeName } from '@/lib/cafeValidation';

export function mapCafeProfile(row) {
    if (!row) return null;
    return {
        id: row.id,
        slug: row.slug,
        name: row.name || row.slug,
        theme: row.theme || 'japandi',
        upiId: row.upi_id || '',
        upiPayeeName: row.upi_payee_name || row.name || row.slug,
        upiEnabled: Boolean(row.upi_id),
        createdAt: row.created_at,
    };
}

export async function getCafeBySlug(slug) {
    if (!slug) return null;
    await ensureSchema();
    const sql = getSql();
    const rows = await sql`
        SELECT id, slug, name, theme, upi_id, upi_payee_name, created_at
        FROM cafes
        WHERE slug = ${slug}
        LIMIT 1
    `;
    return mapCafeProfile(rows[0]);
}

export async function updateCafeProfileName(slug, rawName) {
    const check = validateCafeName(rawName);
    if (!check.valid) {
        return { error: check.error, status: 400 };
    }

    await ensureSchema();
    const sql = getSql();
    const rows = await sql`
        UPDATE cafes
        SET name = ${check.name}
        WHERE slug = ${slug}
        RETURNING id, slug, name, theme, upi_id, upi_payee_name, created_at
    `;

    if (rows.length === 0) {
        return { error: 'Cafe not found', status: 404 };
    }

    return { cafe: mapCafeProfile(rows[0]) };
}
