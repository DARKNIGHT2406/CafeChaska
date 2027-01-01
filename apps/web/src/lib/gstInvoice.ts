import { getSql } from '@/lib/db';

type SqlClient = ReturnType<typeof getSql>;

/**
 * Computes the Indian Financial Year (April 1 to March 31 in Asia/Kolkata IST).
 * Returns compact 4-digit FY code e.g. '2627' for FY 2026-27 so INV-2627-00001
 * stays within the 16-character CGST Rule 46 limit.
 */
export function getIndianFinancialYearCode(now = new Date()): string {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
    }).formatToParts(now);

    const yearStr = parts.find((p) => p.type === 'year')?.value || String(now.getUTCFullYear());
    const monthStr = parts.find((p) => p.type === 'month')?.value || String(now.getUTCMonth() + 1);
    const year = Number(yearStr);
    const month = Number(monthStr);

    const startYear = month >= 4 ? year : year - 1;
    const endYear = startYear + 1;
    const startShort = String(startYear).slice(-2);
    const endShort = String(endYear).slice(-2);
    return `${startShort}${endShort}`;
}

export function formatGstInvoiceNumber(fyCode: string, seq: number): string {
    const padded = String(Math.max(1, Math.trunc(seq))).padStart(5, '0');
    return `INV-${fyCode}-${padded}`;
}

const VOID_STATUSES = new Set(['cancelled', 'canceled', 'rejected', 'expired']);

/**
 * Atomically and immutably assigns a sequential per-cafe, per-financial-year GST invoice number
 * the first time a bill is generated for an eligible paid, non-void, GST-enabled order.
 * Re-reads eligibility inside the `FOR UPDATE OF o` CTE so concurrent cancellations never consume sequence numbers.
 */
