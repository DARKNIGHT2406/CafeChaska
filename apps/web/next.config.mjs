import { withSentryConfig } from '@sentry/nextjs/config';
import { CAPTCHA_PROVIDERS } from './src/lib/signupCaptcha.js';

const CAPTCHA_SCRIPT_ORIGINS = Array.from(
    new Set(
        Object.values(CAPTCHA_PROVIDERS)
            .flatMap((p) => p.cspHints.scriptSrc.split(/\s+/))
            .filter(Boolean)
    )
).join(' ');

const CAPTCHA_FRAME_ORIGINS = Array.from(
    new Set(
        Object.values(CAPTCHA_PROVIDERS)
            .flatMap((p) => p.cspHints.frameSrc.split(/\s+/))
            .filter(Boolean)
    )
).join(' ');

/** @type {import('next').NextConfig} */
const nextConfig = {
    outputFileTracingIncludes: {
        '/api/health/deep': ['./migrations/*.sql'],
    },
    images: {
        remotePatterns: [
            {
                protocol: 'https',
                hostname: '*.public.blob.vercel-storage.com',
            },
            {
                protocol: 'https',
                hostname: 'placehold.co',
            },
        ],
    },
    async headers() {
        return [
            {
                source: '/(.*)',
                headers: [
                    { key: 'Strict-Transport-Security', value: 'max-age=15552000' },
                    { key: 'X-Content-Type-Options', value: 'nosniff' },
                    { key: 'X-Frame-Options', value: 'DENY' },
                    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
                    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
                    {
                        key: 'Content-Security-Policy',
                        value: `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: ${CAPTCHA_SCRIPT_ORIGINS}; frame-src 'self' ${CAPTCHA_FRAME_ORIGINS}; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' https: data: blob:; font-src 'self' data:; connect-src 'self' https:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'`,
                    },
                ],
            },
        ];
    },
    async rewrites() {
        const EXTERNAL_API_URL = process.env.EXTERNAL_API_URL;
        if (!EXTERNAL_API_URL) return [];
        return [
            {
                source: '/api/:path*',
                destination: `${EXTERNAL_API_URL}/api/:path*`,
            },
            {
                source: '/uploads/:path*',
                destination: `${EXTERNAL_API_URL}/uploads/:path*`,
            },
        ];
    },
};

const hasSentryAuthToken = Boolean(process.env.SENTRY_AUTH_TOKEN && process.env.SENTRY_AUTH_TOKEN.trim());

export default hasSentryAuthToken
    ? withSentryConfig(nextConfig, {
          silent: true,
          org: process.env.SENTRY_ORG,
          project: process.env.SENTRY_PROJECT,
          authToken: process.env.SENTRY_AUTH_TOKEN,
          telemetry: false,
      })
    : nextConfig;
