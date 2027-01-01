import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { createMockDbState, createMockSql, buildRealDbModuleExports } from './helpers/mockDb.js';
import { createInMemoryPostgres } from './helpers/pgliteAdapter.js';
import { splitSqlStatements } from '../scripts/migrate.mjs';
import { parseResetCliArgs, runResetDefaultPasswords, validateOutFilePath } from '../scripts/reset-default-passwords.mjs';

let dbState;
let mockSql;

vi.mock('@/lib/db', () => buildRealDbModuleExports(() => mockSql));

const { POST: registerCafe } = await import('@/app/api/auth/register/route.js');

describe('2.1 Default password prevention', () => {
    beforeEach(() => {
        dbState = createMockDbState();
        mockSql = createMockSql(dbState);
    });

    it('rejects cafe registration if password equals or contains the cafe slug', async () => {
        const resExact = await registerCafe(
            new Request('http://localhost:3000/api/auth/register', {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-registration-secret': process.env.REGISTRATION_SECRET,
                    'x-forwarded-for': '203.0.113.50',
                },
                body: JSON.stringify({
                    name: 'Test Cafe',
                    slug: 'CAFE-LONG-SLUG',
                    password: 'CAFE-LONG-SLUG',
                }),
            })
        );
        expect(resExact.status).toBe(400);
        expect(dbState.cafes).toHaveLength(0);

        const resCaseInsensitive = await registerCafe(
            new Request('http://localhost:3000/api/auth/register', {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-registration-secret': process.env.REGISTRATION_SECRET,
                    'x-forwarded-for': '203.0.113.51',
                },
                body: JSON.stringify({
                    name: 'Test Cafe',
                    slug: 'CAFE099',
                    password: 'my-cafe099-passphrase',
                }),
            })
        );
        expect(resCaseInsensitive.status).toBe(400);
        expect(dbState.cafes).toHaveLength(0);
    });

    it('reset-default-passwords atomically rotates both cafes and cafe_users (owner only), handles missing owner rows, and redacts stdout by default', async () => {
        const { pg, sql } = await createInMemoryPostgres();
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-reset-test-'));
        const outFile = path.join(tmpDir, 'resets.ndjson');
        try {
            const migrationsDir = path.resolve(process.cwd(), 'migrations');
            for (const f of ['001_schema_and_indexes.sql', '003_cafe_users_and_roles.sql', '010_superadmin_temp_password.sql']) {
                for (const stmt of splitSqlStatements(fs.readFileSync(path.join(migrationsDir, f), 'utf8'))) {
                    await sql.query(stmt);
                }
            }

            const defaultCafe1Hash = bcrypt.hashSync('DEFCAFE1', 4);
            const strongCafe2Hash = bcrypt.hashSync('AlreadyStrongPassphrase99!', 4);
            const defaultCafe2OwnerHash = bcrypt.hashSync('DEFCAFE2', 4);
            const legacyNoUserHash = bcrypt.hashSync('LEGACY01', 4);
            const healthyCafeHash = bcrypt.hashSync('HealthyPassphrase123!', 4);
            const staffSameSlugHash = bcrypt.hashSync('DEFCAFE3', 4);

            // 1. Default password in BOTH cafes + owner cafe_users
            await sql`INSERT INTO cafes (id, slug, name, password, token_version) VALUES ('c1', 'DEFCAFE1', 'Default One', ${defaultCafe1Hash}, 1)`;
            await sql`INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, must_change_password, token_version) VALUES ('u1', 'DEFCAFE1', 'Owner 1', 'owner', ${defaultCafe1Hash}, 'owner', false, 1)`;

            // 2. Strong cafes.password, BUT owner cafe_users.password_hash still matches slug!
            await sql`INSERT INTO cafes (id, slug, name, password, token_version) VALUES ('c2', 'DEFCAFE2', 'Default Owner Two', ${strongCafe2Hash}, 3)`;
            await sql`INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, must_change_password, token_version) VALUES ('u2', 'DEFCAFE2', 'Owner 2', 'owner', ${defaultCafe2OwnerHash}, 'owner', false, 3)`;

            // 3. Legacy cafe WITHOUT any cafe_users row
            await sql`INSERT INTO cafes (id, slug, name, password, token_version) VALUES ('c3', 'LEGACY01', 'Legacy Zero', ${legacyNoUserHash}, 2)`;

            // 4. Healthy cafe where only a non-owner staff happens to have slug password (owner is safe -> should NOT reset owner/cafe)
            await sql`INSERT INTO cafes (id, slug, name, password, token_version) VALUES ('c4', 'DEFCAFE3', 'Healthy Four', ${healthyCafeHash}, 1)`;
            await sql`INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, must_change_password, token_version) VALUES ('u4', 'DEFCAFE3', 'Owner 4', 'owner', ${healthyCafeHash}, 'owner', false, 1)`;
            await sql`INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, must_change_password, token_version) VALUES ('u4-staff', 'DEFCAFE3', 'Staff 4', 'staff1', ${staffSameSlugHash}, 'staff', false, 1)`;

            const logs = [];
            const tables = [];
            const testLogger = {
                log: (msg) => logs.push(String(msg)),
                table: (rows) => tables.push(rows),
            };

            // CLI safety checks: refuse repo path & refuse non-dry-run without --out-file or --print-passwords
            expect(() => validateOutFilePath(path.join(process.cwd(), 'secrets.ndjson'), path.resolve(process.cwd(), '../..'))).toThrow(/inside the repository/i);
            expect(() => parseResetCliArgs(['node', 'reset-default-passwords.mjs'])).toThrow(/--out-file|--print-passwords/i);
            expect(parseResetCliArgs(['node', 'reset-default-passwords.mjs', '--dry-run']).dryRun).toBe(true);

            // Default execution with --out-file writes passwords ONLY to outFile, NOT stdout
            const res = await runResetDefaultPasswords({ sql, dryRun: false, outFile, printPasswords: false, logger: testLogger });
            expect(res.resetCount).toBe(3);

            const writtenLines = fs.readFileSync(outFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
            expect(writtenLines).toHaveLength(3);
            const joinedStdout = `${logs.join('\n')}\n${JSON.stringify(tables)}`;
            for (const entry of writtenLines) {
                expect(joinedStdout).not.toContain(entry.newPassword);
            }

            // Verify DEFCAFE1, DEFCAFE2 rotated in BOTH tables & DEFCAFE3 untouched
            const [c1] = await sql`SELECT password, token_version FROM cafes WHERE slug = 'DEFCAFE1'`;
            const [u1] = await sql`SELECT password_hash, token_version, must_change_password FROM cafe_users WHERE id = 'u1'`;
            const entry1 = writtenLines.find((e) => e.slug === 'DEFCAFE1');
            expect(bcrypt.compareSync(entry1.newPassword, c1.password)).toBe(true);
            expect(bcrypt.compareSync(entry1.newPassword, u1.password_hash)).toBe(true);
            expect(c1.token_version).toBe(2);
            expect(u1.token_version).toBe(2);
            expect(u1.must_change_password).toBe(true);

            const [c2] = await sql`SELECT password, token_version FROM cafes WHERE slug = 'DEFCAFE2'`;
            const [u2] = await sql`SELECT password_hash, token_version, must_change_password FROM cafe_users WHERE id = 'u2'`;
            const entry2 = writtenLines.find((e) => e.slug === 'DEFCAFE2');
            expect(bcrypt.compareSync(entry2.newPassword, c2.password)).toBe(true);
            expect(bcrypt.compareSync(entry2.newPassword, u2.password_hash)).toBe(true);
            expect(c2.token_version).toBe(4);
            expect(u2.token_version).toBe(4);
            expect(u2.must_change_password).toBe(true);

            const [c3] = await sql`SELECT password, token_version FROM cafes WHERE slug = 'LEGACY01'`;
            const entry3 = writtenLines.find((e) => e.slug === 'LEGACY01');
            expect(bcrypt.compareSync(entry3.newPassword, c3.password)).toBe(true);
            expect(c3.token_version).toBe(3);

            const [c4] = await sql`SELECT password, token_version FROM cafes WHERE slug = 'DEFCAFE3'`;
            expect(bcrypt.compareSync('HealthyPassphrase123!', c4.password)).toBe(true);
            expect(c4.token_version).toBe(1);

            // Explicit --print-passwords prints newly rotated password if a new default cafe is added
            const def4Hash = bcrypt.hashSync('DEFCAFE4', 4);
            await sql`INSERT INTO cafes (id, slug, name, password, token_version) VALUES ('c5', 'DEFCAFE4', 'Print Test', ${def4Hash}, 1)`;
            const logsPrint = [];
            const resPrint = await runResetDefaultPasswords({
                sql,
                dryRun: false,
                printPasswords: true,
                logger: { log: (m) => logsPrint.push(String(m)), table: () => {} },
            });
            expect(resPrint.resetCount).toBe(1);
            expect(logsPrint.join('\n')).toContain(resPrint.results[0].newPassword);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
            await pg.close();
        }
    }, 30000);
});
