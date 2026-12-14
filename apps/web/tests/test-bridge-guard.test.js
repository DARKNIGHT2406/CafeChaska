import { describe, it, expect, afterEach } from 'vitest';
import { getSql } from '@/lib/db';

describe('Test-only PGlite SQL bridge guardrails', () => {
    const origEnv = { ...process.env };

    afterEach(() => {
        process.env = { ...origEnv };
    });

    it('refuses to activate if NODE_ENV === production or VERCEL === 1', () => {
        process.env.CAFECHASKA_TEST_SQL_BRIDGE_URL = 'http://127.0.0.1:4399/__sql';
        process.env.CAFECHASKA_TEST_SQL_BRIDGE_TOKEN = 'test-secret';

        process.env.NODE_ENV = 'production';
        delete process.env.VERCEL;
        expect(() => getSql()).toThrow(/cannot activate in production/i);

        process.env.NODE_ENV = 'test';
        process.env.VERCEL = '1';
        expect(() => getSql()).toThrow(/cannot activate in production/i);
    });

    it('refuses non-loopback hosts even in non-production', () => {
        process.env.NODE_ENV = 'development';
        delete process.env.VERCEL;
        process.env.CAFECHASKA_TEST_SQL_BRIDGE_URL = 'https://evil.example.com/__sql';
        process.env.CAFECHASKA_TEST_SQL_BRIDGE_TOKEN = 'test-secret';
        expect(() => getSql()).toThrow(/loopback/i);
    });
});
