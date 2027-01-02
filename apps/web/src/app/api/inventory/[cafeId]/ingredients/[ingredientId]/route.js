import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import {
    computeStockVariance,
    convertToBaseUnit,
    roundQty,
    sanitizeLedgerNotes,
} from '@/lib/recipeInventory';
import { PERMISSIONS } from '@/lib/permissions';
import { getClientIp } from '@/lib/rateLimit';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

function mapIngredient(row) {
    const stock = roundQty(row.current_stock);
    const threshold = roundQty(row.low_stock_threshold);
    return {
        id: String(row.id),
        cafeId: String(row.cafe_id),
        name: String(row.name),
        baseUnit: String(row.base_unit),
        currentStock: stock,
        lowStockThreshold: threshold,
        isLowStock: threshold > 0 && stock <= threshold,
        updatedAt: row.updated_at || null,
    };
}

export async function POST(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const { cafeId, ingredientId } = await context.params;
        const auth = await requireAuth(request, { cafeId, permission: PERMISSIONS.INVENTORY_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        const body = await request.json().catch(() => ({}));
        const action = String(body.action || '').trim();
        if (!['purchase', 'wastage', 'physical_count'].includes(action)) {
            return NextResponse.json(
                { message: 'action must be purchase, wastage, or physical_count' },
                { status: 400 }
            );
        }

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, cafeId);
        if (billingErr) return billingErr;

        const ingRows = await sql`
            SELECT id, cafe_id, name, base_unit, current_stock, low_stock_threshold
            FROM ingredients
            WHERE id = ${ingredientId} AND cafe_id = ${cafeId}
            LIMIT 1
        `;
        if (ingRows.length === 0) {
            return NextResponse.json({ message: 'Ingredient not found' }, { status: 404 });
        }
        const ing = ingRows[0];
        const baseUnit = String(ing.base_unit);
        const notes = sanitizeLedgerNotes(body.notes || '');
        const refId = sanitizeLedgerNotes(body.refId || '').slice(0, 80);
        const actorLabel = String(auth.user.name || auth.user.username || auth.cafe.slug).slice(0, 80);

        let deltaQty = 0;
        let ledgerReason = 'purchase';
        let varianceReport = null;

        if (action === 'purchase') {
            const conv = convertToBaseUnit({
                quantity: body.quantity,
                inputUnit: body.inputUnit || baseUnit,
                baseUnit,
                allowZero: false,
            });
            if (!conv.valid) {
                return NextResponse.json({ message: conv.error }, { status: 400 });
            }
            deltaQty = conv.baseQuantity;
            ledgerReason = 'purchase';
        } else if (action === 'wastage') {
            const conv = convertToBaseUnit({
                quantity: body.quantity,
                inputUnit: body.inputUnit || baseUnit,
                baseUnit,
                allowZero: false,
            });
            if (!conv.valid) {
                return NextResponse.json({ message: conv.error }, { status: 400 });
            }
            deltaQty = -conv.baseQuantity;
            ledgerReason = 'wastage';
        }

        let ledgerId = crypto.randomUUID();
        let updatedRows;
        if (action === 'physical_count') {
            const conv = convertToBaseUnit({
                quantity: body.actualStock,
                inputUnit: body.inputUnit || baseUnit,
                baseUnit,
                allowZero: true,
            });
            if (!conv.valid) {
                return NextResponse.json({ message: conv.error }, { status: 400 });
            }
            const actualStock = conv.baseQuantity;
            ledgerReason = 'physical_adjustment';

            // Lock the ingredient row inside one atomic CTE so concurrent purchases/deductions cannot skew variance.
            updatedRows = await sql`
                WITH locked AS (
                    SELECT id, ROUND(current_stock::numeric, 3) AS prev_stock
                    FROM ingredients
                    WHERE id = ${ingredientId} AND cafe_id = ${cafeId}
                    FOR UPDATE
                ),
                upd AS (
                    UPDATE ingredients i
                    SET current_stock = ROUND(${actualStock}::numeric, 3), updated_at = NOW()
                    FROM locked
                    WHERE i.id = locked.id AND i.cafe_id = ${cafeId}
                    RETURNING
                        i.id, i.cafe_id, i.name, i.base_unit, i.current_stock, i.low_stock_threshold, i.updated_at,
                        locked.prev_stock,
                        ROUND((${actualStock}::numeric - locked.prev_stock)::numeric, 3) AS variance_qty
                ),
                ledger AS (
                    INSERT INTO stock_ledger (
                        id, cafe_id, ingredient_id, change_qty, balance_after, reason, ref_id, notes, created_by
                    )
                    SELECT
                        ${ledgerId}, ${cafeId}, upd.id, upd.variance_qty, upd.current_stock,
                        'physical_adjustment', ${refId},
                        COALESCE(
                            NULLIF(${notes}, ''),
                            'Physical count (' || CASE WHEN upd.variance_qty = 0 THEN 'matched' WHEN upd.variance_qty < 0 THEN 'shortage' ELSE 'excess' END || ')'
                        ),
                        ${actorLabel}
                    FROM upd
                    RETURNING id
                )
                SELECT * FROM upd
            `;

            if (updatedRows.length === 0) {
                return NextResponse.json({ message: 'Ingredient not found' }, { status: 404 });
            }
            varianceReport = computeStockVariance({
                theoreticalStock: Number(updatedRows[0].prev_stock),
                actualStock,
            });
            deltaQty = varianceReport.variance;
        } else {
            await sql.transaction((tx) => [
                tx`
                    UPDATE ingredients
                    SET current_stock = ROUND((current_stock + ${deltaQty})::numeric, 3), updated_at = NOW()
                    WHERE id = ${ingredientId} AND cafe_id = ${cafeId}
                    RETURNING id, cafe_id, name, base_unit, current_stock, low_stock_threshold, updated_at
                `,
                tx`
                    INSERT INTO stock_ledger (
                        id, cafe_id, ingredient_id, change_qty, balance_after, reason, ref_id, notes, created_by
                    )
                    SELECT
                        ${ledgerId}, ${cafeId}, id, ${deltaQty}, current_stock,
                        ${ledgerReason}, ${refId}, ${notes}, ${actorLabel}
                    FROM ingredients
                    WHERE id = ${ingredientId} AND cafe_id = ${cafeId}
                `,
            ]).then((res) => {
                updatedRows = res[0] || [];
            });
        }

        await recordCafeAudit(sql, {
            cafeSlug: cafeId,
            actorUserId: auth.user.id,
            actorName: auth.user.name,
            actorRole: auth.user.role,
            action: `ingredient_${action}`,
            targetType: 'ingredient',
            targetId: ingredientId,
            ip: getClientIp(request),
            details: `item=${ing.name};delta=${deltaQty}${baseUnit}`,
        });

        return NextResponse.json({
            ingredient: mapIngredient(updatedRows[0] || ing),
            ...(varianceReport ? { variance: varianceReport } : {}),
        });
    } catch (err) {
        captureServerError({ err, route: '/api/inventory/[cafeId]/ingredients/[ingredientId]', message: 'Adjust ingredient stock error' });
        return NextResponse.json({ message: 'Failed to update ingredient stock' }, { status: 500 });
    }
}

export async function DELETE(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const { cafeId, ingredientId } = await context.params;
        const auth = await requireAuth(request, { cafeId, permission: PERMISSIONS.INVENTORY_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, cafeId);
        if (billingErr) return billingErr;

        const usedInRecipes = await sql`
            SELECT id FROM menu_item_recipes WHERE cafe_id = ${cafeId} AND ingredient_id = ${ingredientId} LIMIT 1
        `;
        if (usedInRecipes.length > 0) {
            return NextResponse.json(
                { message: 'Remove this ingredient from menu item SOP recipes before deleting it' },
                { status: 409 }
            );
        }

        const deleted = await sql`
            DELETE FROM ingredients WHERE id = ${ingredientId} AND cafe_id = ${cafeId} RETURNING id, name
        `;
        if (deleted.length === 0) {
            return NextResponse.json({ message: 'Ingredient not found' }, { status: 404 });
        }

        return NextResponse.json({ ok: true, id: deleted[0].id });
    } catch (err) {
        captureServerError({ err, route: '/api/inventory/[cafeId]/ingredients/[ingredientId]', message: 'Delete ingredient error' });
        return NextResponse.json({ message: 'Failed to delete ingredient' }, { status: 500 });
    }
}
