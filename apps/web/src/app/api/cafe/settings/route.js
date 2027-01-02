import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { isBillingEnabled, loadCafeEntitlement, requireActiveSubscriptionWrite } from '@/lib/billing';
import { requireCafeAdmin, verifySameOrigin } from '@/lib/serverAuth';
import { getCafeBySlug, updateCafeProfile } from '@/lib/cafeSettings';
import { deriveDailyOrderCode } from '@/lib/orderCode';
import { buildUpiPaymentPayload } from '@/lib/upi';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function GET(request) {
    try {
        const auth = await requireCafeAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();

        const cafe = await getCafeBySlug(auth.cafe.slug);
        if (!cafe) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }

        const billingEnabled = isBillingEnabled();
        let entitlement = null;
        if (billingEnabled) {
            const loaded = await loadCafeEntitlement(sql, auth.cafe.slug);
            entitlement = loaded?.entitlement || null;
        }

        const previewUpi = cafe.upiId
            ? await buildUpiPaymentPayload({
                  upiId: cafe.upiId,
                  payeeName: cafe.upiPayeeName,
                  cafeName: cafe.name,
                  amount: 1,
                  reference: `TEST${cafe.slug.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 6)}`,
              })
            : null;

        const dailyOrderCode = cafe.orderCodeEnabled ? deriveDailyOrderCode(cafe.slug) : null;
        return NextResponse.json({
            cafe,
            previewUpi,
            dailyOrderCode,
            billingEnabled,
            entitlement,
            user: {
                id: auth.user.id,
                name: auth.user.name,
                username: auth.user.username,
                email: auth.user.email || null,
                emailVerified: Boolean(auth.user.emailVerified),
                emailVerificationRequired: Boolean(auth.user.emailVerificationRequired),
                phone: auth.user.phone || '',
                role: auth.user.role,
                mustChangePassword: Boolean(auth.user.mustChangePassword),
            },
        }, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (err) {
        captureServerError({ err, route: '/api/cafe/settings', message: 'Get cafe settings error' });
        return NextResponse.json({ message: 'Failed to load cafe settings' }, { status: 500 });
    }
}

export async function PATCH(request) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireCafeAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, auth.cafe.slug);
        if (billingErr) return billingErr;

        const body = await request.json().catch(() => ({}));
        if (body.cafeId && body.cafeId !== auth.cafe.slug) {
            return NextResponse.json({ message: 'Forbidden: cross-cafe access denied' }, { status: 403 });
        }

        const hasLogoField = Object.prototype.hasOwnProperty.call(body, 'logoUrl')
            || Object.prototype.hasOwnProperty.call(body, 'logo_url');
        const incomingLogo = Object.prototype.hasOwnProperty.call(body, 'logoUrl') ? body.logoUrl : body.logo_url;

        const hasAddressField = Object.prototype.hasOwnProperty.call(body, 'address');
        const hasOrderCodeField = Object.prototype.hasOwnProperty.call(body, 'orderCodeEnabled');
        const hasGstEnabledField = Object.prototype.hasOwnProperty.call(body, 'gstEnabled');
        const hasGstinField = Object.prototype.hasOwnProperty.call(body, 'gstin');
        const hasGstRateField = Object.prototype.hasOwnProperty.call(body, 'gstRate');
        const hasRecipeInventoryField = Object.prototype.hasOwnProperty.call(body, 'recipeInventoryEnabled');

        const result = await updateCafeProfile(auth.cafe.slug, {
            name: body.name,
            ...(hasAddressField ? { address: body.address } : {}),
            ...(hasLogoField ? { logoUrl: incomingLogo } : {}),
            ...(hasOrderCodeField ? { orderCodeEnabled: body.orderCodeEnabled } : {}),
            ...(hasGstEnabledField ? { gstEnabled: body.gstEnabled } : {}),
            ...(hasGstinField ? { gstin: body.gstin } : {}),
            ...(hasGstRateField ? { gstRate: body.gstRate } : {}),
            ...(hasRecipeInventoryField ? { recipeInventoryEnabled: body.recipeInventoryEnabled } : {}),
        });
        if (result.error) {
            return NextResponse.json({ message: result.error }, { status: result.status });
        }

        const dailyOrderCode = result.cafe.orderCodeEnabled ? deriveDailyOrderCode(result.cafe.slug) : null;
        return NextResponse.json({ cafe: result.cafe, dailyOrderCode }, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (err) {
        captureServerError({ err, route: '/api/cafe/settings', message: 'Update cafe settings error' });
        return NextResponse.json({ message: 'Failed to update cafe settings' }, { status: 500 });
    }
}
