import { NextResponse } from 'next/server';
import { clearAuthCookie, verifySameOrigin } from '@/lib/serverAuth';

export const runtime = 'nodejs';

export async function POST(request) {
    const originErr = verifySameOrigin(request);
    if (originErr) return originErr;
    const response = NextResponse.json({ message: 'Logged out' });
    return clearAuthCookie(response, request);
}
