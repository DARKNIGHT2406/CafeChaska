import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { requirePlatformAdmin } from '@/lib/platformAuth';
import { getCafeQrQuota } from '@/lib/qrQuota';
import {
    buildGstReportCsv,
    buildOrdersReportCsv,
    buildQrUtilizationReportCsv,
} from '@/lib/superadminReports';
import { parseAuditDateParam } from '@/lib/superadminRevert';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const VALID_REPORT_TYPES = new Set(['orders', 'gst', 'qr_utilization']);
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
                { message: 'Invalid reportType (expected orders, gst, or qr_utilization)' },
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

        let summary = {};
        let rows = [];
        let csvText = '';

        if (reportType === 'orders') {
            const orderRows = await sql`
                SELECT
                    id,
                    COALESCE(NULLIF(table_number, ''), NULLIF(table_id, ''), '') AS table_ref,
                    ROUND(total_amount * 100)::bigint AS amount_paise,
                    COALESCE(ROUND(((gst_breakdown->>'totalTax')::numeric) * 100)::bigint, 0) AS gst_paise,
                    payment_method,
                    payment_status,
                    status,
                    COALESCE(gst_invoice_number, '') AS gst_invoice_number,
                    created_at
                FROM orders
                WHERE cafe_id = ${slug}
                  AND (${hasFrom} = false OR created_at >= ${fromIso}::timestamptz)
                  AND (${hasTo} = false OR created_at <= ${toIso}::timestamptz)
                ORDER BY created_at DESC, id DESC
                LIMIT 5000
            `;

            rows = orderRows.map((r) => ({
                id: String(r.id),
                tableRef: String(r.table_ref || ''),
                amountPaise: Number(r.amount_paise || 0),
                gstPaise: Number(r.gst_paise || 0),
                paymentMethod: String(r.payment_method || 'counter'),
                paymentStatus: String(r.payment_status || 'pending'),
                status: String(r.status || 'pending'),
                gstInvoiceNumber: String(r.gst_invoice_number || ''),
                createdAt: r.created_at,
            }));

            let paidOrders = 0;
            let grossPaidRevenuePaise = 0;
            let totalGstPaise = 0;
            let upiPaidRevenuePaise = 0;
            let counterPaidRevenuePaise = 0;

            for (const row of rows) {
                if (row.paymentStatus === 'paid') {
                    paidOrders += 1;
                    grossPaidRevenuePaise += row.amountPaise;
                    totalGstPaise += row.gstPaise;
                    if (row.paymentMethod === 'upi') {
                        upiPaidRevenuePaise += row.amountPaise;
                    } else {
                        counterPaidRevenuePaise += row.amountPaise;
                    }
                }
            }

            summary = {
                totalOrders: rows.length,
                paidOrders,
                grossPaidRevenuePaise,
                totalGstPaise,
                upiPaidRevenuePaise,
                counterPaidRevenuePaise,
            };

            if (format === 'csv') {
                csvText = buildOrdersReportCsv(rows);
            }
        } else if (reportType === 'gst') {
            const gstRows = await sql`
                SELECT
                    ((created_at AT TIME ZONE 'Asia/Kolkata')::date)::text AS ist_date,
                    COUNT(*)::int AS paid_orders,
                    COALESCE(SUM(ROUND(total_amount * 100)), 0)::bigint AS gross_total_paise,
                    COALESCE(
                        SUM(ROUND(COALESCE((gst_breakdown->>'totalTax')::numeric, 0) * 100)),
                        0
                    )::bigint AS gst_paise
                FROM orders
                WHERE cafe_id = ${slug}
                  AND payment_status = 'paid'
                  AND (${hasFrom} = false OR created_at >= ${fromIso}::timestamptz)
                  AND (${hasTo} = false OR created_at <= ${toIso}::timestamptz)
                GROUP BY (created_at AT TIME ZONE 'Asia/Kolkata')::date
                ORDER BY (created_at AT TIME ZONE 'Asia/Kolkata')::date DESC
                LIMIT 1000
            `;

            rows = gstRows.map((r) => {
                const grossTotalPaise = Number(r.gross_total_paise || 0);
                const gstPaise = Number(r.gst_paise || 0);
                const taxableValuePaise = grossTotalPaise - gstPaise;
                return {
                    istDate: String(r.ist_date),
                    cafeSlug: String(cafe.slug),
                    gstin: String(cafe.gstin || ''),
                    paidOrders: Number(r.paid_orders || 0),
                    taxableValuePaise,
                    gstPaise,
                    grossTotalPaise,
                };
            });

            summary = {
                gstEnabled: Boolean(cafe.gst_enabled),
                gstin: String(cafe.gstin || ''),
                gstRate: Number(cafe.gst_rate || 5),
                daysCount: rows.length,
                totalPaidOrders: rows.reduce((acc, r) => acc + r.paidOrders, 0),
                totalTaxablePaise: rows.reduce((acc, r) => acc + r.taxableValuePaise, 0),
                totalGstPaise: rows.reduce((acc, r) => acc + r.gstPaise, 0),
                totalGrossPaise: rows.reduce((acc, r) => acc + r.grossTotalPaise, 0),
            };

            if (format === 'csv') {
                csvText = buildGstReportCsv(rows);
            }
        } else {
            const [quota, utilRows] = await Promise.all([
                getCafeQrQuota(sql, slug),
                sql`
                    SELECT
                        t.id AS table_id,
                        t.table_number,
                        COUNT(o.id)::int AS total_orders,
                        COUNT(o.id) FILTER (WHERE o.payment_status = 'paid')::int AS paid_orders,
                        COALESCE(SUM(ROUND(o.total_amount * 100)) FILTER (WHERE o.payment_status = 'paid'), 0)::bigint AS paid_revenue_paise,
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
                    LIMIT 1000
                `,
            ]);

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

            if (format === 'csv') {
                csvText = buildQrUtilizationReportCsv(rows);
            }
        }

        const dateTag = [rawFrom, rawTo].filter(Boolean).join('_').replace(/[^a-zA-Z0-9_-]/g, '');
        const baseName = `cafechaska-${safeSlug}-${reportType}${dateTag ? `-${dateTag}` : ''}`;

        if (format === 'csv') {
            return new NextResponse(csvText, {
                status: 200,
                headers: {
                    'Content-Type': 'text/csv; charset=utf-8',
                    'Content-Disposition': `attachment; filename="${baseName}.csv"`,
                    'Cache-Control': 'no-store',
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
            rows,
        };

        if (format === 'json') {
            return new NextResponse(JSON.stringify(payload, null, 2), {
                status: 200,
                headers: {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Content-Disposition': `attachment; filename="${baseName}.json"`,
                    'Cache-Control': 'no-store',
                },
            });
        }

        return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } });
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/cafes/[slug]/reports', message: 'Platform cafe report error' });
        return NextResponse.json({ message: 'Failed to generate cafe report' }, { status: 500 });
    }
}
