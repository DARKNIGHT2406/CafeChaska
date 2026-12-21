import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import bcrypt from 'bcryptjs';
import { splitSqlStatements } from '../scripts/migrate.mjs';
import { E2E_FIXTURES } from './fixtures.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, '..');

const BRIDGE_PORT = Number(process.env.E2E_BRIDGE_PORT || 4399);
const APP_PORT = Number(process.env.E2E_APP_PORT || 3100);
const BRIDGE_TOKEN = process.env.CAFECHASKA_TEST_SQL_BRIDGE_TOKEN || 'e2e-test-bridge-secret';
const JWT_SECRET = process.env.JWT_SECRET || 'e2e-test-jwt-secret-at-least-32-chars';

async function initAndSeedDatabase() {
    const pg = new PGlite();
    const migrationsDir = path.join(webRoot, 'migrations');
    const migrationFiles = fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql') && !f.includes('foreign_keys'))
        .sort();

    for (const file of migrationFiles) {
        const sqlText = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
        for (const stmt of splitSqlStatements(sqlText)) {
            await pg.exec(stmt);
        }
    }

    const ownerHash = await bcrypt.hash(E2E_FIXTURES.ownerPassword, 6);
    const staffTempHash = await bcrypt.hash(E2E_FIXTURES.staffTempPassword, 6);
    const staffActiveHash = await bcrypt.hash(E2E_FIXTURES.staffActivePassword, 6);

    await pg.query(
        `INSERT INTO cafes (
            id, slug, name, password, upi_id, upi_payee_name,
            order_code_enabled, gst_enabled, token_version
        ) VALUES ($1, $2, $3, $4, $5, $6, false, false, 1)`,
        [
            'cafe-e2e-1',
            E2E_FIXTURES.cafeSlug,
            E2E_FIXTURES.cafeName,
            ownerHash,
            'cafechaska@okaxis',
            E2E_FIXTURES.cafeName,
        ]
    );

    await pg.query(
        `INSERT INTO subscriptions (id, cafe_slug, plan_code, status)
         VALUES ($1, $2, 'pro', 'active')`,
        ['sub-e2e-1', E2E_FIXTURES.cafeSlug]
    );

    await pg.query(
        `INSERT INTO cafe_users (
            id, cafe_id, name, username, email, email_verified_at,
            password_hash, role, is_active, must_change_password,
            email_verification_required, token_version
        ) VALUES
         ($1, $2, 'E2E Owner', 'owner', 'owner@e2e.local', NOW(), $3, 'owner', true, false, false, 1),
         ($4, $2, 'Temp Staff', $5, NULL, NULL, $6, 'staff', true, true, false, 1),
         ($7, $2, 'Active Staff', $8, NULL, NULL, $9, 'staff', true, false, false, 1)`,
        [
            `owner-${E2E_FIXTURES.cafeSlug}`,
            E2E_FIXTURES.cafeSlug,
            ownerHash,
            `staff-temp-${E2E_FIXTURES.cafeSlug}`,
            E2E_FIXTURES.staffTempUsername,
            staffTempHash,
            `staff-active-${E2E_FIXTURES.cafeSlug}`,
            E2E_FIXTURES.staffActiveUsername,
            staffActiveHash,
        ]
    );

    await pg.query(
        `INSERT INTO categories (id, cafe_id, name) VALUES ($1, $2, 'Coffee')`,
        ['cat-e2e-1', E2E_FIXTURES.cafeSlug]
    );

    await pg.query(
        `INSERT INTO menu_items (
            id, cafe_id, category_id, name, price, description,
            is_available, is_veg, images, ingredients
        ) VALUES ($1, $2, $3, $4, $5, 'Chilled signature blend', true, true, '[]', '[]')`,
        [
            'item-e2e-1',
            E2E_FIXTURES.cafeSlug,
            'cat-e2e-1',
            E2E_FIXTURES.itemName,
            E2E_FIXTURES.itemPrice,
        ]
    );

    await pg.query(
        `INSERT INTO cafe_tables (id, cafe_id, table_number) VALUES ($1, $2, 'T1')`,
        [E2E_FIXTURES.tableId, E2E_FIXTURES.cafeSlug]
    );

    // Suspended cafe fixture (billing suspended must block new customer orders)
    await pg.query(
        `INSERT INTO cafes (id, slug, name, password, order_code_enabled, token_version)
         VALUES ($1, $2, 'Suspended Cafe', $3, false, 1)`,
        ['cafe-susp-1', E2E_FIXTURES.suspendedSlug, ownerHash]
    );
    await pg.query(
        `INSERT INTO subscriptions (id, cafe_slug, plan_code, status)
         VALUES ($1, $2, 'starter', 'suspended')`,
        ['sub-e2e-susp', E2E_FIXTURES.suspendedSlug]
    );
    await pg.query(
        `INSERT INTO categories (id, cafe_id, name) VALUES ($1, $2, 'Tea')`,
        ['cat-susp-1', E2E_FIXTURES.suspendedSlug]
    );
    await pg.query(
        `INSERT INTO menu_items (
            id, cafe_id, category_id, name, price, description,
            is_available, is_veg, images, ingredients
        ) VALUES ($1, $2, $3, $4, 40, 'Classic spiced chai', true, true, '[]', '[]')`,
        ['item-susp-1', E2E_FIXTURES.suspendedSlug, 'cat-susp-1', E2E_FIXTURES.suspendedItemName]
    );
    await pg.query(
        `INSERT INTO cafe_tables (id, cafe_id, table_number) VALUES ($1, $2, 'T1')`,
        [E2E_FIXTURES.suspendedTableId, E2E_FIXTURES.suspendedSlug]
    );

    return pg;
}

