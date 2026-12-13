import { NextResponse } from 'next/server';
import { requireCafeAdmin } from '@/lib/serverAuth';
import { getCafeBySlug, updateCafeProfileName } from '@/lib/cafeSettings';

export const runtime = 'nodejs';

export async function GET(request) {
    try {
        const auth = await requireCafeAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const cafe = await getCafeBySlug(auth.cafe.slug);
        if (!cafe) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }
        return NextResponse.json({ cafe });
    } catch (err) {
        console.error('Get cafe settings error:', err);
        return NextResponse.json({ message: 'Failed to load cafe settings' }, { status: 500 });
    }
}

export async function PATCH(request) {
    try {
        const auth = await requireCafeAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const body = await request.json().catch(() => ({}));
        if (body.cafeId && body.cafeId !== auth.cafe.slug) {
            return NextResponse.json({ message: 'Forbidden: cross-cafe access denied' }, { status: 403 });
        }

        const result = await updateCafeProfileName(auth.cafe.slug, body.name);
        if (result.error) {
            return NextResponse.json({ message: result.error }, { status: result.status });
        }

        return NextResponse.json({ cafe: result.cafe });
    } catch (err) {
        console.error('Update cafe settings error:', err);
        return NextResponse.json({ message: 'Failed to update cafe settings' }, { status: 500 });
    }
}
