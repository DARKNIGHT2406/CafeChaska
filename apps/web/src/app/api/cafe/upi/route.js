import bcrypt from 'bcryptjs';
import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import { mapCafeProfile } from '@/lib/cafeSettings';
import { requireCafeAdmin, verifySameOrigin } from '@/lib/serverAuth';
import {
    checkPersistentRateLimit,
    clearPersistentRateLimit,
    getClientIp,
    incrementPersistentRateLimit,
} from '@/lib/rateLimit';
import { buildUpiPaymentPayload, validateUpiConfig } from '@/lib/upi';
import { recordUpiSettingsAudit } from '@/lib/paymentAudit';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const MAX_CAFE_UPI_FAILS = 5;
const MAX_IP_UPI_FAILS = 15;
const UPI_FAIL_WINDOW_MS = 15 * 60_000;

export async function PATCH(request) {
    const originErr = verifySameOrigin(request);
    if (originErr) return originErr;

    const auth = await requireCafeAdmin(request);
    if (auth.errorResponse) return auth.errorResponse;

    const cafeSlug = auth.cafe.slug;
    const ip = getClientIp(request);

    try {
        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, cafeSlug);
        if (billingErr) return billingErr;

        const body = await request.json().catch(() => ({}));
        if (body.cafeId && body.cafeId !== cafeSlug) {
            return NextResponse.json({ message: 'Forbidden: cross-cafe access denied' }, { status: 403 });
        }

        const cafeLimitOpts = {
            keyPrefix: 'upi-fail-cafe',
            identifier: cafeSlug,
            includeIp: false,
            maxRequests: MAX_CAFE_UPI_FAILS,
            windowMs: UPI_FAIL_WINDOW_MS,
        };
        const ipLimitOpts = {
            keyPrefix: 'upi-fail-ip',
            identifier: '',
            includeIp: true,
            maxRequests: MAX_IP_UPI_FAILS,
            windowMs: UPI_FAIL_WINDOW_MS,
        };

        const limitErr =
            (await checkPersistentRateLimit(sql, request, cafeLimitOpts)) ||
            (await checkPersistentRateLimit(sql, request, ipLimitOpts));
        if (limitErr) return limitErr;

        const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
        if (!currentPassword) {
            return NextResponse.json(
                { message: 'Current password is required to update UPI payment settings' },
                { status: 400 }
            );
        }

        const rows = await sql`
            SELECT id, slug, name, theme, password, upi_id, upi_payee_name, created_at
            FROM cafes
            WHERE slug = ${cafeSlug}
            LIMIT 1
        `;
        if (rows.length === 0) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }

        const existing = rows[0];
        const validation = validateUpiConfig(body.upiId ?? '', body.upiPayeeName ?? '', existing.name || existing.slug);
        if (!validation.valid) {
            await recordUpiSettingsAudit(sql, {
                cafeSlug,
                actorUserId: auth.user.id,
                actorName: auth.user.name,
                oldUpiId: existing.upi_id,
                newUpiId: String(body.upiId || '').trim(),
                oldPayeeName: existing.upi_payee_name,
                newPayeeName: String(body.upiPayeeName || '').trim(),
                ip,
                success: false,
                reason: 'invalid_format',
            });
            return NextResponse.json({ message: validation.error }, { status: 400 });
        }

        let passwordHash = existing.password;
        try {
            const ownerUserRows = await sql`
                SELECT password_hash
                FROM cafe_users
                WHERE id = ${auth.user.id} AND cafe_id = ${cafeSlug}
                LIMIT 1
            `;
            if (ownerUserRows[0]?.password_hash) {
                passwordHash = ownerUserRows[0].password_hash;
            }
        } catch (userLookupErr) {
            const code = userLookupErr?.code;
            if (code !== '42P01' && code !== '42703') {
                throw userLookupErr;
            }
        }

        const passwordMatch = await bcrypt.compare(currentPassword, passwordHash);
        if (!passwordMatch) {
            await Promise.all([
                incrementPersistentRateLimit(sql, request, cafeLimitOpts),
                incrementPersistentRateLimit(sql, request, ipLimitOpts),
                recordUpiSettingsAudit(sql, {
                    cafeSlug,
                    actorUserId: auth.user.id,
                    actorName: auth.user.name,
                    oldUpiId: existing.upi_id,
                    newUpiId: validation.upiId,
                    oldPayeeName: existing.upi_payee_name,
                    newPayeeName: validation.payeeName,
                    ip,
                    success: false,
                    reason: 'wrong_password',
                }),
            ]);
            return NextResponse.json({ message: 'Current password is incorrect' }, { status: 401 });
        }

        await Promise.all([
            clearPersistentRateLimit(sql, request, cafeLimitOpts),
            clearPersistentRateLimit(sql, request, ipLimitOpts),
        ]);

        const nextUpiId = validation.upiId || null;
        const nextPayeeName = nextUpiId ? validation.payeeName : null;

        const updatedRows = await sql`
            UPDATE cafes
            SET upi_id = ${nextUpiId},
                upi_payee_name = ${nextPayeeName}
            WHERE slug = ${cafeSlug}
            RETURNING id, slug, name, logo_url, theme, upi_id, upi_payee_name,
                      COALESCE(order_code_enabled, false) AS order_code_enabled,
                      COALESCE(gst_enabled, false) AS gst_enabled,
                      COALESCE(gstin, '') AS gstin,
                      COALESCE(gst_rate, 5) AS gst_rate,
                      created_at
        `;

        const cafe = mapCafeProfile(updatedRows[0]);
        await recordUpiSettingsAudit(sql, {
            cafeSlug,
            actorUserId: auth.user.id,
            actorName: auth.user.name,
            oldUpiId: existing.upi_id,
            newUpiId: cafe.upiId,
            oldPayeeName: existing.upi_payee_name,
            newPayeeName: cafe.upiPayeeName,
            ip,
            success: true,
            reason: nextUpiId ? 'updated' : 'disabled',
        });

        const previewUpi = cafe.upiId
            ? await buildUpiPaymentPayload({
                  upiId: cafe.upiId,
                  payeeName: cafe.upiPayeeName,
                  cafeName: cafe.name,
                  amount: 1,
                  reference: `TEST${cafe.slug.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 6)}`,
              })
            : null;

        return NextResponse.json({ cafe, previewUpi });
    } catch (err) {
        captureServerError({ err, route: '/api/cafe/upi', message: 'Update cafe UPI settings error' });
        return NextResponse.json({ message: 'Failed to update UPI payment settings' }, { status: 500 });
    }
}

export { PATCH as PUT };
