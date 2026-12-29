import { NextResponse } from 'next/server';
import crypto from 'crypto';
import QRCode from 'qrcode';
import { ensureSchema, getSql, mapTable } from '@/lib/db';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import { PERMISSIONS } from '@/lib/permissions';
import { getCafeQrQuota } from '@/lib/qrQuota';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

function isLocalHost(host) {
    const clean = String(host || '').toLowerCase();
    return (
        clean.startsWith('localhost') ||
        clean.startsWith('127.0.0.1') ||
        clean.startsWith('[::1]') ||
        clean.startsWith('192.168.') ||
        clean.startsWith('10.') ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(clean)
    );
}

function isAllowedQrHost(host) {
    const clean = String(host || '').trim().toLowerCase();
    if (!clean) return false;
    if (isLocalHost(clean)) return true;
    const hostname = clean.split(':')[0];
    if (hostname.endsWith('.vercel.app')) return true;
    if (process.env.FRONTEND_URL) {
        try {
            const configuredHost = new URL(process.env.FRONTEND_URL).host.toLowerCase();
            const bareConfigured = configuredHost.replace(/^www\./, '');
            const bareClean = clean.replace(/^www\./, '');
            return bareConfigured === bareClean;
        } catch {
            return false;
        }
    }
    return false;
}

function resolveFrontendUrl(request) {
    const rawHost = request.headers.get('x-forwarded-host') || request.headers.get('host');
    const host = rawHost ? rawHost.split(',')[0].trim() : '';
    const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || (isLocalHost(host) ? 'http' : 'https');
    if (host && isAllowedQrHost(host)) {
        return `${proto}://${host}`.replace(/\/+$/, '');
    }
    if (process.env.FRONTEND_URL) {
        try {
            return new URL(process.env.FRONTEND_URL).origin;
        } catch {
            return process.env.FRONTEND_URL.replace(/\/+$/, '');
        }
    }
    return 'https://cafe-chaska-nine.vercel.app';
}

// GET /api/tables/:cafeId (Protected)
export async function GET(request, context) {
    try {
        const { id: cafeId } = await context.params;
        const auth = await requireAuth(request, { cafeId, permission: PERMISSIONS.TABLES_VIEW });
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();
        const [rows, quota] = await Promise.all([
            sql`
                SELECT * FROM cafe_tables
                WHERE cafe_id = ${auth.cafe.slug}
                ORDER BY table_number ASC
            `,
            getCafeQrQuota(sql, auth.cafe.slug),
        ]);
        return NextResponse.json(rows.map(mapTable), {
            headers: {
                'X-QR-Used': String(rows.length),
                'X-QR-Base-Limit': String(quota.baseQrLimit),
                'X-QR-Extra-Quota': String(quota.extraQrQuota),
                'X-QR-Limit': String(quota.effectiveQrLimit),
            },
        });
    } catch (err) {
        captureServerError({ err, route: '/api/tables/[id]', message: 'List tables error' });
        return NextResponse.json({ message: 'Failed to load tables' }, { status: 500 });
    }
}

