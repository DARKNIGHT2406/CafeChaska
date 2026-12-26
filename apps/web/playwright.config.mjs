import { defineConfig, devices } from '@playwright/test';

const appPort = Number(process.env.E2E_APP_PORT || 3100);
const baseURL = `http://127.0.0.1:${appPort}`;

export default defineConfig({
    testDir: './e2e',
    testMatch: '**/*.spec.mjs',
    fullyParallel: false,
    workers: 1,
    timeout: 90_000,
    expect: {
        timeout: 15_000,
    },
    retries: process.env.CI ? 1 : 0,
    reporter: [['list'], ['html', { open: 'never' }]],
    use: {
        baseURL,
        trace: 'on-first-retry',
        screenshot: 'only-on-failure',
        ...devices['Desktop Chrome'],
    },
    ...(process.env.E2E_MANAGED_SERVER === '1'
        ? {}
        : {
              webServer: {
                  command: 'node e2e/pglite-bridge-server.mjs',
                  url: `${baseURL}/login`,
                  reuseExistingServer: false,
                  timeout: 120_000,
              },
          }),
});
