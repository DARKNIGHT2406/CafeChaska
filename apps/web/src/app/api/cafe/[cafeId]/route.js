import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import { requireCafeAdmin, verifySameOrigin } from '@/lib/serverAuth';
import { getCafeBySlug, updateCafeProfile } from '@/lib/cafeSettings';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function GET(request, context) {
    try {
        const { cafeId } = await context.params;
        const auth = await requireCafeAdmin(request, cafeId);
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, auth.cafe.slug);
        if (billingErr) return billingErr;

        const cafe = await getCafeBySlug(cafeId);
        if (!cafe) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }
        return NextResponse.json({ cafe });
    } catch (err) {
        captureServerError({ err, route: '/api/cafe/[cafeId]', message: 'Get cafe by id error' });
        return NextResponse.json({ message: 'Failed to load cafe settings' }, { status: 500 });
    }
}

export async function PATCH(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const { cafeId } = await context.params;
        const auth = await requireCafeAdmin(request, cafeId);
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, auth.cafe.slug);
        if (billingErr) return billingErr;

        const body = await request.json().catch(() => ({}));
        const hasLogoField = Object.prototype.hasOwnProperty.call(body, 'logoUrl')
            || Object.prototype.hasOwnProperty.call(body, 'logo_url');
        const incomingLogo = Object.prototype.hasOwnProperty.call(body, 'logoUrl') ? body.logoUrl : body.logo_url;

        const result = await updateCafeProfile(cafeId, {
            name: body.name,
            ...(hasLogoField ? { logoUrl: incomingLogo } : {}),
        });
        if (result.error) {
            return NextResponse.json({ message: result.error }, { status: result.status });
        }
        return NextResponse.json({ cafe: result.cafe });
    } catch (err) {
        captureServerError({ err, route: '/api/cafe/[cafeId]', message: 'Update cafe by id error' });
        return NextResponse.json({ message: 'Failed to update cafe settings' }, { status: 500 });
    }
}