// POST /api/tables/:cafeId (Protected)
export async function POST(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const { id: cafeId } = await context.params;
        const auth = await requireAuth(request, { cafeId, permission: PERMISSIONS.TABLES_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        const targetCafeId = auth.cafe.slug;
        const { tableNumber } = await request.json().catch(() => ({}));
        const trimmed = String(tableNumber || '').trim();
        if (!trimmed || trimmed.length > 40) {
            return NextResponse.json({ message: 'Valid table number (1-40 chars) is required' }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, targetCafeId);
        if (billingErr) return billingErr;

        const id = crypto.randomUUID();
        const frontendUrl = resolveFrontendUrl(request);
        const scanUrl = `${frontendUrl}/scan/${targetCafeId}/${id}`;
        const qrCodeData = await QRCode.toDataURL(scanUrl);

        // Lock the parent cafe row inside one transaction so concurrent table creations serialize quota checks.
        let txResults;
        try {
            txResults = await sql.transaction((tx) => [
                tx`SELECT id FROM cafes WHERE slug = ${targetCafeId} FOR UPDATE`,
                tx`
                    INSERT INTO cafe_tables (id, table_number, cafe_id, qr_code_data)
                    SELECT ${id}, ${trimmed}, ${targetCafeId}, ${qrCodeData}
                    WHERE (
                        SELECT COUNT(*)::int
                        FROM cafe_tables
                        WHERE cafe_id = ${targetCafeId}
                    ) < (
                        SELECT COALESCE(base_qr_limit, 20)::int + COALESCE(extra_qr_quota, 0)::int
                        FROM cafes
                        WHERE slug = ${targetCafeId}
                    )
                      AND NOT EXISTS (
                          SELECT 1
                          FROM cafe_tables
                          WHERE cafe_id = ${targetCafeId} AND table_number = ${trimmed}
                      )
                    RETURNING *
                `,
            ]);
        } catch (err) {
            if (err?.code !== '42703') throw err;
            // Pre-migration 015 fallback still locks the cafe row and enforces default 20 limit.
            txResults = await sql.transaction((tx) => [
                tx`SELECT id FROM cafes WHERE slug = ${targetCafeId} FOR UPDATE`,
                tx`
                    INSERT INTO cafe_tables (id, table_number, cafe_id, qr_code_data)
                    SELECT ${id}, ${trimmed}, ${targetCafeId}, ${qrCodeData}
                    WHERE (
                        SELECT COUNT(*)::int
                        FROM cafe_tables
                        WHERE cafe_id = ${targetCafeId}
                    ) < 20
                      AND NOT EXISTS (
                          SELECT 1
                          FROM cafe_tables
                          WHERE cafe_id = ${targetCafeId} AND table_number = ${trimmed}
                      )
                    RETURNING *
                `,
            ]);
        }

        const insertedRows = txResults?.[1] || [];
        if (insertedRows.length === 0) {
            const dupCheck = await sql`
                SELECT id FROM cafe_tables
                WHERE cafe_id = ${targetCafeId} AND table_number = ${trimmed}
                LIMIT 1
            `;
            if (dupCheck.length > 0) {
                return NextResponse.json({ message: 'Table number already exists' }, { status: 400 });
            }

            const [afterRows, quota] = await Promise.all([
                sql`SELECT COUNT(*)::int AS cnt FROM cafe_tables WHERE cafe_id = ${targetCafeId}`,
                getCafeQrQuota(sql, targetCafeId),
            ]);
            const usedAfter = Number(afterRows[0]?.cnt || quota.effectiveQrLimit);
            return NextResponse.json(
                {
                    message: `QR table limit reached (${usedAfter}/${quota.effectiveQrLimit}). Contact CafeChaska support to add extra QR quota.`,
                    code: 'QR_QUOTA_EXCEEDED',
                    used: usedAfter,
                    limit: quota.effectiveQrLimit,
                },
                { status: 403 }
            );
        }
        return NextResponse.json(mapTable(insertedRows[0]), { status: 201 });
    } catch (err) {
        captureServerError({ err, route: '/api/tables/[id]', message: 'Create table error' });
        return NextResponse.json({ message: 'Failed to create table' }, { status: 500 });
    }
}

// DELETE /api/tables/:id (Protected)
export async function DELETE(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireAuth(request, { permission: PERMISSIONS.TABLES_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        const { id } = await context.params;
        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, auth.cafe.slug);
        if (billingErr) return billingErr;
        const rows = await sql`
            DELETE FROM cafe_tables
            WHERE id = ${id} AND cafe_id = ${auth.cafe.slug}
            RETURNING id
        `;
        if (rows.length === 0) {
            return NextResponse.json({ message: 'Table not found' }, { status: 404 });
        }
        return NextResponse.json({ message: 'Table deleted' });
    } catch (err) {
        captureServerError({ err, route: '/api/tables/[id]', message: 'Delete table error' });
        return NextResponse.json({ message: 'Failed to delete table' }, { status: 500 });
    }
}
