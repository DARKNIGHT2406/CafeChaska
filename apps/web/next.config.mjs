/** @type {import('next').NextConfig} */
const nextConfig = {
    images: {
        remotePatterns: [
            {
                protocol: 'https',
                hostname: '**',
            },
            {
                protocol: 'http',
                hostname: '**',
            },
        ],
    },
    async rewrites() {
        const EXTERNAL_API_URL = process.env.EXTERNAL_API_URL;
        if (!EXTERNAL_API_URL) return [];
        return [
            {
                source: '/api/:path*',
                destination: `${EXTERNAL_API_URL}/api/:path*`,
            },
            {
                source: '/uploads/:path*',
                destination: `${EXTERNAL_API_URL}/uploads/:path*`,
            },
        ];
    },
    async redirects() {
        return [
            {
                source: '/',
                destination: '/login',
                permanent: true,
            },
        ];
    },
};

export default nextConfig;
