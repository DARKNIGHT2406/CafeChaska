import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import { roundQty } from '@/lib/recipeInventory';
import { PERMISSIONS } from '@/lib/permissions';
import { getClientIp } from '@/lib/rateLimit';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const SaveRecipeSchema = z.object({
    menuItemId: z.string().trim().min(1).max(120),
    lines: z
        .array(
            z.object({
                ingredientId: z.string().trim().min(1).max(120),
                quantityPerUnit: z.number().positive('Quantity per plate/unit must be greater than 0').max(1_000_000),
            })
        )
        .max(50),
});

export async function GET(request, context) {
    try {
        const { cafeId } = await context.params;
        const auth = await requireAuth(request, { cafeId, permission: PERMISSIONS.INVENTORY_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();

        const [menuRows, ingRows, recipeRows] = await Promise.all([
            sql`
                SELECT id, name, price, category_id, COALESCE(is_available, true) AS is_available
                FROM menu_items
                WHERE cafe_id = ${cafeId}
                ORDER BY name ASC
                LIMIT 500
            `,
            sql`
                SELECT id, name, base_unit, current_stock
                FROM ingredients
                WHERE cafe_id = ${cafeId}
                ORDER BY name ASC
            `,
            sql`
                SELECT r.id, r.menu_item_id, r.ingredient_id, r.quantity_per_unit,
                       i.name AS ingredient_name, i.base_unit
                FROM menu_item_recipes r
                JOIN ingredients i ON i.id = r.ingredient_id AND i.cafe_id = r.cafe_id
                WHERE r.cafe_id = ${cafeId}
                ORDER BY i.name ASC
            `,
        ]);

        return NextResponse.json(
            {
                menuItems: menuRows.map((m) => ({
                    id: String(m.id),
                    name: String(m.name),
                    price: Number(m.price),
                    isAvailable: Boolean(m.is_available),
                })),
                ingredients: ingRows.map((i) => ({
                    id: String(i.id),
                    name: String(i.name),
                    baseUnit: String(i.base_unit),
                    currentStock: roundQty(i.current_stock),
                })),
                recipes: recipeRows.map((r) => ({
                    id: String(r.id),
                    menuItemId: String(r.menu_item_id),
                    ingredientId: String(r.ingredient_id),
                    ingredientName: String(r.ingredient_name),
                    baseUnit: String(r.base_unit),
                    quantityPerUnit: roundQty(r.quantity_per_unit),
                })),
            },
            { headers: { 'Cache-Control': 'no-store' } }
        );
    } catch (err) {
        if (err?.code === '42P01') {
            return NextResponse.json(
                { message: 'Recipe inventory requires database migration 012. Run npm run migrate first.' },
                { status: 503 }
            );
        }
        captureServerError({ err, route: '/api/inventory/[cafeId]/recipes', message: 'Load recipes error' });
        return NextResponse.json({ message: 'Failed to load SOP recipes' }, { status: 500 });
    }
}

export async function PUT(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const { cafeId } = await context.params;
        const auth = await requireAuth(request, { cafeId, permission: PERMISSIONS.INVENTORY_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        const body = await request.json().catch(() => ({}));
        const parsed = SaveRecipeSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { message: parsed.error?.issues?.[0]?.message || 'Invalid recipe payload' },
                { status: 400 }
            );
        }

        const { menuItemId, lines } = parsed.data;
        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, cafeId);
        if (billingErr) return billingErr;

        const menuRows = await sql`
            SELECT id, name FROM menu_items WHERE id = ${menuItemId} AND cafe_id = ${cafeId} LIMIT 1
        `;
        if (menuRows.length === 0) {
            return NextResponse.json({ message: 'Menu item not found for this cafe' }, { status: 404 });
        }

        // Deduplicate lines by ingredientId safely
        const lineMap = new Map();
        for (const l of lines) {
            lineMap.set(l.ingredientId, roundQty(l.quantityPerUnit));
        }
        const uniqueLines = Array.from(lineMap.entries()).map(([ingredientId, quantityPerUnit]) => ({
            ingredientId,
            quantityPerUnit,
        }));

        if (uniqueLines.length > 0) {
            const ids = uniqueLines.map((l) => l.ingredientId);
            const validIngs = await sql`
                SELECT id FROM ingredients WHERE cafe_id = ${cafeId} AND id = ANY(${ids}::text[])
            `;
            if (validIngs.length !== uniqueLines.length) {
                return NextResponse.json(
                    { message: 'One or more ingredients do not belong to this cafe' },
                    { status: 400 }
                );
            }
        }

        await sql.transaction((tx) => {
            const ops = [
                tx`DELETE FROM menu_item_recipes WHERE cafe_id = ${cafeId} AND menu_item_id = ${menuItemId}`,
            ];
            for (const line of uniqueLines) {
                ops.push(tx`
                    INSERT INTO menu_item_recipes (
                        id, cafe_id, menu_item_id, ingredient_id, quantity_per_unit, created_at, updated_at
                    )
                    VALUES (
                        ${crypto.randomUUID()}, ${cafeId}, ${menuItemId}, ${line.ingredientId}, ${line.quantityPerUnit}, NOW(), NOW()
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
            action: 'menu_recipe_saved',
            targetType: 'menu_item',
            targetId: menuItemId,
            ip: getClientIp(request),
            details: `item=${menuRows[0].name};ingredientCount=${uniqueLines.length}`,
        });

        const savedRows = await sql`
            SELECT r.id, r.menu_item_id, r.ingredient_id, r.quantity_per_unit,
                   i.name AS ingredient_name, i.base_unit
            FROM menu_item_recipes r
            JOIN ingredients i ON i.id = r.ingredient_id AND i.cafe_id = r.cafe_id
            WHERE r.cafe_id = ${cafeId} AND r.menu_item_id = ${menuItemId}
            ORDER BY i.name ASC
        `;

        return NextResponse.json({
            menuItemId,
            recipes: savedRows.map((r) => ({
                id: String(r.id),
                menuItemId: String(r.menu_item_id),
                ingredientId: String(r.ingredient_id),
                ingredientName: String(r.ingredient_name),
                baseUnit: String(r.base_unit),
                quantityPerUnit: roundQty(r.quantity_per_unit),
            })),
        });
    } catch (err) {
        captureServerError({ err, route: '/api/inventory/[cafeId]/recipes', message: 'Save SOP recipe error' });
        return NextResponse.json({ message: 'Failed to save SOP recipe' }, { status: 500 });
    }
}
