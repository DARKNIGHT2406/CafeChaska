import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import Sidebar from '@/components/Sidebar';
import { CafeProvider } from '@/context/CafeContext';
import { getCafeBySlug } from '@/lib/cafeSettings';
import { ensureSchema, getSql } from '@/lib/db';
import { getTokenVersionFromPayload, verifyJwtToken } from '@/lib/serverAuth';

async function loadAuthenticatedCafe(cafeSlug) {
    try {
        const cookieStore = await cookies();
        const token = cookieStore.get('token')?.value;
        if (!token) return null;

        const decoded = verifyJwtToken(token);
        const tokenVersion = getTokenVersionFromPayload(decoded);
        if (decoded?.cafe?.slug !== cafeSlug || tokenVersion === null) return null;

        await ensureSchema();
        const sql = getSql();
        const rows = await sql`
            SELECT COALESCE(token_version, 1) AS token_version
            FROM cafes
            WHERE slug = ${cafeSlug}
            LIMIT 1
        `;
        if (rows.length === 0 || Number(rows[0].token_version) !== tokenVersion) {
            return null;
        }

        return await getCafeBySlug(cafeSlug);
    } catch {
        return null;
    }
}

export async function generateMetadata({ params }) {
    const { cafe_slug } = await params;
    const cafe = await loadAuthenticatedCafe(cafe_slug);
    const displayName = cafe?.name || cafe_slug;
    return {
        title: {
            default: `${displayName} | Dashboard`,
            template: `${displayName} | %s`,
        },
    };
}

export default async function CafeLayout({ children, params }) {
    const { cafe_slug } = await params;
    const initialCafe = await loadAuthenticatedCafe(cafe_slug);
    if (!initialCafe) {
        redirect('/login');
    }

    return (
        <CafeProvider cafeSlug={cafe_slug} initialCafe={initialCafe}>
            <div className="bg-cream min-h-screen font-sans overflow-x-hidden">
                <Sidebar cafeSlug={cafe_slug} />
                <main className="min-w-0 md:ml-64 p-4 pt-20 md:p-8 animate-in fade-in duration-500">
                    {children}
                </main>
            </div>
        </CafeProvider>
    );
}
