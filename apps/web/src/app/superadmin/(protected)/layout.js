import { cookies } from 'next/headers';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { loadPlatformAdminFromCookies } from '@/lib/platformAuth';
import SuperAdminLogoutButton from './LogoutButton';

export const metadata = {
    title: 'Platform Admin',
    robots: {
        index: false,
        follow: false,
    },
};

export default async function SuperAdminProtectedLayout({ children }) {
    const cookieStore = await cookies();
    const admin = await loadPlatformAdminFromCookies(cookieStore);
    if (!admin) {
        redirect('/superadmin/login');
    }

    return (
        <div className="min-h-screen bg-cream font-sans text-dark">
            <header className="bg-white border-b border-wood/15 px-6 py-4">
                <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                        <Link href="/superadmin" className="text-lg font-bold text-wood">
                            CafeChaska Platform Admin
                        </Link>
                        <span className="text-xs px-2.5 py-0.5 rounded-full bg-cream border border-wood/15 text-dark/70">
                            {admin.email}
                        </span>
                    </div>
                    <SuperAdminLogoutButton />
                </div>
            </header>
            <main className="max-w-6xl mx-auto px-6 py-8">{children}</main>
        </div>
    );
}
