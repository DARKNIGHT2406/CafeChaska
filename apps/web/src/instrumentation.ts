export async function register() {
    if (!process.env.SENTRY_DSN?.trim()) {
        return;
    }

    if (process.env.NEXT_RUNTIME === 'nodejs') {
        await import('../sentry.server.config');
    } else if (process.env.NEXT_RUNTIME === 'edge') {
        await import('../sentry.edge.config');
    }
}

export async function onRequestError(err: unknown, request: unknown, context: unknown) {
    if (!process.env.SENTRY_DSN?.trim()) {
        return;
    }
    try {
        const Sentry = await import('@sentry/nextjs');
        return await Sentry.captureRequestError(err, request as never, context as never);
    } catch {
        // Never allow telemetry hooks to break request handling.
    }
}