export async function startE2eEnvironment() {
    const pg = await initAndSeedDatabase();

    let queue = Promise.resolve();
    const enqueue = (fn) => {
        const next = queue.then(fn, fn);
        queue = next.catch(() => {});
        return next;
    };

    const server = http.createServer(async (req, res) => {
        if (req.url !== '/__sql' || req.method !== 'POST') {
            res.writeHead(404);
            res.end();
            return;
        }
        if (req.headers['x-test-bridge-token'] !== BRIDGE_TOKEN) {
            res.writeHead(401);
            res.end();
            return;
        }

        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        let payload;
        try {
            payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Invalid JSON' }));
            return;
        }

        try {
            if (payload.mode === 'transaction' && Array.isArray(payload.queries)) {
                const results = await enqueue(async () =>
                    pg.transaction(async (tx) => {
                        const out = [];
                        for (const q of payload.queries) {
                            const r = await tx.query(q.text, q.params || []);
                            out.push(r.rows || []);
                        }
                        return out;
                    })
                );
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ results }));
                return;
            }

            const result = await enqueue(() => pg.query(payload.text, payload.params || []));
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ rows: result.rows || [] }));
        } catch (err) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(
                JSON.stringify({
                    message: err?.message || 'Query error',
                    error: err?.message || 'Query error',
                    code: err?.code,
                    detail: err?.detail,
                    constraint: err?.constraint,
                })
            );
        }
    });

    await new Promise((resolve) => server.listen(BRIDGE_PORT, '127.0.0.1', resolve));

    const nextBin = path.join(webRoot, 'node_modules', 'next', 'dist', 'bin', 'next');
    const appOrigin = `http://127.0.0.1:${APP_PORT}`;
    const child = spawn(
        process.execPath,
        [nextBin, 'dev', '--hostname', '127.0.0.1', '--port', String(APP_PORT)],
        {
            cwd: webRoot,
            stdio: ['ignore', 'ignore', 'ignore'],
            env: {
                ...process.env,
                NODE_ENV: 'development',
                DATABASE_URL: 'postgresql://dummy:dummy@127.0.0.1:5432/cafechaska_e2e',
                POSTGRES_URL: 'postgresql://dummy:dummy@127.0.0.1:5432/cafechaska_e2e',
                JWT_SECRET,
                FRONTEND_URL: appOrigin,
                NEXT_PUBLIC_SITE_URL: appOrigin,
                BILLING_ENABLED: 'true',
                SIGNUP_ENABLED: 'false',
                MENU_CACHE_SECONDS: '30',
                CAFECHASKA_TEST_SQL_BRIDGE_URL: `http://127.0.0.1:${BRIDGE_PORT}/__sql`,
                CAFECHASKA_TEST_SQL_BRIDGE_TOKEN: BRIDGE_TOKEN,
            },
        }
    );

    let shuttingDown = false;
    const shutdown = async () => {
        if (shuttingDown) return;
        shuttingDown = true;
        if (child.pid) {
            if (process.platform === 'win32') {
                try {
                    execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
                        stdio: 'ignore',
                    });
                } catch {
                    // ignore
                }
            } else {
                try {
                    child.kill('SIGKILL');
                } catch {
                    // ignore
                }
            }
        }
        try {
            server.closeAllConnections?.();
            await new Promise((resolve) => server.close(() => resolve()));
        } catch {
            // ignore
        }
        try {
            await pg.close?.();
        } catch {
            // ignore
        }
    };

    return {
        nextPid: child.pid,
        child,
        server,
        pg,
        shutdown,
    };
}

async function main() {
    const handle = await startE2eEnvironment();
    const onSignal = async () => {
        await handle.shutdown();
        process.exit(0);
    };

    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    process.on('SIGHUP', onSignal);
    process.stdin.on('close', onSignal);
    handle.child.on('exit', async (code) => {
        await handle.shutdown();
        process.exit(code ?? 0);
    });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((err) => {
        console.error('E2E bridge server failed:', err);
        process.exit(1);
    });
}
