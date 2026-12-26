'use client';

import { useEffect } from 'react';

export default function GlobalErrorBoundary({ error, reset }) {
    useEffect(() => {
        if (!process.env.NEXT_PUBLIC_SENTRY_DSN) return;
        import('@sentry/nextjs')
            .then((Sentry) => {
                Sentry.captureException(error);
            })
            .catch(() => {});
    }, [error]);

    return (
        <html lang="en">
            <body
                style={{
                    margin: 0,
                    minHeight: '100vh',
                    backgroundColor: '#F5F5DC',
                    color: '#333333',
                    fontFamily: 'system-ui, -apple-system, sans-serif',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '24px',
                }}
            >
                <div
                    style={{
                        maxWidth: '420px',
                        width: '100%',
                        backgroundColor: '#FFFFFF',
                        borderRadius: '16px',
                        border: '1px solid rgba(139, 90, 43, 0.25)',
                        padding: '32px',
                        textAlign: 'center',
                        boxShadow: '0 2px 10px rgba(0, 0, 0, 0.04)',
                    }}
                >
                    <h1 style={{ fontSize: '20px', fontWeight: 700, margin: '0 0 8px' }}>
                        Something went wrong
                    </h1>
                    <p style={{ fontSize: '14px', lineHeight: 1.6, margin: '0 0 20px', opacity: 0.8 }}>
                        An unexpected issue occurred. Please reload or return to the home page.
                    </p>
                    <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', flexWrap: 'wrap' }}>
                        <button
                            type="button"
                            onClick={() => reset?.()}
                            style={{
                                backgroundColor: '#8B5A2B',
                                color: '#FFFFFF',
                                border: 'none',
                                borderRadius: '8px',
                                padding: '10px 18px',
                                fontSize: '14px',
                                fontWeight: 600,
                                cursor: 'pointer',
                            }}
                        >
                            Try again
                        </button>
                        <a
                            href="/login"
                            style={{
                                color: '#333333',
                                border: '1px solid rgba(139, 90, 43, 0.35)',
                                borderRadius: '8px',
                                padding: '10px 18px',
                                fontSize: '14px',
                                fontWeight: 600,
                                textDecoration: 'none',
                            }}
                        >
                            Go to Login
                        </a>
                    </div>
                </div>
            </body>
        </html>
    );
}
