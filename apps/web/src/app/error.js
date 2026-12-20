'use client';

import { useEffect } from 'react';
import Link from 'next/link';

export default function AppErrorBoundary({ error, reset }) {
    useEffect(() => {
        if (!process.env.NEXT_PUBLIC_SENTRY_DSN) return;
        import('@sentry/nextjs')
            .then((Sentry) => {
                Sentry.captureException(error);
            })
            .catch(() => {});
    }, [error]);

    return (
        <div className="min-h-screen bg-cream text-dark flex items-center justify-center px-4 py-10">
            <div className="w-full max-w-md rounded-2xl border border-wood/20 bg-white p-8 shadow-sm text-center space-y-5">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-wood/10 text-wood text-xl font-bold">
                    !
                </div>
                <div className="space-y-2">
                    <h1 className="text-xl font-bold text-dark">Something went wrong</h1>
                    <p className="text-sm text-dark/75 leading-relaxed">
                        We hit an unexpected hiccup while loading this page. Your data is safe—please try again.
                    </p>
                </div>
                <div className="flex flex-col sm:flex-row gap-3 justify-center pt-1">
                    <button
                        type="button"
                        onClick={() => reset?.()}
                        className="rounded-lg bg-wood px-4 py-2.5 text-sm font-semibold text-white hover:opacity-95 transition cursor-pointer"
                    >
                        Try again
                    </button>
                    <Link
                        href="/login"
                        className="rounded-lg border border-wood/30 px-4 py-2.5 text-sm font-semibold text-dark hover:bg-cream/60 transition"
                    >
                        Go to Login
                    </Link>
                </div>
            </div>
        </div>
    );
}
