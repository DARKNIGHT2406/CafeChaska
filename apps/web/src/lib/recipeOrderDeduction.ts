import crypto from 'node:crypto';
import { mapOrder } from '@/lib/db';
import { formatOrderLedgerRefId, roundQty } from '@/lib/recipeInventory';
import { captureServerError } from '@/lib/logger';

function isMissingRecipeSchemaError(err: unknown): boolean {
    const code = (err as { code?: string })?.code;
    return code === '42P01' || code === '42703';
}

function sanitizeSyncErrorMessage(err: unknown): string {
    const raw = (err as { message?: string })?.message || 'Recipe stock sync failed';
    return String(raw).replace(/[<>\r\n]+/g, ' ').trim().slice(0, 220) || 'Recipe stock sync failed';
}

async function recordRecipeSyncFailure({
    sql,
    cafeSlug,
    orderId,
    operation,
    err,
}: {
    sql: any;
    cafeSlug: string;
    orderId: string;
    operation: 'deduct' | 'reverse';
    err: unknown;
}) {
    if (!orderId) return false;
    const errorCode = String((err as { code?: string })?.code || 'unknown').slice(0, 40);
    const errorMessage = sanitizeSyncErrorMessage(err);
    try {
        await sql`
            INSERT INTO recipe_sync_failures (
                id, cafe_id, order_id, operation, status, error_code, error_message, attempts, last_attempt_at
            )
            VALUES (
                ${crypto.randomUUID()}, ${cafeSlug}, ${orderId}, ${operation}, 'pending', ${errorCode}, ${errorMessage}, 1, NOW()
            )
            ON CONFLICT (cafe_id, order_id, operation) DO UPDATE SET
                status = 'pending',
                error_code = ${errorCode},
                error_message = ${errorMessage},
                attempts = recipe_sync_failures.attempts + 1,
                last_attempt_at = NOW(),
                resolved_at = NULL,
                resolved_by = ''
        `;
        return true;
    } catch {
        return false;
    }
}

async function resolveRecipeSyncFailure({
    sql,
    cafeSlug,
    orderId,
    operation,
    actor = 'system',
}: {
    sql: any;
    cafeSlug: string;
    orderId: string;
    operation: 'deduct' | 'reverse';
    actor?: string;
}) {
    if (!orderId) return;
    const cleanActor = String(actor || 'system').slice(0, 80);
    try {
        await sql`
            UPDATE recipe_sync_failures
            SET status = 'resolved', resolved_at = NOW(), resolved_by = ${cleanActor}
            WHERE cafe_id = ${cafeSlug}
              AND order_id = ${orderId}
              AND operation = ${operation}
              AND status = 'pending'
        `;
    } catch {
        // Ignore when migration 013 is not yet applied
    }
}

/**
 * Aggregates raw-material quantities needed across all menu items in an order
 * and deducts stock idempotently using stock_ledger (reason='order_deduct', ref_id='<orderId>:<ingredientId>').
 */
