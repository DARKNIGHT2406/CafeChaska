import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import nextConfig from '../next.config.mjs';

describe('Public Landing Page (/) & Routing Config', () => {
    it('does not redirect / away from the landing page in vercel.json or next.config.mjs', async () => {
        const vercelRaw = fs.readFileSync(path.join(process.cwd(), 'vercel.json'), 'utf8');
        const vercelCfg = JSON.parse(vercelRaw);
        const vercelRootRedirect = (vercelCfg.redirects || []).find((r) => r.source === '/');
        expect(vercelRootRedirect).toBeUndefined();

        const nextRedirects = typeof nextConfig.redirects === 'function' ? await nextConfig.redirects() : [];
        const nextRootRedirect = nextRedirects.find((r) => r.source === '/');
        expect(nextRootRedirect).toBeUndefined();
    });

    it('renders CafeChaska landing page at / with primary /login button and zero public /superadmin/login links', () => {
        const pageSrc = fs.readFileSync(path.join(process.cwd(), 'src/app/page.js'), 'utf8');

        // Primary CTA & header point to /login
        expect(pageSrc).toContain('href="/login"');
        expect(pageSrc).toContain('Sign Up / Cafe Login');

        // Secondary self-serve signup link
        expect(pageSrc).toContain('href="/signup"');

        // Public landing page must not advertise /superadmin/login
        expect(pageSrc).not.toContain('/superadmin/login');
        expect(pageSrc).not.toContain('Admin Login');

        // Static landing page must not perform database queries
        expect(pageSrc).not.toContain('getSql');
        expect(pageSrc).not.toContain('ensureSchema');
    });

    it('keeps /login focused on cafe sign-in without public /superadmin/login links while /superadmin/login exists', () => {
        const loginSrc = fs.readFileSync(path.join(process.cwd(), 'src/app/login/page.js'), 'utf8');
        expect(loginSrc).not.toContain('/superadmin/login');
        expect(loginSrc).not.toContain('Admin Login');
        expect(loginSrc).toContain('/api/auth/login');

        expect(fs.existsSync(path.join(process.cwd(), 'src/app/superadmin/login/page.js'))).toBe(true);
    });
});
