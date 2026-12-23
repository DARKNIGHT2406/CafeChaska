import * as Sentry from '@sentry/nextjs';
import { getTracesSampleRate, scrubSentryBreadcrumb, scrubSentryEvent } from './src/lib/sentryScrubber';

const dsn = process.env.SENTRY_DSN?.trim();

if (dsn) {
    Sentry.init({
        dsn,
        enabled: true,
        dataCollection: {
            userInfo: false,
            cookies: false,
            httpHeaders: false,
            httpBodies: [],
            urlQueryParams: false,
        },
        tracesSampleRate: getTracesSampleRate(),
        environment: process.env.VERCEL_ENV || process.env.NODE_ENV || 'development',
        release: process.env.VERCEL_GIT_COMMIT_SHA || process.env.NEXT_PUBLIC_APP_VERSION || undefined,
        beforeSend(event) {
            return scrubSentryEvent(event);
        },
        beforeBreadcrumb(breadcrumb) {
            return scrubSentryBreadcrumb(breadcrumb);
        },
    });
}
