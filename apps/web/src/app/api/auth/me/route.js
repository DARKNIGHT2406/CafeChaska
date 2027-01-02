import { NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { isBillingEnabled, loadCafeEntitlement } from '@/lib/billing';
import { getCafeBySlug } from '@/lib/cafeSettings';
import { deriveDailyOrderCode } from '@/lib/orderCode';
import { requireAuth } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function GET(request) {
    try {
        const auth = await requireAuth(request, { allowMustChangePassword: true, allowUnverifiedEmail: true });
        if (auth.errorResponse) return auth.errorResponse;

        const cafe = await getCafeBySlug(auth.cafe.slug);
        if (!cafe) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }

        const billingEnabled = isBillingEnabled();
        let entitlement = null;
        if (billingEnabled) {
            const sql = getSql();
            const loaded = await loadCafeEntitlement(sql, auth.cafe.slug);
            entitlement = loaded?.entitlement || null;
        }

        const dailyOrderCode =
            cafe.orderCodeEnabled && !auth.user.mustChangePassword && !auth.user.emailVerificationRequired
                ? deriveDailyOrderCode(cafe.slug)
                : null;

        return NextResponse.json({
            billingEnabled,
            entitlement,
            cafe: {
                id: cafe.id,
                slug: cafe.slug,
                name: cafe.name,
                address: cafe.address || '',
                logoUrl: cafe.logoUrl,
                logo_url: cafe.logo_url,
                theme: cafe.theme,
                upiEnabled: cafe.upiEnabled,
                orderCodeEnabled: cafe.orderCodeEnabled,
                dailyOrderCode,
                gstEnabled: cafe.gstEnabled,
                recipeInventoryEnabled: Boolean(cafe.recipeInventoryEnabled),
            },
            user: {
                id: auth.user.id,
                name: auth.user.name,
                username: auth.user.username,
                email: auth.user.email || null,
                emailVerified: Boolean(auth.user.emailVerified),
                emailVerificationRequired: Boolean(auth.user.emailVerificationRequired),
                phone: auth.user.phone || '',
                role: auth.user.role,
                mustChangePassword: auth.user.mustChangePassword,
            },
        }, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (err) {
        captureServerError({ err, route: '/api/auth/me', message: 'Get current auth user error' });
        return NextResponse.json({ message: 'Failed to load profile' }, { status: 500 });
    }
}
