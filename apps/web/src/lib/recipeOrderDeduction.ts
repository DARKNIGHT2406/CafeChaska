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

/**
 * Records a pending recipe sync failure idempotently:
 * - Never re-opens a row that is already 'resolved'.
 * - Clears any retry lease lock so another retry can run.
 */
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

    const runUpsert = async (withLockCol: boolean) => {
        if (withLockCol) {
            await sql`
                INSERT INTO recipe_sync_failures (
                    id, cafe_id, order_id, operation, status, error_code, error_message, attempts, last_attempt_at, retry_locked_until
                )
                VALUES (
                    ${crypto.randomUUID()}, ${cafeSlug}, ${orderId}, ${operation}, 'pending', ${errorCode}, ${errorMessage}, 1, NOW(), NULL
                )
                ON CONFLICT (cafe_id, order_id, operation) DO UPDATE SET
                    status = 'pending',
                    error_code = ${errorCode},
                    error_message = ${errorMessage},
                    attempts = recipe_sync_failures.attempts + 1,
                    last_attempt_at = NOW(),
                    resolved_at = NULL,
                    resolved_by = '',
                    retry_locked_until = NULL
                WHERE recipe_sync_failures.status <> 'resolved'
            `;
        } else {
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
                WHERE recipe_sync_failures.status <> 'resolved'
            `;
        }
    };

    try {
        try {
            await runUpsert(true);
        } catch (colErr) {
            if ((colErr as { code?: string })?.code === '42703') {
                await runUpsert(false);
            } else {
                throw colErr;
            }
        }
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
            SET status = 'resolved', resolved_at = NOW(), resolved_by = ${cleanActor}, retry_locked_until = NULL
            WHERE cafe_id = ${cafeSlug}
              AND order_id = ${orderId}
              AND operation = ${operation}
              AND status = 'pending'
        `;
    } catch (err) {
        if ((err as { code?: string })?.code === '42703') {
            await sql`
                UPDATE recipe_sync_failures
                SET status = 'resolved', resolved_at = NOW(), resolved_by = ${cleanActor}
                WHERE cafe_id = ${cafeSlug}
                  AND order_id = ${orderId}
                  AND operation = ${operation}
                  AND status = 'pending'
            `.catch(() => {});
        }
    }
}

/**
 * Aggregates raw-material quantities needed across all menu items in an order
 * and deducts stock idempotently while holding FOR UPDATE on the parent order row
 * so a concurrent cancel cannot race past deduction without reversing it.
 */
