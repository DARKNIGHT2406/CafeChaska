import { NextResponse } from 'next/server';
import { isSafeMenuMediaUrl } from '@/lib/cafeValidation';
import { ensureSchema, getSql, mapMenuItem } from '@/lib/db';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import {
    buildMenuCacheHeaders,
    canCachePublicCafeMenu,
    getMenuCacheSeconds,
    isFreshOrAuthenticatedMenuRequest,
} from '@/lib/menuCache';
import { PERMISSIONS } from '@/lib/permissions';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { deleteOwnedCafeBlobsBestEffort, isOwnedCafeBlobUrl } from '@/lib/uploadMagicBytes';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

// GET /api/menu-items/:cafeId?categoryId=... (Public for QR menu; admin fetches pass ?fresh=1 / auth)
export async function GET(request, context) {
    try {
        const { id: cafeId } = await context.params;
        const { searchParams } = new URL(request.url);
        const categoryId = searchParams.get('categoryId');

        await ensureSchema();
        const sql = getSql();
        const rows = categoryId && categoryId !== 'all'
            ? await sql`
                SELECT * FROM menu_items
                WHERE cafe_id = ${cafeId} AND category_id = ${categoryId}
                ORDER BY created_at ASC
                LIMIT 500
            `
            : await sql`
                SELECT * FROM menu_items
                WHERE cafe_id = ${cafeId}
                ORDER BY created_at ASC
                LIMIT 500
            `;

        const isFreshOrAuth = isFreshOrAuthenticatedMenuRequest(request);
        const cacheSeconds = getMenuCacheSeconds();
        const canCache =
            !isFreshOrAuth &&
            cacheSeconds > 0 &&
            rows.length > 0 &&
            (await canCachePublicCafeMenu(sql, cafeId));

        return NextResponse.json(rows.map(mapMenuItem), {
            headers: buildMenuCacheHeaders({ isFreshOrAuth, canCache, cacheSeconds }),
        });
    } catch (err) {
        captureServerError({ err, route: '/api/menu-items/[id]', message: 'List menu items error' });
        return NextResponse.json(
            { message: 'Failed to load menu items' },
            { status: 500, headers: { 'Cache-Control': 'no-store' } }
        );
    }
}

