import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import {
    formatIsoDateOnly,
    normalizeInventoryDate,
    normalizeInventoryItemKey,
    normalizeInventoryUnit,
    roundStock,
    sanitizeInventoryText,
    validateAndComputeInventory,
} from '@/lib/inventory';
import { PERMISSIONS } from '@/lib/permissions';
import { getClientIp } from '@/lib/rateLimit';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

function mapInventoryRow(row) {
    return {
        id: String(row.id),
        cafeId: String(row.cafe_id),
        entryDate: formatIsoDateOnly(row.entry_date),
        itemName: String(row.item_name),
        itemKey: String(row.item_key),
        unit: String(row.unit),
        openingStock: roundStock(row.opening_stock),
        purchasedStock: roundStock(row.purchased_stock),
        closingStock: roundStock(row.closing_stock),
        usedStock: roundStock(row.used_stock),
        closingOverAvailable: Boolean(row.closing_over_available),
        notes: String(row.notes || ''),
        updatedBy: String(row.updated_by || ''),
        updatedAt: row.updated_at || null,
    };
}

function isMissingInventoryTableError(err) {
    return err?.code === '42P01' || String(err?.message || '').toLowerCase().includes('daily_inventory');
}

export async function GET(request, context) {
    try {
        const { cafeId } = await context.params;
        const auth = await requireAuth(request, { cafeId, permission: PERMISSIONS.INVENTORY_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        const { searchParams } = new URL(request.url);
        const targetDate = normalizeInventoryDate(searchParams.get('date'));
        if (!targetDate) {
            return NextResponse.json({ message: 'Invalid date format (expected YYYY-MM-DD)' }, { status: 400 });
        }

        const rawHistoryLimit = Number(searchParams.get('limit') || 200);
        const historyLimit = Number.isInteger(rawHistoryLimit) && rawHistoryLimit > 0 ? Math.min(rawHistoryLimit, 500) : 200;

        await ensureSchema();
        const sql = getSql();

        const [dayRows, carryRows, historyRows] = await Promise.all([
            sql`
                SELECT id, cafe_id, entry_date::text AS entry_date, item_name, item_key, unit,
                       opening_stock, purchased_stock, closing_stock, used_stock,
                       closing_over_available, notes, updated_by, updated_at
                FROM daily_inventory
                WHERE cafe_id = ${cafeId} AND entry_date = ${targetDate}::date
                ORDER BY item_name ASC
            `,
            sql`
                SELECT DISTINCT ON (item_key)
                       item_key, item_name, unit, closing_stock, entry_date::text AS entry_date
                FROM daily_inventory
                WHERE cafe_id = ${cafeId} AND entry_date < ${targetDate}::date
                ORDER BY item_key ASC, entry_date DESC
            `,
            sql`
                SELECT id, cafe_id, entry_date::text AS entry_date, item_name, item_key, unit,
                       opening_stock, purchased_stock, closing_stock, used_stock,
                       closing_over_available, notes, updated_by, updated_at
                FROM daily_inventory
                WHERE cafe_id = ${cafeId}
                ORDER BY entry_date DESC, item_name ASC
                LIMIT ${historyLimit}
            `,
        ]);

        const dayMap = new Map(dayRows.map((r) => [String(r.item_key), r]));
        const suggestedItems = carryRows.map((r) => ({
            itemKey: String(r.item_key),
            itemName: String(r.item_name),
            unit: String(r.unit),
            previousClosingStock: roundStock(r.closing_stock),
            previousDate: formatIsoDateOnly(r.entry_date),
            alreadyEnteredToday: dayMap.has(String(r.item_key)),
        }));

        return NextResponse.json(
            {
                date: targetDate,
                entries: dayRows.map(mapInventoryRow),
                suggestedItems,
                history: historyRows.map(mapInventoryRow),
            },
            { headers: { 'Cache-Control': 'no-store' } }
        );
    } catch (err) {
        if (isMissingInventoryTableError(err)) {
            return NextResponse.json(
                { message: 'Daily inventory requires database migration 011. Run npm run migrate first.' },
                { status: 503 }
            );
        }
        captureServerError({ err, route: '/api/inventory/[cafeId]', message: 'Load inventory error' });
        return NextResponse.json({ message: 'Failed to load inventory' }, { status: 500 });
    }
}

export async function POST(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const { cafeId } = await context.params;
        const auth = await requireAuth(request, { cafeId, permission: PERMISSIONS.INVENTORY_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        const body = await request.json().catch(() => ({}));
        const entryDate = normalizeInventoryDate(body.entryDate);
        if (!entryDate) {
            return NextResponse.json({ message: 'Invalid entryDate (expected YYYY-MM-DD)' }, { status: 400 });
        }

        const itemName = sanitizeInventoryText(body.itemName, 80);
        const itemKey = normalizeInventoryItemKey(itemName);
        if (!itemName || !itemKey) {
            return NextResponse.json({ message: 'Item name is required (1-80 characters)' }, { status: 400 });
        }

        const unit = normalizeInventoryUnit(body.unit);
        if (!unit) {
            return NextResponse.json({ message: 'Unit is required (e.g. kg, litre, pcs)' }, { status: 400 });
        }

        const notes = sanitizeInventoryText(body.notes || '', 200);

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, cafeId);
        if (billingErr) return billingErr;

        let effectiveOpening = body.openingStock;
        if (effectiveOpening === undefined || effectiveOpening === null || String(effectiveOpening).trim() === '') {
            const prevRows = await sql`
                SELECT closing_stock
                FROM daily_inventory
                WHERE cafe_id = ${cafeId}
                  AND item_key = ${itemKey}
                  AND entry_date < ${entryDate}::date
                ORDER BY entry_date DESC
                LIMIT 1
            `;
            effectiveOpening = prevRows.length > 0 ? Number(prevRows[0].closing_stock) : 0;
        }

        const calc = validateAndComputeInventory({
            openingStock: effectiveOpening,
            purchasedStock: body.purchasedStock ?? 0,
            closingStock: body.closingStock,
        });
        if (!calc.valid) {
            return NextResponse.json({ message: calc.error }, { status: 400 });
        }

        const actorLabel = String(auth.user.name || auth.user.username || auth.cafe.slug).slice(0, 80);
        const rows = await sql`
            INSERT INTO daily_inventory (
                id, cafe_id, entry_date, item_name, item_key, unit,
                opening_stock, purchased_stock, closing_stock, used_stock,
                closing_over_available, notes, updated_by, created_at, updated_at
            )
            VALUES (
                ${crypto.randomUUID()},
                ${cafeId},
                ${entryDate}::date,
                ${itemName},
                ${itemKey},
                ${unit},
                ${calc.openingStock},
                ${calc.purchasedStock},
                ${calc.closingStock},
                ${calc.usedStock},
                ${calc.closingOverAvailable},
                ${notes},
                ${actorLabel},
                NOW(),
                NOW()
            )
            ON CONFLICT (cafe_id, entry_date, item_key) DO UPDATE SET
                item_name = EXCLUDED.item_name,
                unit = EXCLUDED.unit,
                opening_stock = EXCLUDED.opening_stock,
                purchased_stock = EXCLUDED.purchased_stock,
                closing_stock = EXCLUDED.closing_stock,
                used_stock = EXCLUDED.used_stock,
                closing_over_available = EXCLUDED.closing_over_available,
                notes = EXCLUDED.notes,
                updated_by = EXCLUDED.updated_by,
                updated_at = NOW()
            RETURNING id, cafe_id, entry_date::text AS entry_date, item_name, item_key, unit,
                      opening_stock, purchased_stock, closing_stock, used_stock,
                      closing_over_available, notes, updated_by, updated_at
        `;

        await recordCafeAudit(sql, {
            cafeSlug: cafeId,
            actorUserId: auth.user.id,
            actorName: auth.user.name,
            actorRole: auth.user.role,
            action: 'inventory_entry_saved',
            targetType: 'daily_inventory',
            targetId: rows[0]?.id || itemKey,
            ip: getClientIp(request),
            details: `date=${entryDate};item=${itemName};used=${calc.usedStock};flagged=${calc.closingOverAvailable}`,
        });

        const entry = mapInventoryRow(rows[0]);
        return NextResponse.json(
            {
                entry,
                warning: calc.closingOverAvailable
                    ? `Closing stock (${calc.closingStock}) exceeds Opening + Purchased (${roundStock(calc.openingStock + calc.purchasedStock)}). Entry flagged for review.`
                    : null,
            },
            { status: 201 }
        );
    } catch (err) {
        if (isMissingInventoryTableError(err)) {
            return NextResponse.json(
                { message: 'Daily inventory requires database migration 011. Run npm run migrate first.' },
                { status: 503 }
            );
        }
        captureServerError({ err, route: '/api/inventory/[cafeId]', message: 'Save inventory error' });
        return NextResponse.json({ message: 'Failed to save inventory entry' }, { status: 500 });
    }
}
