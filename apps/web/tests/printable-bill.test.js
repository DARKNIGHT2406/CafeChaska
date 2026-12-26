import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as lucideReact from 'lucide-react';
import * as billFormatters from '@/lib/billFormatters';

const req = createRequire(import.meta.url);

function loadPrintableBillModalComponent() {
    const filePath = path.resolve(process.cwd(), 'src/components/PrintableBillModal.js');
    const source = fs.readFileSync(filePath, 'utf8');
    const transpiled = ts.transpileModule(source, {
        compilerOptions: {
            jsx: ts.JsxEmit.React,
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            esModuleInterop: true,
        },
    }).outputText;

    const moduleObj = { exports: {} };
    const customRequire = (specifier) => {
        if (specifier === 'react') return React;
        if (specifier === 'lucide-react') return lucideReact;
        if (specifier === '@/config') return { API_URL: '' };
        if (specifier === '@/lib/cafeAuth') return { getAuthHeaders: (h = {}) => h };
        if (specifier === '@/lib/billFormatters') return billFormatters;
        return req(specifier);
    };
    const fn = vm.runInNewContext(
        `(function (exports, require, module) {\n${transpiled}\n})`,
        { React, console, fetch: globalThis.fetch }
    );
    fn(moduleObj.exports, customRequire, moduleObj);
    return moduleObj.exports.default;
}

const PrintableBillModal = loadPrintableBillModalComponent();

describe('Ticket 4: Printable Bill / Tax Invoice layout and formatters', () => {
    it('formats dates strictly in IST (Asia/Kolkata) and maps payment status badges cleanly', () => {
        const formatted = billFormatters.formatBillIstDateTime('2026-12-20T14:30:00.000Z');
        expect(formatted).toContain('IST');
        expect(formatted).toContain('8:00');

        expect(billFormatters.getBillPaymentSummary({ paymentMethod: 'upi', paymentStatus: 'paid' }).statusLabel).toBe('PAID');
        expect(billFormatters.getBillPaymentSummary({ paymentMethod: 'counter', paymentStatus: 'pending' }).statusLabel).toBe('PAY AT COUNTER');
        expect(billFormatters.getBillPaymentSummary({ paymentMethod: 'upi', paymentStatus: 'claimed' }).statusLabel).toBe('PENDING VERIFICATION');
    });

    it('renders TAX INVOICE with custom cafe name, logo, GST breakdown, sequential invoice #, and itemized columns', () => {
        const html = renderToStaticMarkup(
            React.createElement(PrintableBillModal, {
                order: {
                    id: 'ord-abc-123456',
                    cafeId: 'BREW-CAFE',
                    tableNumber: 'Table 4',
                    customerName: 'Aarav',
                    paymentMethod: 'upi',
                    paymentStatus: 'paid',
                    paymentReference: 'CC12345',
                    gstInvoiceNumber: 'INV-2627-00001',
                    totalAmount: 210,
                    gstBreakdown: {
                        enabled: true,
                        gstin: '27AABCU9603R1ZM',
                        rate: 5,
                        cgstRate: 2.5,
                        sgstRate: 2.5,
                        taxableAmount: 200,
                        cgstAmount: 5,
                        sgstAmount: 5,
                    },
                    createdAt: '2026-12-20T14:30:00.000Z',
                    items: [
                        { itemId: '1', name: 'Masala Chai', quantity: 2, price: 50 },
                        {
                            itemId: '2',
                            name: 'Extra Long Chef Special Signature Caramelized Hazelnut Iced Latte Grande',
                            quantity: 1,
                            price: 110,
                            notes: 'Less ice',
                        },
                    ],
                },
                cafeName: 'Brew & Bites',
                cafeLogoUrl: 'https://example.com/logo.png',
                cafeContact: 'MG Road, Bengaluru',
                tableNumber: 'Table 4',
                onClose: () => {},
            })
        );

        expect(html).toContain('Brew &amp; Bites');
        expect(html).not.toContain('Cafe Chaska');
        expect(html).toContain('TAX INVOICE');
        expect(html).toContain('INV-2627-00001');
        expect(html).toContain('27AABCU9603R1ZM');
        expect(html).toContain('PAID (UPI Online)');
        expect(html).toContain('Rate (₹)');
        expect(html).toContain('Total (₹)');
        expect(html).toContain('CGST (2.5%)');
        expect(html).toContain('SGST (2.5%)');
        expect(html).toContain('210.00');
        expect(html).toContain('Extra Long Chef Special Signature Caramelized Hazelnut Iced Latte Grande');
        expect(html).toContain('https://example.com/logo.png');
    });

    it('renders BILL / RECEIPT cleanly with GST off and missing logo', () => {
        const html = renderToStaticMarkup(
            React.createElement(PrintableBillModal, {
                order: {
                    id: 'ord-plain-99',
                    cafeId: 'SIMPLECAFE',
                    tableNumber: '2',
                    customerName: 'Guest',
                    paymentMethod: 'counter',
                    paymentStatus: 'pending',
                    totalAmount: 90,
                    createdAt: '2026-12-20T10:00:00.000Z',
                    items: [{ itemId: '1', name: 'Samosa Plate', quantity: 3, price: 30 }],
                },
                cafeName: 'Simple Bites',
                cafeLogoUrl: null,
                tableNumber: 'Table 2',
                onClose: () => {},
            })
        );

        expect(html).toContain('Simple Bites');
        expect(html).toContain('BILL / RECEIPT');
        expect(html).toContain('PAY AT COUNTER');
        expect(html).not.toContain('CGST');
        expect(html).not.toContain('<img');
        expect(html).toContain('90.00');
    });

    it('renders compact KOT receipt with 58mm/80mm/A4 options, address, only core bill fields, and full long orders without truncation', () => {
        const longItems = Array.from({ length: 40 }, (_, i) => ({
            itemId: `item-${i + 1}`,
            name: `Signature Dish ${i + 1}`,
            quantity: 1,
            price: 25,
        }));
        const html = renderToStaticMarkup(
            React.createElement(PrintableBillModal, {
                order: {
                    id: 'ord-long-40',
                    cafeId: 'THERMAL1',
                    tableNumber: 'T7',
                    customerName: 'HiddenCustomerName',
                    paymentMethod: 'upi',
                    paymentStatus: 'paid',
                    paymentReference: 'CC99999',
                    gstInvoiceNumber: 'INV-2627-00040',
                    totalAmount: 1000,
                    createdAt: '2026-12-20T14:30:00.000Z',
                    items: longItems,
                },
                cafeName: 'Thermal Kitchen',
                cafeContact: '42 Church Street, Bengaluru',
                tableNumber: 'Table 7',
                onClose: () => {},
            })
        );

        expect(html).toContain('58mm');
        expect(html).toContain('80mm');
        expect(html).toContain('data-paper-size="80mm"');
        expect(html).toContain('Thermal Kitchen');
        expect(html).toContain('42 Church Street, Bengaluru');
        expect(html).toContain('INV-2627-00040');
        expect(html).toContain('Table 7');
        expect(html).toContain('PAID (UPI Online)');
        expect(html).toContain('Signature Dish 1');
        expect(html).toContain('Signature Dish 40');
        expect(html).toContain('1000.00');
        expect(html).not.toContain('HiddenCustomerName');
        expect(html).not.toContain('Thank you for dining');
    });
});