export async function deductOrderIngredients({
    sql,
    cafeSlug,
    order,
    actor = 'system',
}: {
    sql: any;
    cafeSlug: string;
    order: { id: string; cafeId?: string; items?: Array<{ itemId?: string; quantity?: number }> };
    actor?: string;
}): Promise<{ applied: boolean; reason?: string; deductedIngredients?: number }> {
    try {
        let cafeRows;
        try {
            cafeRows = await sql`
                SELECT COALESCE(recipe_inventory_enabled, false) AS enabled
                FROM cafes
                WHERE slug = ${cafeSlug}
                LIMIT 1
            `;
        } catch (colErr) {
            if (isMissingRecipeSchemaError(colErr)) {
                return { applied: false, reason: 'schema_not_migrated' };
            }
            throw colErr;
        }

        if (!cafeRows?.[0]?.enabled) {
            return { applied: false, reason: 'feature_disabled' };
        }

        const items = Array.isArray(order?.items) ? order.items : [];
        if (items.length === 0) {
            return { applied: false, reason: 'no_items' };
        }

        const qtyByMenuItem = new Map<string, number>();
        for (const item of items) {
            const itemId = String(item?.itemId || '').trim();
            const qty = Number(item?.quantity || 0);
            if (!itemId || !Number.isFinite(qty) || qty <= 0) continue;
            qtyByMenuItem.set(itemId, (qtyByMenuItem.get(itemId) || 0) + qty);
        }

        const menuItemIds = Array.from(qtyByMenuItem.keys());
        if (menuItemIds.length === 0) {
            return { applied: false, reason: 'no_valid_menu_items' };
        }

        let recipeRows;
        try {
            recipeRows = await sql`
                SELECT menu_item_id, ingredient_id, quantity_per_unit
                FROM menu_item_recipes
                WHERE cafe_id = ${cafeSlug} AND menu_item_id = ANY(${menuItemIds}::text[])
            `;
        } catch (tblErr) {
            if (isMissingRecipeSchemaError(tblErr)) {
                return { applied: false, reason: 'schema_not_migrated' };
            }
            throw tblErr;
        }

        if (!recipeRows || recipeRows.length === 0) {
            return { applied: false, reason: 'no_recipes_mapped' };
        }

        const totalByIngredient = new Map<string, number>();
        for (const r of recipeRows) {
            const itemQty = qtyByMenuItem.get(String(r.menu_item_id)) || 0;
            if (itemQty <= 0) continue;
            const ingId = String(r.ingredient_id);
            const needed = roundQty(itemQty * Number(r.quantity_per_unit || 0));
            if (needed <= 0) continue;
            totalByIngredient.set(ingId, roundQty((totalByIngredient.get(ingId) || 0) + needed));
        }

        const deductions = Array.from(totalByIngredient.entries())
            .filter(([, qty]) => qty > 0)
            .sort(([a], [b]) => a.localeCompare(b));
        if (deductions.length === 0) {
            return { applied: false, reason: 'zero_quantity' };
        }

        const cleanActor = String(actor || 'system').slice(0, 80);
        const orderNote = `Order #${String(order.id).slice(0, 8).toUpperCase()}`;
        const createdLedgerIds: string[] = [];

        await sql.transaction((tx: typeof sql) => {
            const ops = [];
            for (const [ingredientId, qty] of deductions) {
                const ledgerId = crypto.randomUUID();
                createdLedgerIds.push(ledgerId);
                const refId = formatOrderLedgerRefId(order.id, ingredientId);
                ops.push(tx`
                    INSERT INTO stock_ledger (
                        id, cafe_id, ingredient_id, change_qty, balance_after, reason, ref_id, notes, created_by
                    )
                    VALUES (
                        ${ledgerId}, ${cafeSlug}, ${ingredientId}, ${-qty}, NULL, 'order_deduct', ${refId}, ${orderNote}, ${cleanActor}
                    )
                    ON CONFLICT (cafe_id, reason, ref_id)
                        WHERE reason IN ('order_deduct', 'order_cancel_reversal') AND ref_id <> ''
                    DO NOTHING
                `);
                ops.push(tx`
                    UPDATE ingredients
                    SET current_stock = ROUND((current_stock - ${qty})::numeric, 3), updated_at = NOW()
                    WHERE id = ${ingredientId}
                      AND cafe_id = ${cafeSlug}
                      AND EXISTS (SELECT 1 FROM stock_ledger sl WHERE sl.id = ${ledgerId})
                `);
                ops.push(tx`
                    UPDATE stock_ledger sl
                    SET balance_after = i.current_stock
                    FROM ingredients i
                    WHERE sl.id = ${ledgerId}
                      AND i.id = sl.ingredient_id
                      AND i.cafe_id = sl.cafe_id
                `);
            }
            return ops;
        });

        const countRows = await sql`
            SELECT COUNT(*)::int AS cnt
            FROM stock_ledger
            WHERE id = ANY(${createdLedgerIds}::text[])
        `;
        const insertedCount = Number(countRows?.[0]?.cnt || 0);

        await resolveRecipeSyncFailure({ sql, cafeSlug, orderId: order.id, operation: 'deduct', actor: cleanActor });

        return {
            applied: insertedCount > 0,
            ...(insertedCount === 0 ? { reason: 'already_deducted' } : {}),
            deductedIngredients: insertedCount,
        };
    } catch (err) {
        captureServerError({ err, route: 'recipeOrderDeduction:deduct', cafeSlug, message: 'Recipe auto-deduction error' });
        await recordRecipeSyncFailure({ sql, cafeSlug, orderId: order?.id || '', operation: 'deduct', err });
        return { applied: false, reason: 'unexpected_error' };
    }
}

