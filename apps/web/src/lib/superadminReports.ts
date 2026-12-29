import { sanitizeCsvCell } from '@/lib/inventory';

export type SuperadminReportType = 'orders' | 'gst' | 'qr_utilization';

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
        [
            sanitizeCsvCell(r.id),
            sanitizeCsvCell(formatIstTimestamp(r.createdAt)),
            sanitizeCsvCell(r.tableRef),
            sanitizeCsvCell(r.status),
            sanitizeCsvCell(r.paymentMethod),
            sanitizeCsvCell(r.paymentStatus),
            formatPaiseToDecimalInr(r.amountPaise),
            formatPaiseToDecimalInr(r.gstPaise),
            sanitizeCsvCell(r.gstInvoiceNumber),
        ].join(',')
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
        [
            sanitizeCsvCell(r.istDate),
            sanitizeCsvCell(r.cafeSlug),
            sanitizeCsvCell(r.gstin || ''),
            Number(r.paidOrders || 0),
            formatPaiseToDecimalInr(r.taxableValuePaise),
            formatPaiseToDecimalInr(r.gstPaise),
            formatPaiseToDecimalInr(r.grossTotalPaise),
        ].join(',')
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
        [
            sanitizeCsvCell(r.tableNumber),
            sanitizeCsvCell(r.tableId),
            Number(r.totalOrders || 0),
            Number(r.paidOrders || 0),
            formatPaiseToDecimalInr(r.paidRevenuePaise),
            sanitizeCsvCell(formatIstTimestamp(r.lastOrderAt)),
        ].join(',')
    );

    return [header, ...lines].join('\r\n');
}
