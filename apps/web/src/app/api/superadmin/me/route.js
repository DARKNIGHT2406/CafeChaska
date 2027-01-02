import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { requirePlatformAdmin } from '@/lib/platformAuth';
import { isTotpEncryptionConfigured } from '@/lib/platformTotp';

export const runtime = 'nodejs';

export async function GET(request) {
    const auth = await requirePlatformAdmin(request);
    if (auth.errorResponse) return auth.errorResponse;

    let unusedBackupCodes = null;
    if (auth.admin.totpEnabled && auth.admin.totpSchemaReady) {
        try {
            await ensureSchema();
            const sql = getSql();
            const rows = await sql`
                SELECT COUNT(*)::int AS cnt
                FROM platform_admin_backup_codes
                WHERE admin_id = ${auth.admin.id}
                  AND used_at IS NULL
            `;
            unusedBackupCodes = Number(rows[0]?.cnt || 0);
        } catch {
            unusedBackupCodes = null;
        }
    }

    return NextResponse.json(
        {
            admin: {
                ...auth.admin,
                totpEncryptionConfigured: isTotpEncryptionConfigured(),
                unusedBackupCodes,
            },
        },
        { headers: { 'Cache-Control': 'private, no-store' } }
    );
}
