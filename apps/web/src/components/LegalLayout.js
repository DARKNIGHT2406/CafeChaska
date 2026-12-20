import Link from 'next/link';
import LegalFooter from '@/components/LegalFooter';

export default function LegalLayout({ title, updatedAt = 'December 2026', children }) {
    return (
        <div className="min-h-screen bg-cream font-sans text-dark flex flex-col">
            <header className="bg-white border-b border-wood/15 px-6 py-4">
                <div className="max-w-3xl mx-auto flex items-center justify-between gap-4">
                    <Link href="/login" className="text-xl font-bold text-wood tracking-tight">
                        Cafe Chaska
                    </Link>
                    <Link href="/login" className="text-xs font-semibold text-wood hover:underline">
                        Cafe Login
                    </Link>
                </div>
            </header>

            <main className="flex-1 max-w-3xl w-full mx-auto px-6 py-10">
                <article className="bg-white rounded-2xl border border-wood/15 shadow-sm p-6 sm:p-10 space-y-6">
                    <header className="border-b border-wood/10 pb-4">
                        <h1 className="text-2xl sm:text-3xl font-bold text-dark">{title}</h1>
                        <p className="text-xs text-dark/55 mt-1">Last updated: {updatedAt}</p>
                    </header>
                    <div className="space-y-5 text-sm leading-relaxed text-dark/85">{children}</div>
                </article>
            </main>

            <LegalFooter className="pb-8" />
        </div>
    );
}
