import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { requirePlatformAdmin } from '@/lib/platformAuth';
import { getCafeQrQuota } from '@/lib/qrQuota';
import {
    buildDayWiseReportCsv,
    buildGstReportCsv,
    buildItemWiseReportCsv,
    buildOrdersReportCsv,
    buildQrUtilizationReportCsv,
    queryDayWiseReport,
    queryGstReport,
    queryItemWiseReport,
    queryOrdersReport,
} from '@/lib/superadminReports';
import { parseAuditDateParam } from '@/lib/superadminRevert';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const VALID_REPORT_TYPES = new Set(['orders', 'gst', 'day_wise', 'item_wise', 'qr_utilization']);
const VALID_FORMATS = new Set(['preview', 'csv', 'json']);

export async function GET(request, context) {
    try {
        const auth = await requirePlatformAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const { slug } = await context.params;
        const { searchParams } = new URL(request.url);

        const reportType = (searchParams.get('reportType') || 'orders').trim().toLowerCase();
        if (!VALID_REPORT_TYPES.has(reportType)) {
            return NextResponse.json(
                { message: 'Invalid reportType (expected orders, gst, day_wise, item_wise, or qr_utilization)' },
                { status: 400 }
            );
        }

        const format = (searchParams.get('format') || 'preview').trim().toLowerCase();
        if (!VALID_FORMATS.has(format)) {
            return NextResponse.json(
                { message: 'Invalid format (expected preview, csv, or json)' },
                { status: 400 }
            );
        }

        const rawFrom = (searchParams.get('from') || '').trim();
        const rawTo = (searchParams.get('to') || '').trim();
        const fromParsed = parseAuditDateParam(rawFrom, 'from');
        if (fromParsed.error) {
            return NextResponse.json({ message: fromParsed.error }, { status: 400 });
        }
        const toParsed = parseAuditDateParam(rawTo, 'to');
        if (toParsed.error) {
            return NextResponse.json({ message: toParsed.error }, { status: 400 });
        }

        const fromIso = fromParsed.iso;
        const toIso = toParsed.iso;
        const hasFrom = fromIso !== null;
        const hasTo = toIso !== null;

        await ensureSchema();
        const sql = getSql();

        const cafeRows = await sql`
            SELECT
                slug,
                name,
                COALESCE(gst_enabled, false) AS gst_enabled,
                COALESCE(gstin, '') AS gstin,
                COALESCE(gst_rate, 5) AS gst_rate
            FROM cafes
            WHERE slug = ${slug}
            LIMIT 1
        `;
        if (cafeRows.length === 0) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }
        const cafe = cafeRows[0];
        const safeSlug = String(cafe.slug).replace(/[^a-zA-Z0-9_-]/g, '');
        const rawLimit = searchParams.get('limit');
        const rawOffset = searchParams.get('offset');
        const parsedLimit = rawLimit !== null && rawLimit !== '' ? Number(rawLimit) : undefined;
        const parsedOffset = rawOffset !== null && rawOffset !== '' ? Number(rawOffset) : 0;
        const cleanOffset = Number.isInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
        const range = {
            slug,
            fromIso,
            toIso,
            ...(parsedLimit !== undefined ? { limit: parsedLimit } : {}),
            offset: cleanOffset,
        };

        let summary = {};
        let rows = [];
        let pagination = { limit: 1000, offset: cleanOffset, returned: 0, hasMore: false, truncated: false, nextOffset: null };
        let csvText = '';

        if (reportType === 'orders') {
            const result = await queryOrdersReport(sql, range);
            rows = result.rows;
            summary = result.summary;
            pagination = result.pagination;
            if (format === 'csv') csvText = buildOrdersReportCsv(rows);
        } else if (reportType === 'gst') {
            const result = await queryGstReport(
                sql,
                {
                    slug: String(cafe.slug),
                    gstEnabled: Boolean(cafe.gst_enabled),
                    gstin: String(cafe.gstin || ''),
                    gstRate: Number(cafe.gst_rate || 5),
                },
                range
            );
            rows = result.rows;
            summary = result.summary;
            pagination = result.pagination;
            if (format === 'csv') csvText = buildGstReportCsv(rows);
        } else if (reportType === 'day_wise') {
            const result = await queryDayWiseReport(sql, range);
            rows = result.rows;
            summary = result.summary;
            pagination = result.pagination;
            if (format === 'csv') csvText = buildDayWiseReportCsv(rows);
        } else if (reportType === 'item_wise') {
            const result = await queryItemWiseReport(sql, range);
            rows = result.rows;
            summary = result.summary;
            pagination = result.pagination;
            if (format === 'csv') csvText = buildItemWiseReportCsv(rows);
        } else {
            const utilLimit = Number.isInteger(parsedLimit) && parsedLimit >= 1 ? Math.min(parsedLimit, 1000) : 1000;
            const [quota, rawUtilRows] = await Promise.all([
                getCafeQrQuota(sql, slug),
                sql`
                    SELECT
                        t.id AS table_id,
                        t.table_number,
                        COUNT(o.id)::int AS total_orders,
                        COUNT(o.id) FILTER (
                            WHERE o.payment_status = 'paid'
                              AND LOWER(COALESCE(o.status, '')) NOT IN ('cancelled', 'canceled', 'rejected')
                        )::int AS paid_orders,
                        COALESCE(
                            SUM(ROUND(o.total_amount * 100)) FILTER (
                                WHERE o.payment_status = 'paid'
                                  AND LOWER(COALESCE(o.status, '')) NOT IN ('cancelled', 'canceled', 'rejected')
                            ),
                            0
                        )::bigint AS paid_revenue_paise,
                        MAX(o.created_at) AS last_order_at
                    FROM cafe_tables t
                    LEFT JOIN orders o
                      ON o.cafe_id = t.cafe_id
                     AND (
                         o.table_id = t.id
                         OR (COALESCE(o.table_id, '') <> '' AND o.table_id = t.table_number)
                         OR (COALESCE(o.table_number, '') <> '' AND o.table_number = t.table_number)
                     )
                     AND (${hasFrom} = false OR o.created_at >= ${fromIso}::timestamptz)
                     AND (${hasTo} = false OR o.created_at <= ${toIso}::timestamptz)
                    WHERE t.cafe_id = ${slug}
                    GROUP BY t.id, t.table_number
                    ORDER BY t.table_number ASC
                    LIMIT ${utilLimit + 1} OFFSET ${cleanOffset}
                `,
            ]);

            const utilTruncated = rawUtilRows.length > utilLimit;
            const utilRows = utilTruncated ? rawUtilRows.slice(0, utilLimit) : rawUtilRows;

            rows = utilRows.map((r) => ({
                tableId: String(r.table_id),
                tableNumber: String(r.table_number),
                totalOrders: Number(r.total_orders || 0),
                paidOrders: Number(r.paid_orders || 0),
                paidRevenuePaise: Number(r.paid_revenue_paise || 0),
                lastOrderAt: r.last_order_at || null,
            }));

            summary = {
                tableCount: rows.length,
                baseQrLimit: quota.baseQrLimit,
                extraQrQuota: quota.extraQrQuota,
                effectiveQrLimit: quota.effectiveQrLimit,
                activeTablesInRange: rows.filter((r) => r.totalOrders > 0).length,
                totalOrdersInRange: rows.reduce((acc, r) => acc + r.totalOrders, 0),
                totalPaidRevenuePaise: rows.reduce((acc, r) => acc + r.paidRevenuePaise, 0),
            };
            pagination = {
                limit: utilLimit,
                offset: cleanOffset,
                returned: rows.length,
                hasMore: utilTruncated,
                truncated: utilTruncated,
                nextOffset: utilTruncated ? cleanOffset + utilLimit : null,
            };

            if (format === 'csv') {
                csvText = buildQrUtilizationReportCsv(rows);
            }
        }

        const dateTag = [rawFrom, rawTo].filter(Boolean).join('_').replace(/[^a-zA-Z0-9_-]/g, '');
        const baseName = `cafechaska-${safeSlug}-${reportType}${dateTag ? `-${dateTag}` : ''}`;
        const paginationHeaders = {
            'Cache-Control': 'private, no-store',
            'X-Report-Truncated': pagination.truncated ? 'true' : 'false',
            'X-Report-Limit': String(pagination.limit),
            'X-Report-Offset': String(pagination.offset),
            'X-Report-Returned': String(pagination.returned),
            ...(pagination.nextOffset !== null ? { 'X-Report-Next-Offset': String(pagination.nextOffset) } : {}),
        };

        if (format === 'csv') {
            return new NextResponse(csvText, {
                status: 200,
                headers: {
                    'Content-Type': 'text/csv; charset=utf-8',
                    'Content-Disposition': `attachment; filename="${baseName}.csv"`,
                    ...paginationHeaders,
                },
            });
        }

        const payload = {
            generatedAt: new Date().toISOString(),
            cafe: {
                slug: String(cafe.slug),
                name: String(cafe.name || cafe.slug),
            },
            reportType,
            range: {
                from: rawFrom || null,
                to: rawTo || null,
            },
            summary,
            pagination,
            rows,
        };

        if (format === 'json') {
            return new NextResponse(JSON.stringify(payload, null, 2), {
                status: 200,
                headers: {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Content-Disposition': `attachment; filename="${baseName}.json"`,
                    ...paginationHeaders,
                },
            });
        }

        return NextResponse.json(payload, { headers: paginationHeaders });
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/cafes/[slug]/reports', message: 'Platform cafe report error' });
        return NextResponse.json({ message: 'Failed to generate cafe report' }, { status: 500 });
    }
}