/**
 * Reverses any previously recorded 'order_deduct' ledger entries when an order is cancelled.
 * Idempotent via stock_ledger (reason='order_cancel_reversal', ref_id='<orderId>:<ingredientId>').
 */
export async function reverseOrderIngredientDeduction({
    sql,
    cafeSlug,
    orderId,
    actor = 'system',
}: {
    sql: any;
    cafeSlug: string;
    orderId: string;
    actor?: string;
}): Promise<{ reversed: boolean; reversedIngredients?: number; reason?: string }> {
    try {
        let deductedRows;
        try {
            deductedRows = await sql`
                SELECT ingredient_id, ABS(change_qty) AS qty
                FROM stock_ledger
                WHERE cafe_id = ${cafeSlug}
                  AND reason = 'order_deduct'
                  AND ref_id LIKE ${`${orderId}:%`}
                ORDER BY ingredient_id ASC
            `;
        } catch (err) {
            if (isMissingRecipeSchemaError(err)) {
                return { reversed: false };
            }
            throw err;
        }

        if (!deductedRows || deductedRows.length === 0) {
            await resolveRecipeSyncFailure({ sql, cafeSlug, orderId, operation: 'reverse', actor });
            return { reversed: false, reversedIngredients: 0 };
        }

        const cleanActor = String(actor || 'system').slice(0, 80);
        const cancelNote = `Cancel reversal #${String(orderId).slice(0, 8).toUpperCase()}`;
        const createdLedgerIds: string[] = [];

        await sql.transaction((tx: typeof sql) => {
            const ops = [];
            for (const row of deductedRows) {
                const ingredientId = String(row.ingredient_id);
                const qty = roundQty(row.qty);
                if (qty <= 0) continue;
                const ledgerId = crypto.randomUUID();
                createdLedgerIds.push(ledgerId);
                const refId = formatOrderLedgerRefId(orderId, ingredientId);
                ops.push(tx`
                    INSERT INTO stock_ledger (
                        id, cafe_id, ingredient_id, change_qty, balance_after, reason, ref_id, notes, created_by
                    )
                    VALUES (
                        ${ledgerId}, ${cafeSlug}, ${ingredientId}, ${qty}, NULL, 'order_cancel_reversal', ${refId}, ${cancelNote}, ${cleanActor}
                    )
                    ON CONFLICT (cafe_id, reason, ref_id)
                        WHERE reason IN ('order_deduct', 'order_cancel_reversal') AND ref_id <> ''
                    DO NOTHING
                `);
                ops.push(tx`
                    UPDATE ingredients
                    SET current_stock = ROUND((current_stock + ${qty})::numeric, 3), updated_at = NOW()
                    WHERE id = ${ingredientId}
                      AND cafe_id = ${cafeSlug}
                      AND EXISTS (SELECT 1 FROM stock_ledger sl WHERE sl.id = ${ledgerId})
                `);
                ops.push(tx`
                    UPDATE stock_ledger sl
                    SET balance_after = i.current_stock
                    FROM ingredients i
                    WHERE sl.id = ${ledgerId}
                      AND i.id = sl.ingredient_id
                      AND i.cafe_id = sl.cafe_id
                `);
            }
            return ops;
        });

        const countRows = createdLedgerIds.length
            ? await sql`
                SELECT COUNT(*)::int AS cnt
                FROM stock_ledger
                WHERE id = ANY(${createdLedgerIds}::text[])
            `
            : [{ cnt: 0 }];
        const insertedCount = Number(countRows?.[0]?.cnt || 0);

        await resolveRecipeSyncFailure({ sql, cafeSlug, orderId, operation: 'reverse', actor: cleanActor });

        return { reversed: insertedCount > 0, reversedIngredients: insertedCount };
    } catch (err) {
        captureServerError({ err, route: 'recipeOrderDeduction:reverse', cafeSlug, message: 'Recipe cancel reversal error' });
        await recordRecipeSyncFailure({ sql, cafeSlug, orderId, operation: 'reverse', err });
        return { reversed: false, reason: 'unexpected_error' };
    }
}

