import { NextResponse } from 'next/server';
import { clearAuthCookie } from '@/lib/serverAuth';

export const runtime = 'nodejs';

export async function POST(request) {
    const response = NextResponse.json({ message: 'Logged out' });
    return clearAuthCookie(response, request);
}
