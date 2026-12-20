import { NextResponse } from 'next/server';
import { requirePlatformAdmin } from '@/lib/platformAuth';

export const runtime = 'nodejs';

export async function GET(request) {
    const auth = await requirePlatformAdmin(request);
    if (auth.errorResponse) return auth.errorResponse;
    return NextResponse.json({ admin: auth.admin });
}
