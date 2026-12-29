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
                    <div className="flex flex-wrap items-center gap-3">
                        <Link href="/superadmin" className="text-lg font-bold text-wood">
                            CafeChaska Platform Admin
                        </Link>
                        <span className="text-xs px-2.5 py-0.5 rounded-full bg-cream border border-wood/15 text-dark/70">
                            {admin.email}
                        </span>
                        <span
                            className={`text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full border ${
                                admin.role === 'super_admin'
                                    ? 'bg-wood/10 border-wood/25 text-wood'
                                    : 'bg-blue-50 border-blue-200 text-blue-800'
                            }`}
                        >
                            {admin.role === 'super_admin' ? 'Super Admin' : 'Support'}
                        </span>
                        <Link
                            href="/superadmin/security"
                            className={`text-xs font-medium px-2.5 py-0.5 rounded-full border transition-colors ${
                                admin.totpEnabled
                                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                                    : 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
                            }`}
                        >
                            {admin.totpEnabled ? '2FA Enabled' : '2FA Off — Enroll'}
                        </Link>
                    </div>
                    <nav aria-label="Superadmin primary navigation" className="flex flex-wrap items-center gap-4">
                        <Link href="/superadmin" className="text-xs font-semibold text-dark/80 hover:text-wood transition-colors">
                            Dashboard
                        </Link>
                        <Link href="/superadmin/cafes" className="text-xs font-semibold text-dark/80 hover:text-wood transition-colors">
                            Cafes
                        </Link>
                        <Link href="/superadmin/logs" className="text-xs font-semibold text-dark/80 hover:text-wood transition-colors">
                            Audit Logs
                        </Link>
                        {admin.role === 'super_admin' && (
                            <Link href="/superadmin/users" className="text-xs font-semibold text-dark/80 hover:text-wood transition-colors">
                                Admin Users
                            </Link>
                        )}
                        <Link href="/superadmin/security" className="text-xs font-medium text-wood hover:underline">
                            Security &amp; 2FA
                        </Link>
                        <SuperAdminLogoutButton />
                    </nav>
                </div>
            </header>
            <main className="max-w-6xl mx-auto px-6 py-8">
                {!admin.totpEnabled && (
                    <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <strong className="font-semibold">Protect your Super-Admin account with 2FA.</strong>{' '}
                            {admin.totpSchemaReady
                                ? 'Enroll an Authenticator app now before managing live cafes.'
                                : 'Run database migration 014 to activate two-factor authentication enrollment.'}
                        </div>
                        {admin.totpSchemaReady && (
                            <Link
                                href="/superadmin/security"
                                className="inline-flex items-center px-3 py-1.5 rounded-lg bg-amber-900 text-white text-xs font-semibold hover:opacity-90"
                            >
                                Set Up 2FA →
                            </Link>
                        )}
                    </div>
                )}
                {children}
            </main>
        </div>
    );
}
