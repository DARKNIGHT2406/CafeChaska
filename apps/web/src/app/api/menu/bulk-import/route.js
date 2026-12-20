import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { ensureSchema, getSql, mapCategory, mapMenuItem } from '@/lib/db';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import { PERMISSIONS } from '@/lib/permissions';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import {
    BulkImportRequestSchema,
    getCategoryPlaceholderUrl,
    rejectClientTenantFields,
    verifyRouteOwnershipFromReferer,
} from '@/lib/menuAiValidation';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function POST(request) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireAuth(request, { permission: PERMISSIONS.MENU_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        const cafeId = auth.cafe.slug;
        const refererErr = verifyRouteOwnershipFromReferer(request, cafeId);
        if (refererErr) return refererErr;

        const body = await request.json().catch(() => null);
        const tenantErr = rejectClientTenantFields(request, body);
        if (tenantErr) return tenantErr;

        const parsed = BulkImportRequestSchema.safeParse(body);
        if (!parsed.success) {
            const firstMsg = parsed.error?.issues?.[0]?.message || 'Invalid menu import payload';
            return NextResponse.json({ message: firstMsg }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, cafeId);
        if (billingErr) return billingErr;

        const existingCategoryRows = await sql`
            SELECT id, name, cafe_id, created_at
            FROM categories
            WHERE cafe_id = ${cafeId}
        `;

        const categoryByLowerName = new Map();
        for (const row of existingCategoryRows) {
            const key = String(row.name || '').trim().toLowerCase();
            if (key && !categoryByLowerName.has(key)) {
                categoryByLowerName.set(key, {
                    id: row.id,
                    name: row.name,
                    isNew: false,
                });
            }
        }

        const newCategoriesToInsert = [];
        const resolvedItems = [];

        for (const item of parsed.data.items) {
            const catKey = item.category.toLowerCase();
            let categoryEntry = categoryByLowerName.get(catKey);
            if (!categoryEntry) {
                categoryEntry = {
                    id: crypto.randomUUID(),
                    name: item.category,
                    isNew: true,
                };
                categoryByLowerName.set(catKey, categoryEntry);
                newCategoriesToInsert.push(categoryEntry);
            }

            const imageUrl = item.imageUrl || getCategoryPlaceholderUrl(categoryEntry.name);
            resolvedItems.push({
                id: crypto.randomUUID(),
                name: item.name,
                description: item.description || '',
                price: item.price,
                imageUrl,
                categoryId: categoryEntry.id,
                isVeg: Boolean(item.isVeg),
                isAvailable: true,
            });
        }

        const txResults = await sql.transaction((tx) => {
            const queries = [];
            for (const cat of newCategoriesToInsert) {
                queries.push(
                    tx`
                        INSERT INTO categories (id, name, cafe_id)
                        VALUES (${cat.id}, ${cat.name}, ${cafeId})
                        RETURNING id, name, cafe_id, created_at
                    `
                );
            }
            for (const item of resolvedItems) {
                queries.push(
                    tx`
                        INSERT INTO menu_items (
                            id, name, description, price, image_url, images, video_url, ingredients, category_id, cafe_id, is_veg, is_available
                        )
                        VALUES (
                            ${item.id},
                            ${item.name},
                            ${item.description},
                            ${item.price},
                            ${item.imageUrl},
                            ${'[]'}::jsonb,
                            ${''},
                            ${'[]'}::jsonb,
                            ${item.categoryId},
                            ${cafeId},
                            ${item.isVeg},
                            ${item.isAvailable}
                        )
                        RETURNING *
                    `
                );
            }
            return queries;
        });

        const insertedCategoryRows = txResults.slice(0, newCategoriesToInsert.length).flat();
        const insertedItemRows = txResults.slice(newCategoriesToInsert.length).flat();

        const touchedCategoryCount = new Set(resolvedItems.map((i) => i.categoryId)).size;

        return NextResponse.json(
            {
                importedCount: insertedItemRows.length || resolvedItems.length,
                newCategoriesCount: newCategoriesToInsert.length,
                categoriesCount: touchedCategoryCount,
                categories: [...existingCategoryRows, ...insertedCategoryRows].map(mapCategory),
                items: insertedItemRows.map(mapMenuItem),
            },
            { status: 201 }
        );
    } catch (err) {
        captureServerError({ err, route: '/api/menu/bulk-import', message: 'Bulk menu import error' });
        return NextResponse.json(
            { message: 'Failed to import menu items. No partial changes were saved.' },
            { status: 500 }
        );
    }
}