export async function retryFailedRecipeSync({
    sql,
    cafeSlug,
    failureId,
    actor = 'owner',
}: {
    sql: any;
    cafeSlug: string;
    failureId: string;
    actor?: string;
}): Promise<{
    found: boolean;
    resolved: boolean;
    operation?: 'deduct' | 'reverse';
    reason?: string;
    affectedIngredients?: number;
}> {
    const cleanActor = String(actor || 'owner').slice(0, 80);
    const rows = await sql`
        SELECT id, cafe_id, order_id, operation, status
        FROM recipe_sync_failures
        WHERE id = ${failureId} AND cafe_id = ${cafeSlug}
        LIMIT 1
    `;
    if (!rows || rows.length === 0) {
        return { found: false, resolved: false };
    }
    const row = rows[0];
    const operation = row.operation === 'reverse' ? 'reverse' : 'deduct';
    if (row.status === 'resolved') {
        return { found: true, resolved: true, operation, reason: 'already_resolved', affectedIngredients: 0 };
    }

    const orderRows = await sql`
        SELECT *
        FROM orders
        WHERE id = ${row.order_id} AND cafe_id = ${cafeSlug}
        LIMIT 1
    `;
    if (!orderRows || orderRows.length === 0) {
        await resolveRecipeSyncFailure({ sql, cafeSlug, orderId: row.order_id, operation, actor: cleanActor });
        return { found: true, resolved: true, operation, reason: 'order_not_found', affectedIngredients: 0 };
    }
    const order = mapOrder(orderRows[0]);

    if (operation === 'reverse') {
        const res = await reverseOrderIngredientDeduction({ sql, cafeSlug, orderId: order.id, actor: cleanActor });
        const failed = (res as { reason?: string }).reason === 'unexpected_error';
        return {
            found: true,
            resolved: !failed,
            operation,
            reason: failed ? 'retry_failed' : res.reversed ? 'reversed' : 'nothing_to_reverse',
            affectedIngredients: Number(res.reversedIngredients || 0),
        };
    }

    // If the order was cancelled after a failed deduct, skip deduct and run reversal safely instead.
    if (order.status === 'cancelled') {
        const rev = await reverseOrderIngredientDeduction({ sql, cafeSlug, orderId: order.id, actor: cleanActor });
        const revFailed = (rev as { reason?: string }).reason === 'unexpected_error';
        if (!revFailed) {
            await resolveRecipeSyncFailure({ sql, cafeSlug, orderId: order.id, operation: 'deduct', actor: cleanActor });
        }
        return {
            found: true,
            resolved: !revFailed,
            operation,
            reason: revFailed ? 'retry_failed' : 'order_cancelled',
            affectedIngredients: Number(rev.reversedIngredients || 0),
        };
    }

    const res = await deductOrderIngredients({ sql, cafeSlug, order, actor: cleanActor });
    const failed = res.reason === 'unexpected_error' || res.reason === 'schema_not_migrated';
    if (!failed) {
        await resolveRecipeSyncFailure({ sql, cafeSlug, orderId: order.id, operation: 'deduct', actor: cleanActor });
    }
    return {
        found: true,
        resolved: !failed,
        operation,
        reason: failed ? res.reason || 'retry_failed' : res.applied ? 'deducted' : res.reason || 'no_op',
        affectedIngredients: Number(res.deductedIngredients || 0),
    };
}

export async function syncRecipeInventoryOnOrderUpdate({
    sql,
    cafeSlug,
    order,
    actor,
}: {
    sql: any;
    cafeSlug: string;
    order: { id: string; status?: string; paymentStatus?: string; items?: Array<{ itemId?: string; quantity?: number }> };
    actor?: string;
}) {
    if (!order?.id) return;
    if (order.status === 'cancelled') {
        await reverseOrderIngredientDeduction({ sql, cafeSlug, orderId: order.id, actor });
        return;
    }
    if (order.paymentStatus === 'paid' || order.status === 'completed') {
        await deductOrderIngredients({ sql, cafeSlug, order, actor });
    }
}
