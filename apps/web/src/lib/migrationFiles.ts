import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function constantTimeTokenEqual(provided: unknown, expected: unknown): boolean {
    if (typeof provided !== 'string' || typeof expected !== 'string') return false;
    const trimmedExpected = expected.trim();
    const trimmedProvided = provided.trim();
    if (!trimmedExpected || !trimmedProvided) return false;

    const hashA = crypto.createHash('sha256').update(trimmedProvided).digest();
    const hashB = crypto.createHash('sha256').update(trimmedExpected).digest();
    return crypto.timingSafeEqual(hashA, hashB);
}

export function getMigrationFilenames({ includeFks = false, includeManual = false } = {}): string[] {
    const candidates = [
        path.join(process.cwd(), 'migrations'),
        path.join(process.cwd(), 'apps', 'web', 'migrations'),
    ];
    const dir = candidates.find((candidate) => fs.existsSync(candidate));
    if (!dir) return [];

    return fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.sql'))
        .sort()
        .filter((f) => includeFks || !f.includes('foreign_keys'))
        .filter((f) => includeManual || !f.includes('.manual.'));
}
