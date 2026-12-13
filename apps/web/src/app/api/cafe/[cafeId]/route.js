import { NextResponse } from 'next/server';
import { requireCafeAdmin } from '@/lib/serverAuth';
import { getCafeBySlug, updateCafeProfileName } from '@/lib/cafeSettings';

export const runtime = 'nodejs';

export async function GET(request, context) {
    try {
        const { cafeId } = await context.params;
        const auth = await requireCafeAdmin(request, cafeId);
        if (auth.errorResponse) return auth.errorResponse;

        const cafe = await getCafeBySlug(cafeId);
        if (!cafe) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }
        return NextResponse.json({ cafe });
    } catch (err) {
        console.error('Get cafe by id error:', err);
        return NextResponse.json({ message: 'Failed to load cafe settings' }, { status: 500 });
    }
}

export async function PATCH(request, context) {
    try {
        const { cafeId } = await context.params;
        const auth = await requireCafeAdmin(request, cafeId);
        if (auth.errorResponse) return auth.errorResponse;

        const body = await request.json().catch(() => ({}));
        const result = await updateCafeProfileName(cafeId, body.name);
        if (result.error) {
            return NextResponse.json({ message: result.error }, { status: result.status });
        }
        return NextResponse.json({ cafe: result.cafe });
    } catch (err) {
        console.error('Update cafe by id error:', err);
        return NextResponse.json({ message: 'Failed to update cafe settings' }, { status: 500 });
    }
}
