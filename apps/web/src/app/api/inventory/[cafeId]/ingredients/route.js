import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import {
    convertToBaseUnit,
    normalizeBaseUnit,
    normalizeIngredientKey,
    roundQty,
    sanitizeIngredientName,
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

function mapLedgerRow(row) {
    return {
        id: String(row.id),
        cafeId: String(row.cafe_id),
        ingredientId: String(row.ingredient_id),
        ingredientName: String(row.ingredient_name || ''),
        baseUnit: String(row.base_unit || ''),
        changeQty: roundQty(row.change_qty),
        balanceAfter: row.balance_after !== null && row.balance_after !== undefined ? roundQty(row.balance_after) : null,
        reason: String(row.reason),
        refId: String(row.ref_id || ''),
        notes: String(row.notes || ''),
        createdBy: String(row.created_by || ''),
        createdAt: row.created_at,
    };
}

function isMissingRecipeTableError(err) {
    const msg = String(err?.message || '').toLowerCase();
    return err?.code === '42P01' || msg.includes('ingredients') || msg.includes('stock_ledger');
}

export async function GET(request, context) {
    try {
        const { cafeId } = await context.params;
        const auth = await requireAuth(request, { cafeId, permission: PERMISSIONS.INVENTORY_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();

        const [ingRows, ledgerRows, failureRows] = await Promise.all([
            sql`
                SELECT id, cafe_id, name, base_unit, current_stock, low_stock_threshold, updated_at
                FROM ingredients
                WHERE cafe_id = ${cafeId}
                ORDER BY name ASC
            `,
            sql`
                SELECT l.id, l.cafe_id, l.ingredient_id, l.change_qty, l.balance_after,
                       l.reason, l.ref_id, l.notes, l.created_by, l.created_at,
                       i.name AS ingredient_name, i.base_unit
                FROM stock_ledger l
                LEFT JOIN ingredients i ON i.id = l.ingredient_id AND i.cafe_id = l.cafe_id
                WHERE l.cafe_id = ${cafeId}
                ORDER BY l.created_at DESC
                LIMIT 100
            `,
            sql`
                SELECT id, cafe_id, order_id, operation, status, error_code, error_message, attempts, last_attempt_at
                FROM recipe_sync_failures
                WHERE cafe_id = ${cafeId} AND status = 'pending'
                ORDER BY last_attempt_at DESC
                LIMIT 50
            `.catch((err) => {
                if (err?.code === '42P01') return [];
                throw err;
            }),
        ]);

        return NextResponse.json(
            {
                ingredients: ingRows.map(mapIngredient),
                ledger: ledgerRows.map(mapLedgerRow),
                syncFailures: (failureRows || []).map((f) => ({
                    id: String(f.id),
                    orderId: String(f.order_id),
                    operation: String(f.operation),
                    status: String(f.status),
                    errorCode: String(f.error_code || ''),
                    errorMessage: String(f.error_message || ''),
                    attempts: Number(f.attempts || 1),
                    lastAttemptAt: f.last_attempt_at || null,
                })),
            },
            { headers: { 'Cache-Control': 'no-store' } }
        );
    } catch (err) {
        if (isMissingRecipeTableError(err)) {
            return NextResponse.json(
                { message: 'Recipe inventory requires database migration 012. Run npm run migrate first.' },
                { status: 503 }
            );
        }
        captureServerError({ err, route: '/api/inventory/[cafeId]/ingredients', message: 'List ingredients error' });
        return NextResponse.json({ message: 'Failed to load ingredients' }, { status: 500 });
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
        const name = sanitizeIngredientName(body.name);
        const nameKey = normalizeIngredientKey(name);
        const baseUnit = normalizeBaseUnit(body.baseUnit);

        if (!name || !nameKey) {
            return NextResponse.json({ message: 'Ingredient name is required (1-80 characters)' }, { status: 400 });
        }
        if (!baseUnit) {
            return NextResponse.json({ message: 'baseUnit must be one of g, ml, pcs' }, { status: 400 });
        }

        const rawThreshold = body.lowStockThreshold === undefined || body.lowStockThreshold === '' ? 0 : Number(body.lowStockThreshold);
        if (!Number.isFinite(rawThreshold) || rawThreshold < 0) {
            return NextResponse.json({ message: 'Low-stock threshold must be zero or positive' }, { status: 400 });
        }
        const lowStockThreshold = roundQty(rawThreshold);

        let initialStock = 0;
        if (body.initialStock !== undefined && body.initialStock !== '' && body.initialStock !== null) {
            const conv = convertToBaseUnit({
                quantity: body.initialStock,
                inputUnit: body.inputUnit || baseUnit,
                baseUnit,
                allowZero: true,
            });
            if (!conv.valid) {
                return NextResponse.json({ message: conv.error }, { status: 400 });
            }
            initialStock = conv.baseQuantity;
        }

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, cafeId);
        if (billingErr) return billingErr;

        const existing = await sql`
            SELECT id FROM ingredients WHERE cafe_id = ${cafeId} AND name_key = ${nameKey} LIMIT 1
        `;
        if (existing.length > 0) {
            return NextResponse.json({ message: `Ingredient "${name}" already exists` }, { status: 409 });
        }

        const ingredientId = crypto.randomUUID();
        const actorLabel = String(auth.user.name || auth.user.username || auth.cafe.slug).slice(0, 80);

        const txResults = await sql.transaction((tx) => {
            const ops = [
                tx`
                    INSERT INTO ingredients (
                        id, cafe_id, name, name_key, base_unit, current_stock, low_stock_threshold, created_at, updated_at
                    )
                    VALUES (
                        ${ingredientId}, ${cafeId}, ${name}, ${nameKey}, ${baseUnit}, ${initialStock}, ${lowStockThreshold}, NOW(), NOW()
                    )
                    RETURNING id, cafe_id, name, base_unit, current_stock, low_stock_threshold, updated_at
                `,
            ];
            if (initialStock > 0) {
                ops.push(tx`
                    INSERT INTO stock_ledger (
                        id, cafe_id, ingredient_id, change_qty, balance_after, reason, ref_id, notes, created_by
                    )
                    VALUES (
                        ${crypto.randomUUID()}, ${cafeId}, ${ingredientId}, ${initialStock}, ${initialStock},
                        'physical_adjustment', 'opening_balance', 'Initial opening stock', ${actorLabel}
                    )
                `);
            }
            return ops;
        });

        await recordCafeAudit(sql, {
            cafeSlug: cafeId,
            actorUserId: auth.user.id,
            actorName: auth.user.name,
            actorRole: auth.user.role,
            action: 'ingredient_created',
            targetType: 'ingredient',
            targetId: ingredientId,
            ip: getClientIp(request),
            details: `name=${name};unit=${baseUnit};initial=${initialStock}`,
        });

        return NextResponse.json({ ingredient: mapIngredient(txResults[0][0]) }, { status: 201 });
    } catch (err) {
        if (err?.code === '23505') {
            return NextResponse.json({ message: 'Ingredient with this name already exists' }, { status: 409 });
        }
        if (isMissingRecipeTableError(err)) {
            return NextResponse.json(
                { message: 'Recipe inventory requires database migration 012. Run npm run migrate first.' },
                { status: 503 }
            );
        }
        captureServerError({ err, route: '/api/inventory/[cafeId]/ingredients', message: 'Create ingredient error' });
        return NextResponse.json({ message: 'Failed to create ingredient' }, { status: 500 });
    }
}
