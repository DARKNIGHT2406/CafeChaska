export const MAX_OCR_ITEMS = 150;
export const MAX_OCR_IMAGES = 5;
export const MAX_OCR_PDF_PAGES = 10;

const NON_VEG_PATTERN =
    /\b(chicken|eggs?|anda|ome?lette|mutton|lamb|fish|prawns?|shrimp|seafood|non[- ]?veg|meat|keema|kheema|bacon|pork|beef|ham|pepperoni|salami|tuna|crab)\b/i;
const EGGLESS_PATTERN = /\beggl?ess\b/i;

const KNOWN_CATEGORY_PATTERN =
    /^(beverages|drinks|hot beverages|cold beverages|coffee|tea|shakes|mocktails|smoothies|juices|starters|appetizers|chinese starters|tandoor|momos|burgers|sandwiches|wraps|rolls|pizza|pasta|maggi|noodles|rice|biryani|mains|main course|curries|breads|roti|naan|combos|platters|snacks|sides|fries|desserts|sweets|ice cream|cakes|bakery|breakfast|soups|salads|specials?)$/i;

const NOISE_LINE_PATTERN =
    /^(page\s*\d+|thank\s*you|visit\s*again|gstin|fssai|follow\s*us|instagram|facebook|www\.|http|@\w+|\+?\d[\d\s-]{7,}|menu|price\s*list|half\s*\/\s*full|h\s*\/\s*f)$/i;

export function clientCategoryPlaceholder(categoryName) {
    const cat = String(categoryName || '').toLowerCase();
    if (/(drink|beverage|tea|chai|coffee|shake|juice|mocktail|latte|soda|cooler)/.test(cat)) {
        return '/images/menu-placeholders/beverages.svg';
    }
    if (/(burger|sandwich|wrap|roll|sub|hotdog|slider|momo)/.test(cat)) {
        return '/images/menu-placeholders/burgers.svg';
    }
    if (/(pizza|pasta|italian|garlic bread)/.test(cat)) {
        return '/images/menu-placeholders/pizza.svg';
    }
    if (/(dessert|cake|sweet|pastry|brownie|waffle|ice\s*cream|bakery|cookie)/.test(cat)) {
        return '/images/menu-placeholders/desserts.svg';
    }
    return '/images/menu-placeholders/default.svg';
}

