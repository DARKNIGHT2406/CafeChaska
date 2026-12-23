import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
    resolve: {
        alias: {
            '@': path.resolve(__dirname, 'src'),
        },
    },
    test: {
        environment: 'node',
        globals: false,
        exclude: ['**/node_modules/**', '**/e2e/**'],
        setupFiles: ['./tests/setup.mjs'],
        env: {
            DATABASE_URL: 'postgresql://dummy:dummy@localhost:5432/cafechaska_test',
            POSTGRES_URL: 'postgresql://dummy:dummy@localhost:5432/cafechaska_test',
            JWT_SECRET: 'vitest-dummy-jwt-secret-at-least-32-chars',
            FRONTEND_URL: 'http://localhost:3000',
            REGISTRATION_SECRET: 'vitest-registration-secret',
        },
    },
});
