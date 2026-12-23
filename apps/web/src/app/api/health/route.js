import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
    const rawVersion =
        process.env.VERCEL_GIT_COMMIT_SHA ||
        process.env.NEXT_PUBLIC_APP_VERSION ||
        '0.1.0';
    const version = rawVersion.length > 12 ? rawVersion.slice(0, 7) : rawVersion;

    return NextResponse.json(
        {
            status: 'ok',
            time: new Date().toISOString(),
            version,
        },
        {
            status: 200,
            headers: {
                'Cache-Control': 'no-store',
            },
        }
    );
}
