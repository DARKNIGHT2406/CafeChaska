function resolveSiteOrigin() {
    const raw = process.env.NEXT_PUBLIC_SITE_URL || process.env.FRONTEND_URL || 'https://cafechaska.vercel.app';
    try {
        return new URL(raw).origin;
    } catch {
        return 'https://cafechaska.vercel.app';
    }
}

export default function robots() {
    const origin = resolveSiteOrigin();
    return {
        rules: [
            {
                userAgent: '*',
                allow: '/',
                disallow: ['/superadmin/', '/scan/', '/api/', '/dashboard'],
            },
        ],
        sitemap: `${origin}/sitemap.xml`,
    };
}
