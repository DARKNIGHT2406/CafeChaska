const DEFAULT_PRODUCTION_ORIGIN = 'https://cafe-chaska-nine.vercel.app';

export function isStrictLoopbackHost(host) {
    const clean = String(host || '').trim().toLowerCase();
    return (
        clean === 'localhost' ||
        /^localhost:\d+$/.test(clean) ||
        clean === '127.0.0.1' ||
        /^127\.0\.0\.1:\d+$/.test(clean) ||
        clean === '[::1]' ||
        /^\[::1\]:\d+$/.test(clean)
    );
}

function normalizeOrigin(raw, { requireHttps = false } = {}) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    try {
        const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
        const parsed = new URL(withScheme);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return '';
        }
        if (requireHttps && parsed.protocol !== 'https:' && !isStrictLoopbackHost(parsed.host)) {
            return '';
        }
        return parsed.origin;
    } catch {
        return '';
    }
}

function getExactVercelOrigins(env) {
    const candidates = [env?.VERCEL_PROJECT_PRODUCTION_URL, env?.VERCEL_URL];
    const origins = [];
    for (const raw of candidates) {
        const normalized = normalizeOrigin(raw, { requireHttps: true });
        if (normalized && !origins.includes(normalized)) {
            origins.push(normalized);
        }
    }
    return origins;
}

/**
 * Resolves the canonical public origin for outbound links (password resets, onboarding emails,
 * table QR URLs) without trusting arbitrary Host / X-Forwarded-Host headers.
 *
 * Resolution order:
 * 1. Validated FRONTEND_URL (must be https in production, or loopback for local runners).
 * 2. Exact match against Vercel's VERCEL_PROJECT_PRODUCTION_URL or VERCEL_URL (never wildcard *.vercel.app).
 * 3. Strictly outside production: loopback hosts (localhost / 127.0.0.1 / [::1]) only (never RFC1918).
 * 4. Configured Vercel origin fallback or fixed default origin.
 */
export function resolveTrustedFrontendOrigin(request, { env = process.env } = {}) {
    const isProd = env?.NODE_ENV === 'production';

    const configuredOrigin = normalizeOrigin(env?.FRONTEND_URL, { requireHttps: isProd });
    if (configuredOrigin) {
        return configuredOrigin;
    }

    const vercelOrigins = getExactVercelOrigins(env);
    const allowedHostsMap = new Map(
        vercelOrigins.map((origin) => [new URL(origin).host.toLowerCase(), origin])
    );

    const rawHeaderHost =
        request?.headers?.get?.('x-forwarded-host') ||
        request?.headers?.get?.('host') ||
        '';
    const headerHost = rawHeaderHost.split(',')[0].trim().toLowerCase();

    if (headerHost) {
        const exactVercel = allowedHostsMap.get(headerHost);
        if (exactVercel) {
            return exactVercel;
        }
        if (!isProd && isStrictLoopbackHost(headerHost)) {
            const rawProto = request?.headers?.get?.('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
            const proto = rawProto === 'https' ? 'https' : 'http';
            return `${proto}://${headerHost}`;
        }
    }

    if (!isProd && request?.url) {
        try {
            const reqUrl = new URL(request.url);
            if (isStrictLoopbackHost(reqUrl.host)) {
                const proto = reqUrl.protocol === 'https:' ? 'https' : 'http';
                return `${proto}://${reqUrl.host.toLowerCase()}`;
            }
        } catch {
            // Fall through to safe default
        }
    }

    if (vercelOrigins.length > 0) {
        return vercelOrigins[0];
    }

    return isProd ? DEFAULT_PRODUCTION_ORIGIN : 'http://localhost:3000';
}
