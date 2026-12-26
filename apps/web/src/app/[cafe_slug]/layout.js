import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import Sidebar from '@/components/Sidebar';
import { CafeProvider } from '@/context/CafeContext';
import { loadAuthenticatedCafeSession } from '@/lib/cafeSession';
import { getDefaultRouteForRole, hasPermission, PERMISSIONS } from '@/lib/permissions';

async function loadAuthenticatedSession(cafeSlug) {
    const cookieStore = await cookies();
    const token = cookieStore.get('token')?.value;
    return loadAuthenticatedCafeSession(cafeSlug, token);
}

export async function generateMetadata({ params }) {
    const { cafe_slug } = await params;
    const session = await loadAuthenticatedSession(cafe_slug);
    const displayName = session?.cafe?.name || cafe_slug;
    return {
        title: {
            default: `${displayName} | Dashboard`,
            template: `${displayName} | %s`,
        },
        robots: {
            index: false,
            follow: false,
        },
    };
}

export default async function CafeLayout({ children, params }) {
    const { cafe_slug } = await params;
    const session = await loadAuthenticatedSession(cafe_slug);
    if (!session) {
        redirect('/login');
    }

    const headerList = await headers();
    const pathname = headerList.get('x-pathname') || '';

    if (session.user.emailVerificationRequired && !pathname.endsWith('/verify-email')) {
        redirect(`/${cafe_slug}/verify-email`);
    }

    if (session.user.mustChangePassword && !pathname.endsWith('/change-password')) {
        redirect(`/${cafe_slug}/change-password`);
    }

    if (pathname.includes('/settings') && !hasPermission(session.user.role, PERMISSIONS.SETTINGS_MANAGE)) {
        redirect(getDefaultRouteForRole(cafe_slug, session.user.role));
    }
    if (pathname.includes('/table-management') && !hasPermission(session.user.role, PERMISSIONS.TABLES_VIEW)) {
        redirect(getDefaultRouteForRole(cafe_slug, session.user.role));
    }
    if (pathname.includes('/dashboard') && !hasPermission(session.user.role, PERMISSIONS.DASHBOARD_VIEW)) {
        redirect(getDefaultRouteForRole(cafe_slug, session.user.role));
    }
    if (pathname.includes('/inventory') && !hasPermission(session.user.role, PERMISSIONS.INVENTORY_MANAGE)) {
        redirect(getDefaultRouteForRole(cafe_slug, session.user.role));
    }

    return (
        <CafeProvider
            cafeSlug={cafe_slug}
            initialCafe={session.cafe}
            initialUser={session.user}
            initialBillingEnabled={Boolean(session.billingEnabled)}
            initialEntitlement={session.entitlement || null}
        >
            <div className="bg-cream min-h-screen font-sans overflow-x-hidden">
                <Sidebar cafeSlug={cafe_slug} />
                <main className="min-w-0 md:ml-64 p-4 pt-20 md:p-8 animate-in fade-in duration-500">
                    {children}
                </main>
            </div>
        </CafeProvider>
    );
}
