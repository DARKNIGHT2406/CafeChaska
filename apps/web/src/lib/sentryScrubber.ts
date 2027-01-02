const REDACTED = '[REDACTED]';

const SENSITIVE_WORD_SET = new Set([
    'password',
    'passphrase',
    'passwd',
    'pwd',
    'token',
    'tokens',
    'secret',
    'secrets',
    'totp',
    'backup',
    'pin',
    'key',
    'code',
    'upi',
    'otp',
    'utr',
    'phone',
    'mobile',
    'email',
    'name',
    'cookie',
    'cookies',
    'authorization',
    'auth',
    'credential',
    'credentials',
    'signature',
    'webhook',
    'payload',
    'body',
    'gstin',
    'dsn',
]);

const SAFE_EXACT_KEYS = new Set([
    'cafeslug',
    'cafe_slug',
    'cafeid',
    'cafe_id',
    'tableid',
    'table_id',
    'orderid',
    'order_id',
    'requestid',
    'request_id',
    'route',
    'method',
    'status',
    'statuscode',
    'status_code',
    'code',
    'plancode',
    'plan_code',
    'reasoncode',
    'reason_code',
    'level',
    'timestamp',
    'release',
    'environment',
    'runtime',
    'pathname',
    'filename',
    'tablename',
    'hostname',
    'category',
    'type',
    'op',
]);

export function isSensitiveKey(key: unknown): boolean {
    if (typeof key !== 'string' || !key) return false;
    const lowered = key.trim().toLowerCase();
    if (SAFE_EXACT_KEYS.has(lowered)) return false;

    const camelSplit = key
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .toLowerCase();
    const parts = camelSplit.split(/[^a-z0-9]+/).filter(Boolean);
    return parts.some((part) => SENSITIVE_WORD_SET.has(part));
}

export function scrubSensitiveText(input: unknown): string {
    if (typeof input !== 'string') return '';
    return input
        .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, 'postgresql://[REDACTED]')
        .replace(/(?:Bearer\s+)+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
        .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[REDACTED_JWT]')
        .replace(/upi:\/\/pay\?[^\s"'`]+/gi, 'upi://pay?[REDACTED]')
        .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
        .replace(/(utr[^0-9a-zA-Z]{0,4})[0-9]{10,22}/gi, '$1[REDACTED_UTR]');
}

export function stripQueryString(url: unknown): string | undefined {
    if (typeof url !== 'string' || !url) return undefined;
    const hashIdx = url.indexOf('#');
    const withoutHash = hashIdx === -1 ? url : url.slice(0, hashIdx);
    const queryIdx = withoutHash.indexOf('?');
    return queryIdx === -1 ? withoutHash : withoutHash.slice(0, queryIdx);
}

export function scrubValue(value: unknown, depth = 0): unknown {
    if (value == null) return value;
    if (typeof value === 'string') return scrubSensitiveText(value);
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (value instanceof Date) return value.toISOString();
    if (depth >= 5) return '[TRUNCATED]';

    if (Array.isArray(value)) {
        return value.slice(0, 50).map((item) => scrubValue(item, depth + 1));
    }

    if (typeof value === 'object') {
        const result: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            if (isSensitiveKey(k)) {
                result[k] = REDACTED;
            } else {
                result[k] = scrubValue(v, depth + 1);
            }
        }
        return result;
    }

    return String(value);
}

export function getTracesSampleRate(): number {
    const raw = process.env.SENTRY_TRACES_SAMPLE_RATE;
    if (raw === undefined || raw === null || String(raw).trim() === '') {
        return 0.05;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return 0.05;
    if (parsed < 0) return 0;
    if (parsed > 1) return 1;
    return parsed;
}

const ALLOWED_TAGS = new Set(['cafe_slug', 'cafeSlug', 'release', 'environment', 'route', 'requestId', 'runtime']);

export function scrubSentryBreadcrumb<T extends object | null>(breadcrumb: T): T {
    if (!breadcrumb || typeof breadcrumb !== 'object') return breadcrumb;
    const copy: Record<string, unknown> = { ...(breadcrumb as Record<string, unknown>) };

    if (typeof copy.message === 'string') {
        copy.message = scrubSensitiveText(copy.message);
    }

    if (copy.data && typeof copy.data === 'object') {
        const nextData: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(copy.data as Record<string, unknown>)) {
            if (isSensitiveKey(k)) {
                continue;
            }
            if ((k === 'url' || k === 'from' || k === 'to') && typeof v === 'string') {
                nextData[k] = stripQueryString(scrubSensitiveText(v));
                continue;
            }
            nextData[k] = scrubValue(v, 1);
        }
        copy.data = nextData;
    }

    return copy as T;
}

export function scrubSentryEvent<T extends object | null>(event: T): T {
    if (!event || typeof event !== 'object') return event;

    const copy: Record<string, any> = { ...(event as Record<string, any>) };

    // Never forward Sentry user/PII structures
    delete copy.user;

    if (typeof copy.message === 'string') {
        copy.message = scrubSensitiveText(copy.message);
    }

    if (copy.request && typeof copy.request === 'object') {
        const nextReq: Record<string, any> = { ...copy.request };
        delete nextReq.data;
        delete nextReq.cookies;
        delete nextReq.query_string;

        if (typeof nextReq.url === 'string') {
            nextReq.url = stripQueryString(scrubSensitiveText(nextReq.url));
        }

        if (nextReq.headers && typeof nextReq.headers === 'object') {
            const safeHeaders: Record<string, unknown> = {};
            for (const [hk, hv] of Object.entries(nextReq.headers as Record<string, unknown>)) {
                if (isSensitiveKey(hk)) continue;
                safeHeaders[hk] = typeof hv === 'string' ? scrubSensitiveText(hv) : hv;
            }
            nextReq.headers = safeHeaders;
        }
        copy.request = nextReq;
    }

    if (copy.tags && typeof copy.tags === 'object') {
        const safeTags: Record<string, unknown> = {};
        for (const [tk, tv] of Object.entries(copy.tags as Record<string, unknown>)) {
            if (ALLOWED_TAGS.has(tk)) {
                safeTags[tk] = typeof tv === 'string' ? scrubSensitiveText(tv) : tv;
            } else if (!isSensitiveKey(tk)) {
                safeTags[tk] = scrubValue(tv, 1);
            }
        }
        copy.tags = safeTags;
    }

    if (copy.extra && typeof copy.extra === 'object') {
        copy.extra = scrubValue(copy.extra, 1);
    }

    if (copy.contexts && typeof copy.contexts === 'object') {
        copy.contexts = scrubValue(copy.contexts, 1);
    }

    if (Array.isArray(copy.breadcrumbs)) {
        copy.breadcrumbs = copy.breadcrumbs.map((b) => scrubSentryBreadcrumb(b));
    } else if (copy.breadcrumbs && Array.isArray(copy.breadcrumbs.values)) {
        copy.breadcrumbs = {
            ...copy.breadcrumbs,
            values: copy.breadcrumbs.values.map((b: Record<string, unknown>) => scrubSentryBreadcrumb(b)),
        };
    }

    if (copy.exception && Array.isArray(copy.exception.values)) {
        copy.exception = {
            ...copy.exception,
            values: copy.exception.values.map((val: Record<string, any>) => ({
                ...val,
                value: typeof val?.value === 'string' ? scrubSensitiveText(val.value) : val?.value,
            })),
        };
    }

    return copy as T;
}

export function createRequestId(): string {
    try {
        if (typeof globalThis.crypto?.randomUUID === 'function') {
            return globalThis.crypto.randomUUID();
        }
    } catch {
        // Fallback below
    }
    return `req_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
}
