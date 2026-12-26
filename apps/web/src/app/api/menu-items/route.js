import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { isSafeMenuMediaUrl } from '@/lib/cafeValidation';
import { ensureSchema, getSql, mapMenuItem } from '@/lib/db';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import { PERMISSIONS } from '@/lib/permissions';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const MAX_ITEM_NAME_LEN = 120;
const MAX_ITEM_DESC_LEN = 1000;
const MAX_MEDIA_ITEMS = 12;
const MAX_MEDIA_URL_LEN = 2_000_000; // Allow legacy data: URLs while capping payload bloat
const MAX_INGREDIENTS = 40;

function isSafeMediaUrl(url) {
    return isSafeMenuMediaUrl(url, MAX_MEDIA_URL_LEN);
}

function sanitizeStringArray(arr, maxLen, maxItemLen, validateFn) {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const raw of arr.slice(0, maxLen)) {
        if (typeof raw !== 'string') continue;
        const val = raw.trim().slice(0, maxItemLen);
        if (!val) continue;
        if (validateFn && !validateFn(val)) return null;
        out.push(val);
    }
    return out;
}

export async function POST(request) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireAuth(request, { permission: PERMISSIONS.MENU_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        const body = await request.json().catch(() => ({}));
        const cafeId = auth.cafe.slug;
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        const price = Math.round(Number(body.price) * 100) / 100;
        const categoryId = typeof body.categoryId === 'string' ? body.categoryId.trim() : '';

        if (!name || name.length > MAX_ITEM_NAME_LEN || !categoryId || !Number.isFinite(price) || price < 0 || price > 1_000_000) {
            return NextResponse.json({ message: 'Valid item name (1-120 chars), valid price, and categoryId are required' }, { status: 400 });
        }

        if (body.isAvailable !== undefined && typeof body.isAvailable !== 'boolean') {
            return NextResponse.json({ message: 'isAvailable must be a boolean' }, { status: 400 });
        }

        const imageUrl = typeof body.imageUrl === 'string' ? body.imageUrl.trim() : '';
        const videoUrl = typeof body.videoUrl === 'string' ? body.videoUrl.trim() : '';
        if (!isSafeMediaUrl(imageUrl) || !isSafeMediaUrl(videoUrl)) {
            return NextResponse.json({ message: 'Invalid media URL scheme or size' }, { status: 400 });
        }

        const cleanImages = sanitizeStringArray(body.images, MAX_MEDIA_ITEMS, MAX_MEDIA_URL_LEN, isSafeMediaUrl);
        if (cleanImages === null) {
            return NextResponse.json({ message: 'Invalid gallery image URL' }, { status: 400 });
        }
        const cleanIngredients = sanitizeStringArray(body.ingredients, MAX_INGREDIENTS, 60);

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, cafeId);
        if (billingErr) return billingErr;

        const catRows = await sql`
            SELECT id FROM categories
            WHERE id = ${categoryId} AND cafe_id = ${cafeId}
            LIMIT 1
        `;
        if (catRows.length === 0) {
            return NextResponse.json({ message: 'Invalid category for this cafe' }, { status: 400 });
        }

        const id = crypto.randomUUID();
        const images = JSON.stringify(cleanImages);
        const ingredients = JSON.stringify(cleanIngredients);
        const description = typeof body.description === 'string' ? body.description.trim().slice(0, MAX_ITEM_DESC_LEN) : '';
        const isVeg = typeof body.isVeg === 'boolean' ? body.isVeg : null;
        const isAvailable = typeof body.isAvailable === 'boolean' ? body.isAvailable : true;

        const rows = await sql`
            INSERT INTO menu_items (
                id, name, description, price, image_url, images, video_url, ingredients, category_id, cafe_id, is_veg, is_available
            )
            VALUES (
                ${id},
                ${name},
                ${description},
                ${price},
                ${imageUrl},
                ${images}::jsonb,
                ${videoUrl},
                ${ingredients}::jsonb,
                ${categoryId},
                ${cafeId},
                ${isVeg},
                ${isAvailable}
            )
            RETURNING *
        `;
        return NextResponse.json(mapMenuItem(rows[0]), { status: 201 });
    } catch (err) {
        captureServerError({ err, route: '/api/menu-items', message: 'Create menu item error' });
        return NextResponse.json({ message: 'Failed to create menu item' }, { status: 500 });
    }
}
