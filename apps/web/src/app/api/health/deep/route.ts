import { NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { captureServerError } from '@/lib/logger';
import { constantTimeTokenEqual, getMigrationFilenames } from '@/lib/migrationFiles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    const expectedToken = process.env.HEALTH_CHECK_TOKEN?.trim();
    if (!expectedToken) {
        return NextResponse.json({ message: 'Not found' }, { status: 404 });
    }

    const providedToken = request.headers.get('x-health-token') || '';
    if (!constantTimeTokenEqual(providedToken, expectedToken)) {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const expectedFiles = getMigrationFilenames({ includeFks: false, includeManual: false });

    const startMs = Date.now();
    try {
        const sql = getSql();
        await sql`SELECT 1`;
        const dbLatencyMs = Date.now() - startMs;

        let migrationCheck: 'pass' | 'fail' = 'fail';

        try {
            const migRows = await sql`
                SELECT id
                FROM _migrations
                WHERE id NOT LIKE '%foreign_keys%'
                  AND id NOT LIKE '%.manual.%'
            `;
            const appliedSet = new Set(migRows.map((row: { id?: unknown }) => String(row.id)));
            migrationCheck =
                expectedFiles.length > 0 && expectedFiles.every((filename) => appliedSet.has(filename))
                    ? 'pass'
                    : 'fail';
        } catch {
            migrationCheck = 'fail';
        }

        const ok = migrationCheck === 'pass';
        return NextResponse.json(
            {
                status: ok ? 'ok' : 'degraded',
                time: new Date().toISOString(),
                checks: {
                    database: 'pass',
                    migrations: migrationCheck,
                    dbLatencyMs,
                    latestMigrationMatch: ok,
                },
            },
            {
                status: ok ? 200 : 503,
                headers: { 'Cache-Control': 'no-store' },
            }
        );
    } catch (err) {
        captureServerError({
            err,
            route: '/api/health/deep',
            statusCode: 503,
            message: 'Deep health check failed',
        });
        return NextResponse.json(
            {
                status: 'fail',
                time: new Date().toISOString(),
                checks: {
                    database: 'fail',
                    migrations: 'fail',
                    dbLatencyMs: Date.now() - startMs,
                    latestMigrationMatch: false,
                },
            },
            {
                status: 503,
                headers: { 'Cache-Control': 'no-store' },
            }
        );
    }
}
