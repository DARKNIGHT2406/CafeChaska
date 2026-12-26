import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startE2eEnvironment } from './pglite-bridge-server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, '..');
const APP_PORT = Number(process.env.E2E_APP_PORT || 3100);
const loginUrl = `http://127.0.0.1:${APP_PORT}/login`;

async function waitForServer(url, timeoutMs = 120_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(url);
            if (res.ok) return;
        } catch {
            // keep polling until Next.js dev server is ready
        }
        await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
    const envHandle = await startE2eEnvironment();
    let exitCode = 1;

    try {
        await waitForServer(loginUrl);
        const pwBin = path.join(webRoot, 'node_modules', '@playwright', 'test', 'cli.js');
        const extraArgs = process.argv.slice(2);
        const pwChild = spawn(process.execPath, [pwBin, 'test', ...extraArgs], {
            cwd: webRoot,
            stdio: 'inherit',
            env: {
                ...process.env,
                E2E_MANAGED_SERVER: '1',
                E2E_APP_PORT: String(APP_PORT),
            },
        });

        exitCode = await new Promise((resolve) => {
            pwChild.on('exit', (code) => resolve(code ?? 1));
            pwChild.on('error', () => resolve(1));
        });
    } finally {
        await envHandle.shutdown();
    }

    if (process.platform === 'win32' && envHandle.nextPid) {
        try {
            execFileSync('taskkill', ['/pid', String(envHandle.nextPid), '/T', '/F'], {
                stdio: 'ignore',
            });
        } catch {
            // ignore
        }
    }

    process.exit(exitCode);
}

main().catch((err) => {
    console.error('E2E runner failed:', err);
    process.exit(1);
});