export async function deductOrderIngredients({
    sql,
    cafeSlug,
    order,
    actor = 'system',
    recordFailureOnError = true,
}: {
    sql: any;
    cafeSlug: string;
    order: { id: string; cafeId?: string; items?: Array<{ itemId?: string; quantity?: number }> };
    actor?: string;
    recordFailureOnError?: boolean;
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
            const ops = [
                // Serialize against concurrent reverseOrderIngredientDeduction on this order row
                tx`
                    SELECT id
                    FROM orders
                    WHERE id = ${order.id} AND cafe_id = ${cafeSlug}
                    FOR UPDATE
                `,
            ];
            for (const [ingredientId, qty] of deductions) {
                const ledgerId = crypto.randomUUID();
                createdLedgerIds.push(ledgerId);
                const refId = formatOrderLedgerRefId(order.id, ingredientId);
                ops.push(tx`
                    INSERT INTO stock_ledger (
                        id, cafe_id, ingredient_id, change_qty, balance_after, reason, ref_id, notes, created_by
                    )
                    SELECT
                        ${ledgerId}, ${cafeSlug}, ${ingredientId}, ${-qty}, NULL, 'order_deduct', ${refId}, ${orderNote}, ${cleanActor}
                    WHERE EXISTS (
                        SELECT 1 FROM orders o
                        WHERE o.id = ${order.id}
                          AND o.cafe_id = ${cafeSlug}
                          AND LOWER(COALESCE(o.status, '')) <> 'cancelled'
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
        if (recordFailureOnError) {
            await recordRecipeSyncFailure({ sql, cafeSlug, orderId: order?.id || '', operation: 'deduct', err });
        }
        return { applied: false, reason: 'unexpected_error' };
    }
}

/**
 * Reverses any previously recorded 'order_deduct' ledger entries when an order is cancelled.
 * Locks the parent order row FOR UPDATE inside one atomic CTE so concurrent deduction + cancel
 * strictly serialize and can never leave a cancelled order deducted without reversal.
 */
export async function reverseOrderIngredientDeduction({
    sql,
    cafeSlug,
    orderId,
    actor = 'system',
    recordFailureOnError = true,
}: {
    sql: any;
    cafeSlug: string;
    orderId: string;
    actor?: string;
    recordFailureOnError?: boolean;
}): Promise<{ reversed: boolean; reversedIngredients?: number; reason?: string }> {
    try {
        const cleanActor = String(actor || 'system').slice(0, 80);
        const cancelNote = `Cancel reversal #${String(orderId).slice(0, 8).toUpperCase()}`;
        const cancelRunId = crypto.randomUUID();

        let reversalRows;
        try {
            const txResults = await sql.transaction((tx: typeof sql) => [
                tx`
                    WITH locked_order AS (
                        SELECT id, status
                        FROM orders
                        WHERE id = ${orderId} AND cafe_id = ${cafeSlug}
                        FOR UPDATE
                    ),
                    reversed_ledger AS (
                        INSERT INTO stock_ledger (
                            id, cafe_id, ingredient_id, change_qty, balance_after, reason, ref_id, notes, created_by
                        )
                        SELECT
                            (${cancelRunId} || ':' || sl.ingredient_id),
                            ${cafeSlug},
                            sl.ingredient_id,
                            ROUND(ABS(sl.change_qty)::numeric, 3),
                            NULL,
                            'order_cancel_reversal',
                            sl.ref_id,
                            ${cancelNote},
                            ${cleanActor}
                        FROM stock_ledger sl
                        JOIN locked_order lo ON LOWER(COALESCE(lo.status, '')) = 'cancelled'
                        WHERE sl.cafe_id = ${cafeSlug}
                          AND sl.reason = 'order_deduct'
                          AND sl.ref_id LIKE ${`${orderId}:%`}
                        ORDER BY sl.ingredient_id ASC
                        ON CONFLICT (cafe_id, reason, ref_id)
                            WHERE reason IN ('order_deduct', 'order_cancel_reversal') AND ref_id <> ''
                        DO NOTHING
                        RETURNING id, cafe_id, ingredient_id, change_qty
                    ),
                    upd_ing AS (
                        UPDATE ingredients i
                        SET current_stock = ROUND((i.current_stock + rl.change_qty)::numeric, 3),
                            updated_at = NOW()
                        FROM reversed_ledger rl
                        WHERE i.id = rl.ingredient_id AND i.cafe_id = rl.cafe_id
                        RETURNING rl.id AS ledger_id, i.current_stock
                    ),
                    upd_balance AS (
                        UPDATE stock_ledger sl
                        SET balance_after = ui.current_stock
                        FROM upd_ing ui
                        WHERE sl.id = ui.ledger_id
                        RETURNING sl.id
                    )
                    SELECT COUNT(*)::int AS inserted_count FROM reversed_ledger
                `,
            ]);
            reversalRows = txResults?.[0] || [];
        } catch (err) {
            if (isMissingRecipeSchemaError(err)) {
                return { reversed: false };
            }
            throw err;
        }

        const insertedCount = Number(reversalRows?.[0]?.inserted_count || 0);
        await resolveRecipeSyncFailure({ sql, cafeSlug, orderId, operation: 'reverse', actor: cleanActor });
        return { reversed: insertedCount > 0, reversedIngredients: insertedCount };
    } catch (err) {
        captureServerError({ err, route: 'recipeOrderDeduction:reverse', cafeSlug, message: 'Recipe cancel reversal error' });
        if (recordFailureOnError) {
            await recordRecipeSyncFailure({ sql, cafeSlug, orderId, operation: 'reverse', err });
        }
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
    conflict?: boolean;
    operation?: 'deduct' | 'reverse';
    reason?: string;
    affectedIngredients?: number;
}> {
    const cleanActor = String(actor || 'owner').slice(0, 80);

    let claimedRows;
    let hasLockCol = true;
    try {
        claimedRows = await sql`
            WITH target AS (
                SELECT id, cafe_id, order_id, operation, status, retry_locked_until
                FROM recipe_sync_failures
                WHERE id = ${failureId} AND cafe_id = ${cafeSlug}
                FOR UPDATE
            ),
            claimed AS (
                UPDATE recipe_sync_failures r
                SET retry_locked_until = NOW() + INTERVAL '30 seconds',
                    last_attempt_at = NOW()
                FROM target t
                WHERE r.id = t.id
                  AND t.status = 'pending'
                  AND (t.retry_locked_until IS NULL OR t.retry_locked_until <= NOW())
                RETURNING r.id
            )
            SELECT
                t.id,
                t.cafe_id,
                t.order_id,
                t.operation,
                t.status,
                (c.id IS NOT NULL) AS acquired_lock
            FROM target t
            LEFT JOIN claimed c ON c.id = t.id
        `;
    } catch (err) {
        if ((err as { code?: string })?.code === '42703') {
            hasLockCol = false;
            claimedRows = await sql`
                SELECT id, cafe_id, order_id, operation, status, (status = 'pending') AS acquired_lock
                FROM recipe_sync_failures
                WHERE id = ${failureId} AND cafe_id = ${cafeSlug}
                FOR UPDATE
            `;
        } else {
            throw err;
        }
    }

    if (!claimedRows || claimedRows.length === 0) {
        return { found: false, resolved: false };
    }

    const row = claimedRows[0];
    const operation = row.operation === 'reverse' ? 'reverse' : 'deduct';
    if (row.status === 'resolved') {
        return { found: true, resolved: true, operation, reason: 'already_resolved', affectedIngredients: 0 };
    }
    if (!row.acquired_lock) {
        return { found: true, resolved: false, conflict: true, operation, reason: 'retry_in_progress', affectedIngredients: 0 };
    }

    const releaseOrResolve = async ({ resolved, errMessage }: { resolved: boolean; errMessage?: string }) => {
        if (resolved) {
            await resolveRecipeSyncFailure({ sql, cafeSlug, orderId: row.order_id, operation, actor: cleanActor });
            return;
        }
        if (hasLockCol) {
            await sql`
                UPDATE recipe_sync_failures
                SET
                    retry_locked_until = NULL,
                    attempts = attempts + 1,
                    last_attempt_at = NOW(),
                    error_message = COALESCE(NULLIF(${String(errMessage || '').slice(0, 220)}, ''), error_message)
                WHERE id = ${failureId} AND cafe_id = ${cafeSlug} AND status = 'pending'
            `.catch(() => {});
        }
    };

    try {
        const orderRows = await sql`
            SELECT *
            FROM orders
            WHERE id = ${row.order_id} AND cafe_id = ${cafeSlug}
            LIMIT 1
        `;
        if (!orderRows || orderRows.length === 0) {
            await releaseOrResolve({ resolved: true, errMessage: '' });
            return { found: true, resolved: true, operation, reason: 'order_not_found', affectedIngredients: 0 };
        }
        const order = mapOrder(orderRows[0]);

        if (operation === 'reverse') {
            const res = await reverseOrderIngredientDeduction({
                sql,
                cafeSlug,
                orderId: order.id,
                actor: cleanActor,
                recordFailureOnError: false,
            });
            const failed = res.reason === 'unexpected_error';
            await releaseOrResolve({ resolved: !failed, errMessage: failed ? 'Reversal retry failed' : '' });
            return {
                found: true,
                resolved: !failed,
                operation,
                reason: failed ? 'retry_failed' : res.reversed ? 'reversed' : 'nothing_to_reverse',
                affectedIngredients: Number(res.reversedIngredients || 0),
            };
        }

        // Retrying a failed 'deduct' when the order is now cancelled: run reversal without creating a duplicate 'reverse' failure row.
        if (order.status === 'cancelled') {
            const rev = await reverseOrderIngredientDeduction({
                sql,
                cafeSlug,
                orderId: order.id,
                actor: cleanActor,
                recordFailureOnError: false,
            });
            const revFailed = rev.reason === 'unexpected_error';
            await releaseOrResolve({ resolved: !revFailed, errMessage: revFailed ? 'Cancelled order reversal retry failed' : '' });
            return {
                found: true,
                resolved: !revFailed,
                operation,
                reason: revFailed ? 'retry_failed' : 'order_cancelled',
                affectedIngredients: Number(rev.reversedIngredients || 0),
            };
        }

        const res = await deductOrderIngredients({
            sql,
            cafeSlug,
            order,
            actor: cleanActor,
            recordFailureOnError: false,
        });
        const failed = res.reason === 'unexpected_error' || res.reason === 'schema_not_migrated';
        await releaseOrResolve({ resolved: !failed, errMessage: failed ? res.reason || 'Deduction retry failed' : '' });
        return {
            found: true,
            resolved: !failed,
            operation,
            reason: failed ? res.reason || 'retry_failed' : res.applied ? 'deducted' : res.reason || 'no_op',
            affectedIngredients: Number(res.deductedIngredients || 0),
        };
    } catch (err) {
        await releaseOrResolve({ resolved: false, errMessage: sanitizeSyncErrorMessage(err) });
        throw err;
    }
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
