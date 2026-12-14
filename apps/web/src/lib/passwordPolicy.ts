export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_BCRYPT_BYTES = 72;

const COMMON_PASSWORDS = new Set([
    '123456789012',
    '1234567890123',
    '123456789000',
    '000000000000',
    '111111111111',
    'password1234',
    'password12345',
    'password123456',
    'passw0rd1234',
    'p@ssword1234',
    'qwerty123456',
    'qwertyuiop12',
    'letmein12345',
    'welcome12345',
    'admin1234567',
    'administrator',
    'iloveyou1234',
    'changeme1234',
    'default12345',
    'cafechaska12',
    'cafechaska123',
    'correcthorsebatterystaple',
    'let me in now',
    'trustno11234',
    'abc123456789',
    'zaq12wsxcde3',
    '1q2w3e4r5t6y',
]);

export interface PasswordContext {
    currentPassword?: string;
    cafeSlug?: string;
    cafeName?: string;
}

export type PasswordValidationResult =
    | { valid: true }
    | { valid: false; reason: string; error: string };

export function getUtf8ByteLength(value: unknown): number {
    if (typeof value !== 'string') return 0;
    return new TextEncoder().encode(value).length;
}

/**
 * Validates a new password against OWASP / NIST 800-63B guidance and bcrypt's 72-byte limit.
 * Intentionally allows spaces and passphrases with no forced composition rules.
 */
export function validateNewPassword(
    newPassword: unknown,
    { currentPassword, cafeSlug, cafeName }: PasswordContext = {}
): PasswordValidationResult {
    if (typeof newPassword !== 'string' || newPassword.length === 0) {
        return { valid: false, reason: 'missing_new_password', error: 'New password is required' };
    }

    if (newPassword.length < MIN_PASSWORD_LENGTH) {
        return {
            valid: false,
            reason: 'too_short',
            error: `New password must be at least ${MIN_PASSWORD_LENGTH} characters`,
        };
    }

    const byteLen = getUtf8ByteLength(newPassword);
    if (byteLen > MAX_PASSWORD_BCRYPT_BYTES) {
        return {
            valid: false,
            reason: 'exceeds_72_bytes',
            error: `New password must not exceed ${MAX_PASSWORD_BCRYPT_BYTES} UTF-8 bytes`,
        };
    }

    if (currentPassword && newPassword === currentPassword) {
        return {
            valid: false,
            reason: 'same_as_current',
            error: 'New password must be different from your current password',
        };
    }

    const normalized = newPassword.trim().toLowerCase();
    const compact = normalized.replace(/\s+/g, '');

    if (/^(.)\1+$/.test(compact) || COMMON_PASSWORDS.has(normalized) || COMMON_PASSWORDS.has(compact)) {
        return {
            valid: false,
            reason: 'common_password',
            error: 'Choose a stronger password that is not commonly used or repeated',
        };
    }

    const slugNorm = typeof cafeSlug === 'string' ? cafeSlug.trim().toLowerCase() : '';
    if (slugNorm && (normalized === slugNorm || compact === slugNorm || normalized.includes(slugNorm))) {
        return {
            valid: false,
            reason: 'matches_cafe_id',
            error: 'New password must not contain your Cafe ID',
        };
    }

    const nameNorm = typeof cafeName === 'string' ? cafeName.trim().toLowerCase() : '';
    const nameCompact = nameNorm.replace(/\s+/g, '');
    if (
        nameNorm.length >= 3 &&
        (normalized === nameNorm || compact === nameCompact || normalized.includes(nameNorm))
    ) {
        return {
            valid: false,
            reason: 'matches_cafe_name',
            error: 'New password must not contain your cafe name',
        };
    }

    return { valid: true };
}