export function sanitizeOcrString(raw, maxLen) {
    return String(raw || '')
        .replace(/<[^>]*>/g, '')
        .replace(/[<>]/g, '')
        .replace(/[\u0000-\u001F\u007F]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

export function inferIsVeg(itemName, categoryName = '') {
    const combined = `${itemName} ${categoryName}`.replace(EGGLESS_PATTERN, 'eggless_safe');
    return !NON_VEG_PATTERN.test(combined);
}

function toTitleCaseCategory(raw) {
    const cleaned = sanitizeOcrString(raw, 60)
        .replace(/[:\-–—|_•*]+$/g, '')
        .replace(/^[:\-–—|_•*]+/g, '')
        .trim();
    if (!cleaned) return '';

    const lettersOnly = cleaned.replace(/[^a-zA-Z]/g, '');
    if (lettersOnly.length >= 2 && lettersOnly === lettersOnly.toUpperCase()) {
        return cleaned
            .toLowerCase()
            .replace(/\b([a-z])/g, (m) => m.toUpperCase());
    }
    return cleaned;
}

function isLikelyCategoryLine(line) {
    if (!line || /\d/.test(line)) return false;
    const stripped = line.replace(/[:\-–—|_•*]+$/g, '').trim();
    if (stripped.length < 2 || stripped.length > 55) return false;
    if (NOISE_LINE_PATTERN.test(stripped)) return false;

    const letters = stripped.replace(/[^a-zA-Z]/g, '');
    if (letters.length < 2) return false;

    // ALL CAPS headings (e.g., BEVERAGES, CHINESE STARTERS)
    if (letters === letters.toUpperCase()) return true;
    // Trailing colon heading (e.g., Starters:)
    if (/:$/.test(line.trim())) return true;
    // Known cafe category title
    if (KNOWN_CATEGORY_PATTERN.test(stripped)) return true;

    return false;
}

function parseValidPrice(raw) {
    const num = Number(String(raw || '').replace(/,/g, ''));
    if (!Number.isFinite(num) || num < 0 || num > 99999) return null;
    return Math.round(num * 100) / 100;
}

function cleanParsedItemName(raw) {
    return sanitizeOcrString(
        String(raw || '')
            .replace(/(?:₹|rs\.?|inr)\s*$/i, '')
            .replace(/[\s.\-–—:|•]+$/g, '')
            .replace(/\b(?:half|full|reg|regular|small|large)\s*$/i, ''),
        100
    );
}

function makeTempId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `${Date.now()}-${Math.random()}`;
}

export function parseMenuOcrText(rawText) {
    const lines = String(rawText || '')
        .replace(/[–—]/g, '-')
        .split(/\r?\n/)
        .map((line) => sanitizeOcrString(line, 220))
        .filter(Boolean);

    let currentCategory = 'Menu Items';
    const items = [];
    const categories = new Set();

    const pushItem = (name, price, explicitIsVeg) => {
        if (items.length >= MAX_OCR_ITEMS) return;
        const cleanName = sanitizeOcrString(name, 100);
        if (cleanName.length < 2) return;
        const isVeg = typeof explicitIsVeg === 'boolean' ? explicitIsVeg : inferIsVeg(cleanName, currentCategory);
        categories.add(currentCategory);
        items.push({
            tempId: makeTempId(),
            category: currentCategory,
            name: cleanName,
            price,
            isVeg,
            description: '',
            imageUrl: clientCategoryPlaceholder(currentCategory),
        });
    };

    for (const line of lines) {
        if (items.length >= MAX_OCR_ITEMS) break;
        if (NOISE_LINE_PATTERN.test(line)) continue;

        // 1. Check Half / Full dual-price patterns:
        //    e.g. "Veg Momos 70 / 130", "Paneer Tikka - ₹120 / ₹220", "Manchurian Half 80 Full 150"
        const dualNamedMatch = line.match(
            /^(.+?)\s+(?:[-–|]\s*)?(?:half|h)\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)\s*(?:\/-+|--+)?\s*(?:\/|\||&|,|\s+)\s*(?:full|f)\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)\s*(?:\/-+|--+)?$/i
        );
        if (dualNamedMatch) {
            const baseName = cleanParsedItemName(dualNamedMatch[1]);
            const p1 = parseValidPrice(dualNamedMatch[2]);
            const p2 = parseValidPrice(dualNamedMatch[3]);
            if (baseName && p1 !== null && p2 !== null) {
                pushItem(`${baseName} (Half)`, p1);
                pushItem(`${baseName} (Full)`, p2);
                continue;
            }
        }

        const dualSlashMatch = line.match(
            /^(.+?)\s*(?:[-–.|:]\s*)?(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)\s*(?:\/-+|--+)?\s*\/\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)\s*(?:\/-+|--+)?$/i
        );
        if (dualSlashMatch) {
            const baseName = cleanParsedItemName(dualSlashMatch[1]);
            const p1 = parseValidPrice(dualSlashMatch[2]);
            const p2 = parseValidPrice(dualSlashMatch[3]);
            if (baseName && p1 !== null && p2 !== null) {
                pushItem(`${baseName} (Half)`, p1);
                pushItem(`${baseName} (Full)`, p2);
                continue;
            }
        }

        // 2. Check single trailing price:
        //    e.g. "Cold Coffee 120", "Paneer Tikka - ₹180", "Masala Chai 40/-" (or OCR "40--")
        const singleMatch = line.match(
            /^(.+?)\s*(?:[-–.|:]+\s*|\s+)(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)\s*(?:\/-+|--+)?$/i
        );
        if (singleMatch) {
            const namePart = cleanParsedItemName(singleMatch[1]);
            const price = parseValidPrice(singleMatch[2]);
            // Guard against lines like "Shop No 12" or pure numbers
            if (namePart && /[a-zA-Z]{2,}/.test(namePart) && price !== null) {
                pushItem(namePart, price);
                continue;
            }
        }

        // 3. Otherwise detect category headings (ALL CAPS or section headers without prices)
        if (isLikelyCategoryLine(line)) {
            const nextCat = toTitleCaseCategory(line);
            if (nextCat) {
                currentCategory = nextCat;
            }
            continue;
        }

        // 4. Short lowercase/mixed-case line without digits after an item -> optional description
        if (items.length > 0 && !/\d/.test(line) && line.length >= 6 && line.length <= 120 && !items[items.length - 1].description) {
            const prev = items[items.length - 1];
            prev.description = sanitizeOcrString(line, 250);
        }
    }

    return {
        categories: Array.from(categories),
        items,
    };
}