export async function assignGstInvoiceNumberIfEnabled(
    sql: SqlClient,
    { cafeSlug, orderId, now = new Date() }: { cafeSlug: string; orderId: string; now?: Date }
): Promise<{
    gstInvoiceNumber: string;
    gstInvoiceIssuedAt: string | null;
    gstEnabled: boolean;
    alreadyIssued: boolean;
    ineligibleReason?: 'unpaid_order' | 'void_order';
}> {
    if (!cafeSlug || !orderId) {
        return {
            gstInvoiceNumber: '',
            gstInvoiceIssuedAt: null,
            gstEnabled: false,
            alreadyIssued: false,
        };
    }

    const existingRows = await sql`
        SELECT
            COALESCE(o.gst_invoice_number, '') AS gst_invoice_number,
            o.gst_invoice_issued_at,
            o.gst_breakdown,
            o.status AS order_status,
            o.payment_status AS payment_status
        FROM orders o
        JOIN cafes c ON c.slug = o.cafe_id
        WHERE o.id = ${orderId} AND o.cafe_id = ${cafeSlug}
        LIMIT 1
    `;

    if (existingRows.length === 0) {
        return {
            gstInvoiceNumber: '',
            gstInvoiceIssuedAt: null,
            gstEnabled: false,
            alreadyIssued: false,
        };
    }

    const row = existingRows[0];
    const existingNum = String(row.gst_invoice_number || '').trim();
    const orderGstOn = Boolean(
        row.gst_breakdown &&
        typeof row.gst_breakdown === 'object' &&
        (row.gst_breakdown as { enabled?: boolean }).enabled
    );
    const normalizedOrderStatus = String(row.order_status || '').toLowerCase();
    const normalizedPayStatus = String(row.payment_status || '').toLowerCase();
    const isVoidOrder = VOID_STATUSES.has(normalizedOrderStatus) || VOID_STATUSES.has(normalizedPayStatus);
    const isPaid = normalizedPayStatus === 'paid';

    if (existingNum) {
        return {
            gstInvoiceNumber: existingNum,
            gstInvoiceIssuedAt: row.gst_invoice_issued_at ? String(row.gst_invoice_issued_at) : null,
            gstEnabled: orderGstOn,
            alreadyIssued: true,
        };
    }

    if (!orderGstOn) {
        return {
            gstInvoiceNumber: '',
            gstInvoiceIssuedAt: null,
            gstEnabled: false,
            alreadyIssued: false,
        };
    }

    if (isVoidOrder || !isPaid) {
        return {
            gstInvoiceNumber: '',
            gstInvoiceIssuedAt: null,
            gstEnabled: true,
            alreadyIssued: false,
            ineligibleReason: isVoidOrder ? 'void_order' : 'unpaid_order',
        };
    }

    const fyCode = getIndianFinancialYearCode(now);
    const prefix = `INV-${fyCode}-`;

    const assignedRows = await sql`
        WITH target_order AS (
            SELECT o.id, o.cafe_id
            FROM orders o
            JOIN cafes c ON c.slug = o.cafe_id
            WHERE o.id = ${orderId}
              AND o.cafe_id = ${cafeSlug}
              AND COALESCE(o.gst_invoice_number, '') = ''
              AND LOWER(COALESCE(o.payment_status, '')) = 'paid'
              AND LOWER(COALESCE(o.status, '')) NOT IN ('cancelled', 'canceled', 'rejected', 'expired')
              AND COALESCE((o.gst_breakdown->>'enabled')::boolean, false) = true
            FOR UPDATE OF o
        ),
        next_counter AS (
            INSERT INTO gst_invoice_counters (cafe_slug, financial_year, last_seq, updated_at)
            SELECT cafe_id, ${fyCode}, 1, NOW()
            FROM target_order
            ON CONFLICT (cafe_slug, financial_year) DO UPDATE
                SET last_seq = gst_invoice_counters.last_seq + 1,
                    updated_at = NOW()
            RETURNING cafe_slug, last_seq
        ),
        updated_order AS (
            UPDATE orders
            SET
                gst_invoice_number = ${prefix} || LPAD(nc.last_seq::text, 5, '0'),
                gst_invoice_issued_at = NOW(),
                updated_at = NOW()
            FROM next_counter nc
            WHERE orders.id = ${orderId}
              AND orders.cafe_id = nc.cafe_slug
              AND COALESCE(orders.gst_invoice_number, '') = ''
            RETURNING orders.gst_invoice_number, orders.gst_invoice_issued_at
        )
        SELECT gst_invoice_number, gst_invoice_issued_at FROM updated_order
    `;

    if (assignedRows.length > 0) {
        return {
            gstInvoiceNumber: String(assignedRows[0].gst_invoice_number || ''),
            gstInvoiceIssuedAt: assignedRows[0].gst_invoice_issued_at
                ? String(assignedRows[0].gst_invoice_issued_at)
                : null,
            gstEnabled: true,
            alreadyIssued: false,
        };
    }

    // Re-read in case a concurrent transaction either assigned the number or voided the order while waiting on FOR UPDATE
    const recheckRows = await sql`
        SELECT
            COALESCE(gst_invoice_number, '') AS gst_invoice_number,
            gst_invoice_issued_at,
            status AS order_status,
            payment_status
        FROM orders
        WHERE id = ${orderId} AND cafe_id = ${cafeSlug}
        LIMIT 1
    `;
    const finalRow = recheckRows[0];
    const finalNum = String(finalRow?.gst_invoice_number || '').trim();
    if (finalNum) {
        return {
            gstInvoiceNumber: finalNum,
            gstInvoiceIssuedAt: finalRow?.gst_invoice_issued_at ? String(finalRow.gst_invoice_issued_at) : null,
            gstEnabled: true,
            alreadyIssued: true,
        };
    }

    const finalVoid =
        VOID_STATUSES.has(String(finalRow?.order_status || '').toLowerCase()) ||
        VOID_STATUSES.has(String(finalRow?.payment_status || '').toLowerCase());
    const finalPaid = String(finalRow?.payment_status || '').toLowerCase() === 'paid';
    return {
        gstInvoiceNumber: '',
        gstInvoiceIssuedAt: null,
        gstEnabled: true,
        alreadyIssued: false,
        ...(finalVoid || !finalPaid ? { ineligibleReason: finalVoid ? 'void_order' : 'unpaid_order' } : {}),
    };
}
