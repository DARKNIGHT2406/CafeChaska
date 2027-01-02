import { beforeEach, describe, expect, it, vi } from 'vitest';

const { captureExceptionMock, setTagMock, setContextMock, withScopeMock } = vi.hoisted(() => {
    const captureException = vi.fn();
    const setTag = vi.fn();
    const setContext = vi.fn();
    const withScope = vi.fn((cb) => cb({ setTag, setContext }));
    return {
        captureExceptionMock: captureException,
        setTagMock: setTag,
        setContextMock: setContext,
        withScopeMock: withScope,
    };
});

vi.mock('@sentry/nextjs', () => ({
    captureException: captureExceptionMock,
    withScope: withScopeMock,
}));

import {
    getTracesSampleRate,
    scrubSentryBreadcrumb,
    scrubSentryEvent,
} from '../src/lib/sentryScrubber';
import { captureServerError } from '../src/lib/logger';

describe('Phase 1: Sentry scrubber and structured logger privacy guards', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        delete process.env.SENTRY_DSN;
        delete process.env.SENTRY_TRACES_SAMPLE_RATE;
    });

    it('drops request bodies, cookies, query strings, auth headers, and user PII from Sentry events', () => {
        const rawEvent = {
            message: 'Failed login for owner@example.com with Bearer abc.def.ghi and postgresql://u:p@db.neon.tech/app',
            user: {
                id: 'usr_123',
                email: 'owner@example.com',
                ip_address: '1.2.3.4',
                username: 'owner',
            },
            request: {
                url: 'https://cafe.example.com/api/orders/public/ord_1?token=secret123&utr=123456789012',
                query_string: 'token=secret123',
                data: { password: 'supersecretpassword', customerName: 'Amit' },
                cookies: { cafe_token: 'jwt-value' },
                headers: {
                    cookie: 'cafe_token=jwt-value',
                    authorization: 'Bearer tok_123',
                    'x-order-token': 'order-secret',
                    'x-health-token': 'health-secret',
                    'x-razorpay-signature': 'sig_abc',
                    'user-agent': 'Mozilla/5.0',
                },
            },
            tags: {
                cafe_slug: 'CAFE001',
                route: '/api/orders',
                release: 'sha-123',
                environment: 'production',
                upiId: 'secret@okaxis',
            },
            extra: {
                password: 'pass',
                otp: '654321',
                utr: '999988887777',
                phone: '+919999999999',
                email: 'guest@example.com',
                customerName: 'Guest Name',
                name: 'Owner Name',
                secret: 'my-secret',
                token: 'my-token',
                upi: 'merchant@upi',
                route: '/api/orders',
            },
            breadcrumbs: [
                {
                    message: 'Opened upi://pay?pa=merchant@okicici&am=100',
                    data: {
                        url: 'https://cafe.example.com/scan/CAFE001/t1?code=1234',
                        token: 'drop-me',
                        statusCode: 200,
                    },
                },
            ],
        };

        const scrubbed = scrubSentryEvent(rawEvent);

        expect(scrubbed.user).toBeUndefined();
        expect(scrubbed.request.data).toBeUndefined();
        expect(scrubbed.request.cookies).toBeUndefined();
        expect(scrubbed.request.query_string).toBeUndefined();
        expect(scrubbed.request.url).toBe('https://cafe.example.com/api/orders/public/ord_1');
        expect(scrubbed.request.headers.cookie).toBeUndefined();
        expect(scrubbed.request.headers.authorization).toBeUndefined();
        expect(scrubbed.request.headers['x-order-token']).toBeUndefined();
        expect(scrubbed.request.headers['x-health-token']).toBeUndefined();
        expect(scrubbed.request.headers['x-razorpay-signature']).toBeUndefined();
        expect(scrubbed.request.headers['user-agent']).toBe('Mozilla/5.0');

        expect(scrubbed.tags.cafe_slug).toBe('CAFE001');
        expect(scrubbed.tags.upiId).toBeUndefined();

        for (const key of ['password', 'otp', 'utr', 'phone', 'email', 'customerName', 'name', 'secret', 'token', 'upi']) {
            expect(scrubbed.extra[key]).toBe('[REDACTED]');
        }
        expect(scrubbed.extra.route).toBe('/api/orders');

        expect(scrubbed.message).not.toContain('owner@example.com');
        expect(scrubbed.message).not.toContain('db.neon.tech');
        expect(scrubbed.message).not.toContain('abc.def.ghi');

        const crumb = scrubSentryBreadcrumb(rawEvent.breadcrumbs[0]);
        expect(crumb.message).toContain('upi://pay?[REDACTED]');
        expect(crumb.data.url).toBe('https://cafe.example.com/scan/CAFE001/t1');
        expect(crumb.data.token).toBeUndefined();
        expect(crumb.data.statusCode).toBe(200);
    });

    it('uses safe tracesSampleRate default 0.05 and clamps env overrides', () => {
        expect(getTracesSampleRate()).toBe(0.05);
        process.env.SENTRY_TRACES_SAMPLE_RATE = '0.2';
        expect(getTracesSampleRate()).toBe(0.2);
        process.env.SENTRY_TRACES_SAMPLE_RATE = 'invalid';
        expect(getTracesSampleRate()).toBe(0.05);
        process.env.SENTRY_TRACES_SAMPLE_RATE = '3';
        expect(getTracesSampleRate()).toBe(1);
    });

    it('logs structured JSON cleanly, never sends 4xx or unset-DSN errors to Sentry, and sends 5xx when SENTRY_DSN is set', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        try {
            // 1) 4xx with DSN set -> warn log only, NEVER Sentry
            process.env.SENTRY_DSN = 'https://public@example.ingest.sentry.io/123';
            captureServerError({
                err: new Error('Bad input for guest@example.com'),
                route: '/api/orders',
                cafeSlug: 'CAFE001',
                statusCode: 400,
                code: 'VALIDATION_ERROR',
                context: { phone: '9999999999', orderCount: 1 },
            });
            expect(captureExceptionMock).not.toHaveBeenCalled();
            expect(warnSpy).toHaveBeenCalledTimes(1);
            const warnJson = JSON.parse(warnSpy.mock.calls[0][0]);
            expect(warnJson.level).toBe('warn');
            expect(warnJson.cafeSlug).toBe('CAFE001');
            expect(warnJson.message).not.toContain('guest@example.com');
            expect(warnJson.meta.phone).toBeUndefined();

            // 2) 5xx with SENTRY_DSN unset -> safe no-op for Sentry, error JSON logged
            delete process.env.SENTRY_DSN;
            captureServerError({
                err: Object.assign(new Error('DB connection error postgres://u:pass@host/db'), { code: 'ECONNREFUSED' }),
                route: '/api/orders',
                cafeSlug: 'CAFE001',
                statusCode: 500,
            });
            expect(captureExceptionMock).not.toHaveBeenCalled();
            expect(errSpy).toHaveBeenCalledTimes(1);
            const errJson = JSON.parse(errSpy.mock.calls[0][0]);
            expect(errJson.level).toBe('error');
            expect(errJson.code).toBe('ECONNREFUSED');
            expect(errJson.message).not.toContain('pass@host');

            // 3) 5xx with SENTRY_DSN set -> logs AND forwards scrubbed error to Sentry
            process.env.SENTRY_DSN = 'https://public@example.ingest.sentry.io/123';
            captureServerError({
                err: new Error('Unexpected failure eyJhbGciOiJIUzI1NiJ9.abcdefghi.signature'),
                route: '/api/dashboard/[cafeId]',
                cafeSlug: 'CAFE002',
                statusCode: 500,
            });
            expect(withScopeMock).toHaveBeenCalledTimes(1);
            expect(setTagMock).toHaveBeenCalledWith('cafe_slug', 'CAFE002');
            expect(setTagMock).toHaveBeenCalledWith('route', '/api/dashboard/[cafeId]');
            expect(captureExceptionMock).toHaveBeenCalledTimes(1);
            const forwarded = captureExceptionMock.mock.calls[0][0];
            expect(forwarded.message).not.toContain('eyJhbGciOiJIUzI1NiJ9');
            expect(setContextMock).not.toHaveBeenCalled();

            // 4) Scrubs TOTP/backup/PIN/key/compound code secrets while keeping benign exact codes intact
            const scrubbed = scrubSentryEvent({
                extra: {
                    totpSecret: 'JBSWY3DPEHPK3PXP',
                    backupCode: 'ABCD-1234',
                    backupCodes: ['1111-2222'],
                    pinCode: '9988',
                    manualEntryKey: 'SECRETKEY123',
                    verifyCode: '654321',
                    statusCode: 401,
                    planCode: 'starter',
                    code: 'ECONNREFUSED',
                },
            });
            expect(scrubbed.extra).toEqual({
                totpSecret: '[REDACTED]',
                backupCode: '[REDACTED]',
                backupCodes: '[REDACTED]',
                pinCode: '[REDACTED]',
                manualEntryKey: '[REDACTED]',
                verifyCode: '[REDACTED]',
                statusCode: 401,
                planCode: 'starter',
                code: 'ECONNREFUSED',
            });
        } finally {
            warnSpy.mockRestore();
            errSpy.mockRestore();
        }
    });
});
