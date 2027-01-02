import { sanitizeCsvCell } from '@/lib/inventory';

export type SuperadminReportType = 'orders' | 'gst' | 'day_wise' | 'item_wise' | 'qr_utilization';

export type SqlTag = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, unknown>[]>;

export interface ReportRangeParams {
    slug: string;
    fromIso: string | null;
    toIso: string | null;
    limit?: number;
    offset?: number;
}

export interface ReportPagination {
    limit: number;
    offset: number;
    returned: number;
    hasMore: boolean;
    truncated: boolean;
    nextOffset: number | null;
}

function clampReportWindow(
    { limit, offset }: { limit?: number; offset?: number },
    defaultLimit: number,
    maxLimit: number
): { limit: number; offset: number } {
    const rawLim = Number(limit ?? defaultLimit);
    const cleanLimit = Number.isInteger(rawLim) && rawLim >= 1 ? Math.min(rawLim, maxLimit) : defaultLimit;
    const rawOff = Number(offset ?? 0);
    const cleanOffset = Number.isInteger(rawOff) && rawOff >= 0 ? rawOff : 0;
    return { limit: cleanLimit, offset: cleanOffset };
}

const EXCLUDED_CANCELLED_STATUSES = new Set(['cancelled', 'canceled', 'rejected']);

export function isPaidNonCancelledOrder(paymentStatus: unknown, orderStatus: unknown): boolean {
    return (
        String(paymentStatus || '').toLowerCase() === 'paid' &&
        !EXCLUDED_CANCELLED_STATUSES.has(String(orderStatus || '').toLowerCase())
    );
}

export function formatPaiseToDecimalInr(paise: number | string | null | undefined): string {
    const n = Number(paise || 0);
    if (!Number.isFinite(n)) return '0.00';
    return (Math.round(n) / 100).toFixed(2);
}

export function formatIstTimestamp(val: unknown): string {
    if (!val) return '';
    const d = val instanceof Date ? val : new Date(String(val));
    if (Number.isNaN(d.getTime())) return String(val);
    return d.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
    });
}

function csvRow(cells: unknown[]): string {
    return cells.map((cell) => sanitizeCsvCell(cell)).join(',');
}

/**
 * Fetches cafe orders within optional IST-mapped UTC timestamp bounds.
 * Financial totals strictly aggregate orders where `payment_status = 'paid'`
 * and `status` is not cancelled/rejected.
 */