// PUT /api/menu-items/:id (Protected)
export async function PUT(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireAuth(request, { permission: PERMISSIONS.MENU_AVAILABILITY });
        if (auth.errorResponse) return auth.errorResponse;

        const { id } = await context.params;
        const cafeId = auth.cafe.slug;
        const body = await request.json().catch(() => ({}));

        if (auth.user.role === 'staff') {
            const disallowedKeys = Object.keys(body || {}).filter((k) => k !== 'isAvailable');
            if (disallowedKeys.length > 0 || typeof body?.isAvailable !== 'boolean') {
                return NextResponse.json(
                    { message: 'Forbidden: staff can only toggle item availability' },
                    { status: 403 }
                );
            }
        }

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, cafeId);
        if (billingErr) return billingErr;
        const existing = await sql`
            SELECT * FROM menu_items
            WHERE id = ${id} AND cafe_id = ${cafeId}
            LIMIT 1
        `;
        if (existing.length === 0) {
            return NextResponse.json({ message: 'Item not found' }, { status: 404 });
        }
        const cur = existing[0];

        const nextCategoryId = body.categoryId ?? cur.category_id;
        if (body.categoryId && body.categoryId !== cur.category_id) {
            const catRows = await sql`
                SELECT id FROM categories
                WHERE id = ${nextCategoryId} AND cafe_id = ${cafeId}
                LIMIT 1
            `;
            if (catRows.length === 0) {
                return NextResponse.json({ message: 'Invalid category for this cafe' }, { status: 400 });
            }
        }

        const nextName = body.name !== undefined ? String(body.name).trim() : cur.name;
        const nextPrice = body.price !== undefined ? Math.round(Number(body.price) * 100) / 100 : Number(cur.price);
        if (!nextName || nextName.length > 120 || !Number.isFinite(nextPrice) || nextPrice < 0 || nextPrice > 1_000_000) {
            return NextResponse.json({ message: 'Valid item name (1-120 chars) and valid non-negative price are required' }, { status: 400 });
        }

        const isSafeMedia = (url) => isSafeMenuMediaUrl(url, 2_000_000);

        const prevImageUrl = String(cur.image_url || '').trim();
        const prevVideoUrl = String(cur.video_url || '').trim();
        const nextImageUrl = body.imageUrl !== undefined ? String(body.imageUrl).trim() : prevImageUrl;
        const nextVideoUrl = body.videoUrl !== undefined ? String(body.videoUrl).trim() : prevVideoUrl;
        if (
            (body.imageUrl !== undefined && nextImageUrl !== prevImageUrl && !isSafeMedia(nextImageUrl)) ||
            (body.videoUrl !== undefined && nextVideoUrl !== prevVideoUrl && !isSafeMedia(nextVideoUrl))
        ) {
            return NextResponse.json({ message: 'Invalid media URL scheme or size' }, { status: 400 });
        }

        let nextImages = cur.images || [];
        if (body.images !== undefined) {
            const prevSet = new Set(Array.isArray(cur.images) ? cur.images.map((u) => String(u).trim()) : []);
            if (
                !Array.isArray(body.images) ||
                body.images.length > 12 ||
                body.images.some((u) => !prevSet.has(String(u || '').trim()) && !isSafeMedia(u))
            ) {
                return NextResponse.json({ message: 'Invalid gallery images' }, { status: 400 });
            }
            nextImages = body.images.map((u) => String(u).trim()).filter(Boolean);
        }

        let nextIngredients = cur.ingredients || [];
        if (body.ingredients !== undefined) {
            nextIngredients = Array.isArray(body.ingredients)
                ? body.ingredients.slice(0, 40).map((i) => String(i).trim().slice(0, 60)).filter(Boolean)
                : [];
        }

        const nextDescription = body.description !== undefined
            ? String(body.description).trim().slice(0, 1000)
            : cur.description;

        if (body.isAvailable !== undefined && typeof body.isAvailable !== 'boolean') {
            return NextResponse.json({ message: 'isAvailable must be a boolean' }, { status: 400 });
        }

        const images = JSON.stringify(nextImages);
        const ingredients = JSON.stringify(nextIngredients);
        const nextIsVeg = typeof body.isVeg === 'boolean' ? body.isVeg : (cur.is_veg ?? null);
        const nextIsAvailable = typeof body.isAvailable === 'boolean' ? body.isAvailable : cur.is_available !== false;

        const rows = await sql`
            UPDATE menu_items
            SET
                name = ${nextName},
                description = ${nextDescription},
                price = ${nextPrice},
                image_url = ${nextImageUrl},
                images = ${images}::jsonb,
                video_url = ${nextVideoUrl},
                ingredients = ${ingredients}::jsonb,
                category_id = ${nextCategoryId},
                is_veg = ${nextIsVeg},
                is_available = ${nextIsAvailable}
            WHERE id = ${id} AND cafe_id = ${cafeId}
            RETURNING *
        `;

        const candidateCleanup = [
            prevImageUrl,
            prevVideoUrl,
            ...(Array.isArray(cur.images) ? cur.images : []),
        ].filter((u) => isOwnedCafeBlobUrl(u, cafeId));

        if (candidateCleanup.length > 0) {
            const activeSet = new Set([nextImageUrl, nextVideoUrl, ...nextImages].filter(Boolean));
            const stillOtherRows = await sql`
                SELECT image_url, video_url, images
                FROM menu_items
                WHERE cafe_id = ${cafeId} AND id <> ${id}
            `.catch(() => []);
            for (const other of stillOtherRows) {
                if (other.image_url) activeSet.add(String(other.image_url).trim());
                if (other.video_url) activeSet.add(String(other.video_url).trim());
                if (Array.isArray(other.images)) {
                    for (const u of other.images) activeSet.add(String(u).trim());
                }
            }
            await deleteOwnedCafeBlobsBestEffort({
                urls: candidateCleanup,
                cafeSlug: cafeId,
                excludeUrls: Array.from(activeSet),
            });
        }

        return NextResponse.json(mapMenuItem(rows[0]));
    } catch (err) {
        captureServerError({ err, route: '/api/menu-items/[id]', message: 'Update menu item error' });
        return NextResponse.json({ message: 'Failed to update menu item' }, { status: 500 });
    }
}

// DELETE /api/menu-items/:id (Protected)
export async function DELETE(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireAuth(request, { permission: PERMISSIONS.MENU_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        const { id } = await context.params;
        const cafeId = auth.cafe.slug;

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, cafeId);
        if (billingErr) return billingErr;
        const rows = await sql`
            DELETE FROM menu_items
            WHERE id = ${id} AND cafe_id = ${cafeId}
            RETURNING *
        `;
        if (rows.length === 0) {
            return NextResponse.json({ message: 'Item not found' }, { status: 404 });
        }

        const deleted = rows[0];
        const candidateCleanup = [
            deleted.image_url,
            deleted.video_url,
            ...(Array.isArray(deleted.images) ? deleted.images : []),
        ].filter((u) => isOwnedCafeBlobUrl(u, cafeId));
        if (candidateCleanup.length > 0) {
            const otherRows = await sql`
                SELECT image_url, video_url, images FROM menu_items WHERE cafe_id = ${cafeId}
            `.catch(() => []);
            const activeSet = new Set();
            for (const other of otherRows) {
                if (other.image_url) activeSet.add(String(other.image_url).trim());
                if (other.video_url) activeSet.add(String(other.video_url).trim());
                if (Array.isArray(other.images)) {
                    for (const u of other.images) activeSet.add(String(u).trim());
                }
            }
            await deleteOwnedCafeBlobsBestEffort({
                urls: candidateCleanup,
                cafeSlug: cafeId,
                excludeUrls: Array.from(activeSet),
            });
        }

        return NextResponse.json({ message: 'Item deleted' });
    } catch (err) {
        captureServerError({ err, route: '/api/menu-items/[id]', message: 'Delete menu item error' });
        return NextResponse.json({ message: 'Failed to delete menu item' }, { status: 500 });
    }
}
