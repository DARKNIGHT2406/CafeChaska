const jwt = require('jsonwebtoken');

function extractToken(req) {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
        return authHeader.slice(7).trim();
    }

    const cookieHeader = req.headers.cookie;
    if (cookieHeader) {
        const pairs = cookieHeader.split(';');
        for (const pair of pairs) {
            const idx = pair.indexOf('=');
            if (idx === -1) continue;
            const key = pair.slice(0, idx).trim();
            if (key === 'token') {
                return decodeURIComponent(pair.slice(idx + 1).trim());
            }
        }
    }

    return null;
}

/**
 * Verifies the JWT and enforces multi-tenant isolation against :cafeId.
 */
function requireCafeAdmin(req, res, next) {
    const token = extractToken(req);
    if (!token) {
        return res.status(401).json({ message: 'Authentication required' });
    }

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET || 'supersecret');
        const cafe = decoded && decoded.cafe;
        if (!cafe || !cafe.slug) {
            return res.status(401).json({ message: 'Invalid auth token' });
        }

        if (req.params.cafeId && cafe.slug !== req.params.cafeId) {
            return res.status(403).json({ message: 'Forbidden: cross-cafe access denied' });
        }

        req.cafe = cafe;
        next();
    } catch (err) {
        return res.status(401).json({ message: 'Invalid or expired token' });
    }
}

module.exports = { requireCafeAdmin, extractToken };
