import * as Sentry from '@sentry/nextjs';
import { createRequestId, isSensitiveKey, scrubSensitiveText, scrubValue } from './sentryScrubber';

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogPayload {
    route?: string;
    requestId?: string;
    cafeSlug?: string;
    code?: string | number;
    message: string;
    meta?: Record<string, unknown>;
}

function buildLogLine(level: LogLevel, payload: LogPayload): string {
    const safeMeta: Record<string, unknown> = {};
    if (payload.meta && typeof payload.meta === 'object') {
        for (const [k, v] of Object.entries(payload.meta)) {
            if (isSensitiveKey(k)) continue;
            safeMeta[k] = scrubValue(v, 1);
        }
    }

    const record: Record<string, unknown> = {
        timestamp: new Date().toISOString(),
        level,
        route: payload.route || 'unknown',
        requestId: payload.requestId || createRequestId(),
        cafeSlug: payload.cafeSlug || undefined,
        code: payload.code !== undefined ? String(payload.code) : undefined,
        message: scrubSensitiveText(payload.message),
    };

    if (Object.keys(safeMeta).length > 0) {
        record.meta = safeMeta;
    }

    return JSON.stringify(record);
}

export function logInfo(payload: LogPayload): void {
    console.log(buildLogLine('info', payload));
}

export function logWarn(payload: LogPayload): void {
    console.warn(buildLogLine('warn', payload));
}

export function logError(payload: LogPayload): void {
    console.error(buildLogLine('error', payload));
}

export interface CaptureServerErrorOptions {
    err?: unknown;
    route: string;
    requestId?: string;
    cafeSlug?: string;
    statusCode?: number;
    code?: string | number;
    message?: string;
    context?: Record<string, unknown>;
}

function extractErrorCode(err: unknown, fallback?: string | number): string {
    if (err && typeof err === 'object') {
        const record = err as Record<string, unknown>;
        if (record.code !== undefined && record.code !== null && String(record.code).trim()) {
            return String(record.code);
        }
        if (record.status !== undefined && record.status !== null) {
            return String(record.status);
        }
    }
    if (fallback !== undefined && fallback !== null && String(fallback).trim()) {
        return String(fallback);
    }
    return 'unknown';
}

export function captureServerError(options: CaptureServerErrorOptions): void {
    const statusCode = typeof options.statusCode === 'number' ? options.statusCode : 500;
    const code = extractErrorCode(options.err, options.code);
    const rawMsg =
        options.message ||
        (options.err instanceof Error ? options.err.message : '') ||
        'Server error';
    const message = scrubSensitiveText(rawMsg);
    const requestId = options.requestId || createRequestId();

    // 4xx are expected client/business rejections: log cleanly without paging Sentry.
    if (statusCode >= 400 && statusCode < 500) {
        logWarn({
            route: options.route,
            requestId,
            cafeSlug: options.cafeSlug,
            code,
            message,
            meta: options.context,
        });
        return;
    }

    logError({
        route: options.route,
        requestId,
        cafeSlug: options.cafeSlug,
        code,
        message,
        meta: options.context,
    });

    if (!process.env.SENTRY_DSN?.trim()) {
        return;
    }

    try {
        Sentry.withScope((scope) => {
            if (options.cafeSlug) {
                scope.setTag('cafe_slug', options.cafeSlug);
            }
            scope.setTag('route', options.route);
            scope.setTag('requestId', requestId);
            if (code) {
                scope.setTag('error_code', code);
            }
            if (options.context) {
                scope.setContext('metadata', scrubValue(options.context, 1) as Record<string, unknown>);
            }
            const safeError =
                options.err instanceof Error
                    ? Object.assign(new Error(scrubSensitiveText(options.err.message || message)), {
                          name: options.err.name || 'Error',
                          stack: options.err.stack ? scrubSensitiveText(options.err.stack) : undefined,
                      })
                    : new Error(message);
            Sentry.captureException(safeError);
        });
    } catch {
        // Telemetry failures must never disrupt request error responses.
    }
}
