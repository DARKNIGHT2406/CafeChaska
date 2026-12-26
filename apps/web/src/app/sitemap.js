function resolveSiteOrigin() {
    const raw = process.env.NEXT_PUBLIC_SITE_URL || process.env.FRONTEND_URL || 'https://cafechaska.vercel.app';
    try {
        return new URL(raw).origin;
    } catch {
        return 'https://cafechaska.vercel.app';
    }
}

export default function sitemap() {
    const origin = resolveSiteOrigin();
    const publicPaths = ['/', '/login', '/signup', '/contact', '/privacy', '/terms', '/refund-policy'];

    return publicPaths.map((routePath) => ({
        url: `${origin}${routePath}`,
        changeFrequency: 'monthly',
        priority: routePath === '/' ? 1.0 : routePath === '/login' || routePath === '/signup' ? 0.8 : 0.4,
    }));
}
