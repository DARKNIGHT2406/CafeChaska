import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from '@/middleware';

describe('Middleware static OCR worker & asset skip', () => {
    it('allows unauthenticated access to .mjs/.wasm OCR workers without redirecting to /login', async () => {
        const publicAssets = [
            '/workers/pdf.worker.min.mjs',
            '/workers/tesseract-worker.min.js',
            '/workers/tesseract-core-lstm.wasm.js',
            '/workers/tesseract-core-lstm.wasm',
            '/manifest.webmanifest',
        ];

        for (const assetPath of publicAssets) {
            const req = new NextRequest(`http://localhost:3000${assetPath}`);
            const res = await middleware(req);
            expect(res.status).toBe(200);
            expect(res.headers.get('location')).toBeNull();
        }
    });

    it('still protects dynamic cafe dashboard routes when unauthenticated', async () => {
        const req = new NextRequest('http://localhost:3000/CAFE001/dashboard');
        const res = await middleware(req);
        expect(res.status).toBe(307);
        expect(res.headers.get('location')).toContain('/login');
    });
});
