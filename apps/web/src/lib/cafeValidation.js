export const MAX_CAFE_NAME_LENGTH = 50;

export function sanitizeCafeName(raw) {
    if (typeof raw !== 'string') return '';
    return raw
        .replace(/[\u0000-\u001F\u007F<>]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

export function validateCafeName(raw) {
    const cleaned = sanitizeCafeName(raw);
    if (!cleaned) {
        return { valid: false, error: 'Cafe name cannot be empty' };
    }
    if (cleaned.length > MAX_CAFE_NAME_LENGTH) {
        return { valid: false, error: `Cafe name must be ${MAX_CAFE_NAME_LENGTH} characters or fewer` };
    }
    return { valid: true, name: cleaned };
}
