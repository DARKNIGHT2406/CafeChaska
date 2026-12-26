import { NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { captureServerError, logInfo } from '@/lib/logger';
import { constantTimeTokenEqual } from '@/lib/migrationFiles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CLEANUP_BATCH_LIMIT = 500;

export async function GET(request: Request) {
    const cronSecret = process.env.CRON_SECRET?.trim();
    if (!cronSecret) {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const authHeader = request.headers.get('authorization') || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    const token = match ? match[1].trim() : '';

    if (!constantTimeTokenEqual(token, cronSecret)) {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    try {
        const sql = getSql();

        const deletedRateLimits = await sql`
            DELETE FROM rate_limits
            WHERE key IN (
                SELECT key
                FROM rate_limits
                WHERE reset_at < NOW()
                LIMIT ${CLEANUP_BATCH_LIMIT}
            )
            RETURNING key
        `;

        const deletedResetTokens = await sql`
            DELETE FROM password_reset_tokens
            WHERE id IN (
                SELECT id
                FROM password_reset_tokens
                WHERE used_at IS NOT NULL
                   OR expires_at < NOW() - INTERVAL '7 days'
                LIMIT ${CLEANUP_BATCH_LIMIT}
            )
            RETURNING id
        `;

        let emailOutboxCount = 0;
        try {
            const deletedOutbox = await sql`
                DELETE FROM email_outbox
                WHERE id IN (
                    SELECT id
                    FROM email_outbox
                    WHERE created_at < NOW() - INTERVAL '90 days'
                    LIMIT ${CLEANUP_BATCH_LIMIT}
                )
                RETURNING id
            `;
            emailOutboxCount = deletedOutbox.length;
        } catch (err) {
            const code = err && typeof err === 'object' ? (err as { code?: string }).code : undefined;
            if (code !== '42P01') throw err;
        }

        const counts = {
            rateLimits: deletedRateLimits.length,
            passwordResetTokens: deletedResetTokens.length,
            emailOutbox: emailOutboxCount,
        };

        logInfo({
            route: '/api/cron/cleanup',
            code: 'CLEANUP_OK',
            message: 'Daily cleanup completed',
            meta: {
                batchLimit: CLEANUP_BATCH_LIMIT,
                rateLimitsDeleted: counts.rateLimits,
                passwordResetTokensDeleted: counts.passwordResetTokens,
                emailOutboxDeleted: counts.emailOutbox,
            },
        });

        return NextResponse.json(
            {
                ok: true,
                deleted: counts,
                batchLimit: CLEANUP_BATCH_LIMIT,
            },
            { status: 200, headers: { 'Cache-Control': 'no-store' } }
        );
    } catch (err) {
        captureServerError({
            err,
            route: '/api/cron/cleanup',
            statusCode: 500,
            message: 'Cron cleanup failed',
        });
        return NextResponse.json({ message: 'Cleanup failed' }, { status: 500 });
    }
}
