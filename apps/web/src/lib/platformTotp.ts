import crypto from 'node:crypto';
import { generateSecret, generateURI, verifySync } from 'otplib';
import QRCode from 'qrcode';

const BACKUP_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const BACKUP_CODE_LENGTH = 10;
const TOTP_PERIOD_SECONDS = 30;
const TOTP_EPOCH_TOLERANCE_SECONDS = 30;
const AES_ALGO = 'aes-256-gcm';
const ENVELOPE_PREFIX = 'v1';

export class TotpConfigError extends Error {
    constructor(message = 'TOTP_ENCRYPTION_KEY is missing or invalid (32-byte key required)') {
        super(message);
        this.name = 'TotpConfigError';
    }
}

export class TotpDecryptError extends Error {
    constructor(message = 'Failed to decrypt stored TOTP secret') {
        super(message);
        this.name = 'TotpDecryptError';
    }
}

/**
 * Parses `TOTP_ENCRYPTION_KEY` from the environment as a 32-byte key
 * (64 hex characters or base64 encoding 32 bytes). Fails closed if missing or malformed.
 */
export function getTotpEncryptionKey(): Buffer {
    const raw = String(process.env.TOTP_ENCRYPTION_KEY || '').trim();
    if (!raw) {
        throw new TotpConfigError('TOTP_ENCRYPTION_KEY is not configured');
    }

    let key: Buffer;
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
        key = Buffer.from(raw, 'hex');
    } else {
        key = Buffer.from(raw, 'base64');
    }

    if (key.length !== 32) {
        throw new TotpConfigError('TOTP_ENCRYPTION_KEY must decode to exactly 32 bytes');
    }

    return key;
}

export function isTotpEncryptionConfigured(): boolean {
    try {
        getTotpEncryptionKey();
        return true;
    } catch {
        return false;
    }
}

export function encryptTotpSecret(plaintextSecret: string): string {
    const secret = String(plaintextSecret || '').trim();
    if (!secret) {
        throw new Error('Cannot encrypt an empty TOTP secret');
    }
    const key = getTotpEncryptionKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(AES_ALGO, key, iv);
    const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${ENVELOPE_PREFIX}:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
}

export function decryptTotpSecret(payload: string): string {
    const key = getTotpEncryptionKey();
    const parts = String(payload || '').trim().split(':');
    if (parts.length !== 4 || parts[0] !== ENVELOPE_PREFIX) {
        throw new TotpDecryptError('Malformed encrypted TOTP secret payload');
    }

    try {
        const iv = Buffer.from(parts[1], 'base64');
        const tag = Buffer.from(parts[2], 'base64');
        const ciphertext = Buffer.from(parts[3], 'base64');
        if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) {
            throw new TotpDecryptError('Invalid encrypted TOTP envelope lengths');
        }
        const decipher = crypto.createDecipheriv(AES_ALGO, key, iv);
        decipher.setAuthTag(tag);
        const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
        if (!plaintext) {
            throw new TotpDecryptError('Decrypted TOTP secret is empty');
        }
        return plaintext;
    } catch (err) {
        if (err instanceof TotpDecryptError) throw err;
        throw new TotpDecryptError('Failed to authenticate or decrypt TOTP secret');
    }
}

export async function generateTotpSetup({
    email,
    issuer = 'CafeChaska Super-Admin',
}: {
    email: string;
    issuer?: string;
}): Promise<{ secret: string; otpauthUri: string; qrDataUrl: string }> {
    const secret = generateSecret({ length: 20 });
    const otpauthUri = generateURI({
        issuer,
        label: email,
        secret,
        digits: 6,
        period: TOTP_PERIOD_SECONDS,
        algorithm: 'sha1',
    });
    const qrDataUrl = await QRCode.toDataURL(otpauthUri, {
        width: 240,
        margin: 2,
    });
    return { secret, otpauthUri, qrDataUrl };
}

export function normalizeTotpCode(rawCode: string): string {
    return String(rawCode || '').replace(/[\s-]+/g, '').trim();
}

export function verifyTotpCode({
    secret,
    code,
    lastUsedStep = null,
    epochSeconds,
}: {
    secret: string;
    code: string;
    lastUsedStep?: number | string | null;
    epochSeconds?: number;
}): { valid: boolean; timeStep?: number; reason?: 'format' | 'invalid' | 'replayed' } {
    const normalized = normalizeTotpCode(code);
    if (!/^\d{6}$/.test(normalized)) {
        return { valid: false, reason: 'format' };
    }

    const nowSec = typeof epochSeconds === 'number' ? epochSeconds : Math.floor(Date.now() / 1000);
    const maxAllowedStep = Math.floor((nowSec + TOTP_EPOCH_TOLERANCE_SECONDS) / TOTP_PERIOD_SECONDS);

    let parsedLastStep: number | null = null;
    if (lastUsedStep !== null && lastUsedStep !== undefined && String(lastUsedStep).trim() !== '') {
        const n = Number(lastUsedStep);
        if (Number.isInteger(n) && n >= 0) {
            parsedLastStep = n;
        }
    }

    if (parsedLastStep !== null && parsedLastStep > maxAllowedStep) {
        return { valid: false, reason: 'replayed' };
    }

    const result = verifySync({
        secret,
        token: normalized,
        period: TOTP_PERIOD_SECONDS,
        digits: 6,
        algorithm: 'sha1',
        epoch: nowSec,
        epochTolerance: TOTP_EPOCH_TOLERANCE_SECONDS,
        ...(parsedLastStep !== null ? { afterTimeStep: parsedLastStep } : {}),
    });

    if (!result?.valid || !('timeStep' in result) || typeof result.timeStep !== 'number') {
        return { valid: false, reason: 'invalid' };
    }

    if (parsedLastStep !== null && result.timeStep <= parsedLastStep) {
        return { valid: false, reason: 'replayed' };
    }

    return { valid: true, timeStep: result.timeStep };
}

export function normalizeBackupCode(rawCode: string): string {
    return String(rawCode || '')
        .toUpperCase()
        .replace(/[\s-]+/g, '')
        .trim();
}

export function isBackupCodeFormat(rawCode: string): boolean {
    const normalized = normalizeBackupCode(rawCode);
    return /^[A-Z2-9]{10}$/.test(normalized);
}

export function hashBackupCode(adminId: string, rawCode: string): string {
    const normalized = normalizeBackupCode(rawCode);
    if (!adminId || !normalized) {
        throw new Error('adminId and backup code are required for hashing');
    }
    return crypto.createHash('sha256').update(`${adminId}:${normalized}`).digest('hex');
}

export function generateBackupCodes(
    adminId: string,
    count = 10
): { plaintextCodes: string[]; hashedCodes: string[] } {
    const plaintextCodes: string[] = [];
    const hashedCodes: string[] = [];

    for (let i = 0; i < count; i++) {
        let raw = '';
        for (let c = 0; c < BACKUP_CODE_LENGTH; c++) {
            raw += BACKUP_CODE_ALPHABET[crypto.randomInt(0, BACKUP_CODE_ALPHABET.length)];
        }
        const formatted = `${raw.slice(0, 5)}-${raw.slice(5)}`;
        plaintextCodes.push(formatted);
        hashedCodes.push(hashBackupCode(adminId, formatted));
    }

    return { plaintextCodes, hashedCodes };
}
