import bcrypt from 'bcryptjs';
import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { mapCafeProfile } from '@/lib/cafeSettings';
import { requireCafeAdmin, verifySameOrigin } from '@/lib/serverAuth';
import {
    clearPersistentRateLimit,
    enforcePersistentRateLimit,
    getClientIp,
} from '@/lib/rateLimit';
import { buildUpiPaymentPayload, validateUpiConfig } from '@/lib/upi';
import { recordUpiSettingsAudit } from '@/lib/paymentAudit';

export const runtime = 'nodejs';

export async function PATCH(request) {
    const originErr = verifySameOrigin(request);
    if (originErr) return originErr;

    const auth = requireCafeAdmin(request);
    if (auth.errorResponse) return auth.errorResponse;

    const cafeSlug = auth.cafe.slug;
    const ip = getClientIp(request);

    try {
        await ensureSchema();
        const sql = getSql();

        const body = await request.json().catch(() => ({}));
        if (body.cafeId && body.cafeId !== cafeSlug) {
            return NextResponse.json({ message: 'Forbidden: cross-cafe access denied' }, { status: 403 });
        }

        const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
        if (!currentPassword) {
            return NextResponse.json(
                { message: 'Current password is required to update UPI payment settings' },
                { status: 400 }
            );
        }

        const limitErr = await enforcePersistentRateLimit(sql, request, {
            keyPrefix: 'upi-settings-fail',
            identifier: cafeSlug,
            maxRequests: 8,
            windowMs: 15 * 60_000,
        });
        if (limitErr) return limitErr;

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

        const passwordMatch = await bcrypt.compare(currentPassword, existing.password);
        if (!passwordMatch) {
            await recordUpiSettingsAudit(sql, {
                cafeSlug,
                oldUpiId: existing.upi_id,
                newUpiId: validation.upiId,
                oldPayeeName: existing.upi_payee_name,
                newPayeeName: validation.payeeName,
                ip,
                success: false,
                reason: 'wrong_password',
            });
            return NextResponse.json({ message: 'Current password is incorrect' }, { status: 401 });
        }

        await clearPersistentRateLimit(sql, request, {
            keyPrefix: 'upi-settings-fail',
            identifier: cafeSlug,
        });

        const nextUpiId = validation.upiId || null;
        const nextPayeeName = nextUpiId ? validation.payeeName : null;

        const updatedRows = await sql`
            UPDATE cafes
            SET upi_id = ${nextUpiId},
                upi_payee_name = ${nextPayeeName}
            WHERE slug = ${cafeSlug}
            RETURNING id, slug, name, theme, upi_id, upi_payee_name, created_at
        `;

        const cafe = mapCafeProfile(updatedRows[0]);
        await recordUpiSettingsAudit(sql, {
            cafeSlug,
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
        console.error('Update cafe UPI settings error:', err?.code || err?.message || 'unknown');
        return NextResponse.json({ message: 'Failed to update UPI payment settings' }, { status: 500 });
    }
}