export async function queryOrdersReport(sql: SqlTag, { slug, fromIso, toIso, limit, offset }: ReportRangeParams) {
    const hasFrom = fromIso !== null;
    const hasTo = toIso !== null;
    const window = clampReportWindow({ limit, offset }, 5000, 5000);

    const rawOrderRows = await sql`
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
        LIMIT ${window.limit + 1} OFFSET ${window.offset}
    `;

    const hasMore = rawOrderRows.length > window.limit;
    const orderRows = hasMore ? rawOrderRows.slice(0, window.limit) : rawOrderRows;

    const rows = orderRows.map((r) => ({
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
        if (isPaidNonCancelledOrder(row.paymentStatus, row.status)) {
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

    const pagination: ReportPagination = {
        limit: window.limit,
        offset: window.offset,
        returned: rows.length,
        hasMore,
        truncated: hasMore,
        nextOffset: hasMore ? window.offset + window.limit : null,
    };

    return {
        rows,
        pagination,
        summary: {
            totalOrders: rows.length,
            paidOrders,
            grossPaidRevenuePaise,
            totalGstPaise,
            upiPaidRevenuePaise,
            counterPaidRevenuePaise,
        },
    };
}

/**
 * Daily IST GST breakdown strictly scoped to paid, non-cancelled orders.
 */
export async function queryGstReport(
    sql: SqlTag,
    cafe: { slug: string; gstEnabled: boolean; gstin: string; gstRate: number },
    { slug, fromIso, toIso, limit, offset }: ReportRangeParams
) {
    const hasFrom = fromIso !== null;
    const hasTo = toIso !== null;
    const window = clampReportWindow({ limit, offset }, 1000, 1000);

    const rawGstRows = await sql`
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
          AND LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'canceled', 'rejected')
          AND (${hasFrom} = false OR created_at >= ${fromIso}::timestamptz)
          AND (${hasTo} = false OR created_at <= ${toIso}::timestamptz)
        GROUP BY (created_at AT TIME ZONE 'Asia/Kolkata')::date
        ORDER BY (created_at AT TIME ZONE 'Asia/Kolkata')::date DESC
        LIMIT ${window.limit + 1} OFFSET ${window.offset}
    `;

    const hasMore = rawGstRows.length > window.limit;
    const gstRows = hasMore ? rawGstRows.slice(0, window.limit) : rawGstRows;

    const rows = gstRows.map((r) => {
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

    const summary = {
        gstEnabled: Boolean(cafe.gstEnabled),
        gstin: String(cafe.gstin || ''),
        gstRate: Number(cafe.gstRate || 5),
        daysCount: rows.length,
        totalPaidOrders: rows.reduce((acc, r) => acc + r.paidOrders, 0),
        totalTaxablePaise: rows.reduce((acc, r) => acc + r.taxableValuePaise, 0),
        totalGstPaise: rows.reduce((acc, r) => acc + r.gstPaise, 0),
        totalGrossPaise: rows.reduce((acc, r) => acc + r.grossTotalPaise, 0),
    };

    const pagination: ReportPagination = {
        limit: window.limit,
        offset: window.offset,
        returned: rows.length,
        hasMore,
        truncated: hasMore,
        nextOffset: hasMore ? window.offset + window.limit : null,
    };

    return { rows, summary, pagination };
}

/**
 * Day-wise IST revenue & GST split strictly scoped to paid, non-cancelled orders.
 */
export async function queryDayWiseReport(sql: SqlTag, { slug, fromIso, toIso, limit, offset }: ReportRangeParams) {
    const hasFrom = fromIso !== null;
    const hasTo = toIso !== null;
    const window = clampReportWindow({ limit, offset }, 1000, 1000);

    const rawDayRows = await sql`
        SELECT
            ((created_at AT TIME ZONE 'Asia/Kolkata')::date)::text AS ist_date,
            COUNT(*)::int AS order_count,
            COALESCE(SUM(ROUND(total_amount * 100)), 0)::bigint AS paid_revenue_paise,
            COALESCE(
                SUM(ROUND(COALESCE((gst_breakdown->>'totalTax')::numeric, 0) * 100)),
                0
            )::bigint AS gst_paise,
            COALESCE(
                SUM(
                    ROUND(
                        COALESCE(
                            (gst_breakdown->>'cgstAmount')::numeric,
                            COALESCE((gst_breakdown->>'totalTax')::numeric, 0) / 2.0
                        ) * 100
                    )
                ),
                0
            )::bigint AS cgst_paise
        FROM orders
        WHERE cafe_id = ${slug}
          AND payment_status = 'paid'
          AND LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'canceled', 'rejected')
          AND (${hasFrom} = false OR created_at >= ${fromIso}::timestamptz)
          AND (${hasTo} = false OR created_at <= ${toIso}::timestamptz)
        GROUP BY (created_at AT TIME ZONE 'Asia/Kolkata')::date
        ORDER BY (created_at AT TIME ZONE 'Asia/Kolkata')::date DESC
        LIMIT ${window.limit + 1} OFFSET ${window.offset}
    `;

    const hasMore = rawDayRows.length > window.limit;
    const dayRows = hasMore ? rawDayRows.slice(0, window.limit) : rawDayRows;

    const rows = dayRows.map((r) => {
        const paidRevenuePaise = Number(r.paid_revenue_paise || 0);
        const gstPaise = Number(r.gst_paise || 0);
        const cgstPaise = Number(r.cgst_paise || 0);
        const sgstPaise = gstPaise - cgstPaise;
        const taxableValuePaise = paidRevenuePaise - gstPaise;
        return {
            istDate: String(r.ist_date),
            orderCount: Number(r.order_count || 0),
            paidRevenuePaise,
            taxableValuePaise,
            gstPaise,
            cgstPaise,
            sgstPaise,
        };
    });

    const summary = {
        daysCount: rows.length,
        totalPaidOrders: rows.reduce((acc, r) => acc + r.orderCount, 0),
        totalPaidRevenuePaise: rows.reduce((acc, r) => acc + r.paidRevenuePaise, 0),
        totalTaxablePaise: rows.reduce((acc, r) => acc + r.taxableValuePaise, 0),
        totalGstPaise: rows.reduce((acc, r) => acc + r.gstPaise, 0),
        totalCgstPaise: rows.reduce((acc, r) => acc + r.cgstPaise, 0),
        totalSgstPaise: rows.reduce((acc, r) => acc + r.sgstPaise, 0),
    };

    const pagination: ReportPagination = {
        limit: window.limit,
        offset: window.offset,
        returned: rows.length,
        hasMore,
        truncated: hasMore,
        nextOffset: hasMore ? window.offset + window.limit : null,
    };

    return { rows, summary, pagination };
}

/**
 * Item-wise sales & gross revenue strictly scoped to paid, non-cancelled orders in IST bounds.
 */
export async function queryItemWiseReport(sql: SqlTag, { slug, fromIso, toIso, limit, offset }: ReportRangeParams) {
    const hasFrom = fromIso !== null;
    const hasTo = toIso !== null;
    const window = clampReportWindow({ limit, offset }, 1000, 1000);

    const rawItemRows = await sql`
        SELECT
            COALESCE(NULLIF(TRIM(item->>'name'), ''), 'Unnamed Item') AS item_name,
            COALESCE(NULLIF(TRIM(item->>'variant'), ''), '') AS variant,
            COUNT(DISTINCT o.id)::int AS order_count,
            COALESCE(
                SUM(GREATEST(0, COALESCE((item->>'quantity')::int, (item->>'qty')::int, 0))),
                0
            )::int AS qty_sold,
            COALESCE(
                SUM(
                    ROUND(
                        COALESCE((item->>'price')::numeric, 0) *
                        GREATEST(0, COALESCE((item->>'quantity')::int, (item->>'qty')::int, 0)) * 100
                    )
                ),
                0
            )::bigint AS gross_revenue_paise
        FROM orders o
        CROSS JOIN LATERAL jsonb_array_elements(
            CASE WHEN jsonb_typeof(o.items) = 'array' THEN o.items ELSE '[]'::jsonb END
        ) AS item
        WHERE o.cafe_id = ${slug}
          AND o.payment_status = 'paid'
          AND LOWER(COALESCE(o.status, '')) NOT IN ('cancelled', 'canceled', 'rejected')
          AND (${hasFrom} = false OR o.created_at >= ${fromIso}::timestamptz)
          AND (${hasTo} = false OR o.created_at <= ${toIso}::timestamptz)
        GROUP BY
            COALESCE(NULLIF(TRIM(item->>'name'), ''), 'Unnamed Item'),
            COALESCE(NULLIF(TRIM(item->>'variant'), ''), '')
        ORDER BY qty_sold DESC, gross_revenue_paise DESC, item_name ASC
        LIMIT ${window.limit + 1} OFFSET ${window.offset}
    `;

    const hasMore = rawItemRows.length > window.limit;
    const itemRows = hasMore ? rawItemRows.slice(0, window.limit) : rawItemRows;

    const rows = itemRows.map((r) => ({
        itemName: String(r.item_name),
        variant: String(r.variant || ''),
        orderCount: Number(r.order_count || 0),
        qtySold: Number(r.qty_sold || 0),
        grossRevenuePaise: Number(r.gross_revenue_paise || 0),
    }));

    const summary = {
        distinctItems: rows.length,
        totalQtySold: rows.reduce((acc, r) => acc + r.qtySold, 0),
        totalGrossRevenuePaise: rows.reduce((acc, r) => acc + r.grossRevenuePaise, 0),
    };

    const pagination: ReportPagination = {
        limit: window.limit,
        offset: window.offset,
        returned: rows.length,
        hasMore,
        truncated: hasMore,
        nextOffset: hasMore ? window.offset + window.limit : null,
    };

    return { rows, summary, pagination };
}

export function buildOrdersReportCsv(
    rows: Array<{
        id: string;
        tableRef: string;
        createdAt: unknown;
        status: string;
        paymentMethod: string;
        paymentStatus: string;
        amountPaise: number;
        gstPaise: number;
        gstInvoiceNumber: string;
    }>
): string {
    const header = [
        'Order ID',
        'Created At (IST)',
        'Table',
        'Order Status',
        'Payment Method',
        'Payment Status',
        'Amount (INR)',
        'GST (INR)',
        'GST Invoice Number',
    ].join(',');

    const lines = rows.map((r) =>
        csvRow([
            r.id,
            formatIstTimestamp(r.createdAt),
            r.tableRef,
            r.status,
            r.paymentMethod,
            r.paymentStatus,
            formatPaiseToDecimalInr(r.amountPaise),
            formatPaiseToDecimalInr(r.gstPaise),
            r.gstInvoiceNumber,
        ])
    );

    return [header, ...lines].join('\r\n');
}

export function buildGstReportCsv(
    rows: Array<{
        istDate: string;
        cafeSlug: string;
        gstin: string;
        paidOrders: number;
        taxableValuePaise: number;
        gstPaise: number;
        grossTotalPaise: number;
    }>
): string {
    const header = [
        'Date (IST)',
        'Cafe Slug',
        'GSTIN',
        'Paid Orders',
        'Taxable Value (INR)',
        'GST Amount (INR)',
        'Gross Total (INR)',
    ].join(',');

    const lines = rows.map((r) =>
        csvRow([
            r.istDate,
            r.cafeSlug,
            r.gstin || '',
            Number(r.paidOrders || 0),
            formatPaiseToDecimalInr(r.taxableValuePaise),
            formatPaiseToDecimalInr(r.gstPaise),
            formatPaiseToDecimalInr(r.grossTotalPaise),
        ])
    );

    return [header, ...lines].join('\r\n');
}

export function buildDayWiseReportCsv(
    rows: Array<{
        istDate: string;
        orderCount: number;
        taxableValuePaise: number;
        cgstPaise: number;
        sgstPaise: number;
        gstPaise: number;
        paidRevenuePaise: number;
    }>
): string {
    const header = [
        'Date (IST)',
        'Paid Orders',
        'Taxable Value (INR)',
        'CGST (INR)',
        'SGST (INR)',
        'Total GST (INR)',
        'Paid Revenue (INR)',
    ].join(',');

    const lines = rows.map((r) =>
        csvRow([
            r.istDate,
            Number(r.orderCount || 0),
            formatPaiseToDecimalInr(r.taxableValuePaise),
            formatPaiseToDecimalInr(r.cgstPaise),
            formatPaiseToDecimalInr(r.sgstPaise),
            formatPaiseToDecimalInr(r.gstPaise),
            formatPaiseToDecimalInr(r.paidRevenuePaise),
        ])
    );

    return [header, ...lines].join('\r\n');
}

export function buildItemWiseReportCsv(
    rows: Array<{
        itemName: string;
        variant: string;
        orderCount: number;
        qtySold: number;
        grossRevenuePaise: number;
    }>
): string {
    const header = ['Item Name', 'Variant', 'Paid Orders', 'Qty Sold', 'Gross Revenue (INR)'].join(',');

    const lines = rows.map((r) =>
        csvRow([
            r.itemName,
            r.variant || '',
            Number(r.orderCount || 0),
            Number(r.qtySold || 0),
            formatPaiseToDecimalInr(r.grossRevenuePaise),
        ])
    );

    return [header, ...lines].join('\r\n');
}

export function buildQrUtilizationReportCsv(
    rows: Array<{
        tableNumber: string;
        tableId: string;
        totalOrders: number;
        paidOrders: number;
        paidRevenuePaise: number;
        lastOrderAt: unknown;
    }>
): string {
    const header = [
        'Table Number',
        'Table ID',
        'Total Orders',
        'Paid Orders',
        'Paid Revenue (INR)',
        'Last Order (IST)',
    ].join(',');

    const lines = rows.map((r) =>
        csvRow([
            r.tableNumber,
            r.tableId,
            Number(r.totalOrders || 0),
            Number(r.paidOrders || 0),
            formatPaiseToDecimalInr(r.paidRevenuePaise),
            formatIstTimestamp(r.lastOrderAt),
        ])
    );

    return [header, ...lines].join('\r\n');
}
