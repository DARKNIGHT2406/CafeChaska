export default function manifest() {
    return {
        name: 'Cafe Chaska',
        short_name: 'CafeChaska',
        description: 'QR Table Ordering and Cafe Operations Platform',
        start_url: '/login',
        display: 'standalone',
        background_color: '#FDFBF7',
        theme_color: '#6F4E37',
        icons: [
            {
                src: '/globe.svg',
                sizes: 'any',
                type: 'image/svg+xml',
            },
        ],
    };
}
