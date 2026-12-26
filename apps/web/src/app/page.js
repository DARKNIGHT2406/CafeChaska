import Link from 'next/link';
import {
    ArrowRight,
    Boxes,
    Clock,
    Coffee,
    QrCode,
    Receipt,
    ShieldCheck,
    Smartphone,
    UtensilsCrossed,
} from 'lucide-react';
import LegalFooter from '@/components/LegalFooter';

export const metadata = {
    title: 'Cafe Chaska — QR Table Ordering & Cafe Operations Platform',
    description:
        'Multi-tenant QR table ordering, live kitchen order management, direct UPI QR verification, GST thermal bills, and inventory control for Indian cafes.',
};

const HIGHLIGHTS = [
    {
        icon: QrCode,
        title: 'QR Table Ordering',
        description:
            'Print table-specific QR codes. Guests scan and order straight from their mobile browser with zero app installs.',
    },
    {
        icon: UtensilsCrossed,
        title: 'Live Kitchen Order Feed',
        description:
            'Real-time order updates with sound alerts and one-tap status flow from Pending to Preparing, Ready, and Served.',
    },
    {
        icon: Smartphone,
        title: 'Direct UPI & Counter Pay',
        description:
            'Receive payments directly to your cafe UPI ID with instant QR + Copy UPI fallback and staff-verified 12-digit UTR checks.',
    },
    {
        icon: Receipt,
        title: 'GST & Thermal Receipts',
        description:
            'Built-in GST-inclusive billing, GSTIN details, sequential invoices, and compact 58mm, 80mm, or A4 printouts.',
    },
    {
        icon: Boxes,
        title: 'Daily & SOP Inventory',
        description:
            'Track daily opening and closing registers or turn on optional recipe-level ingredient deduction on paid orders.',
    },
    {
        icon: ShieldCheck,
        title: 'Multi-Cafe & Team Roles',
        description:
            'Strict per-cafe data isolation with Owner, Manager, and Staff permissions tailored for busy service counters.',
    },
];

const WORKFLOW_STEPS = [
    {
        step: '01',
        title: 'Scan Table QR',
        detail: 'Customers browse your branded digital menu with availability and veg/non-veg filters.',
    },
    {
        step: '02',
        title: 'Pay UPI or Counter',
        detail: 'Customers submit their 12-digit UTR or order with daily counter verification.',
    },
    {
        step: '03',
        title: 'Prepare & Print Bill',
        detail: 'Kitchen advances status live, deducts optional recipe stock, and prints thermal GST bills.',
    },
];

export default function HomePage() {
    return (
        <div className="min-h-screen bg-cream text-dark flex flex-col">
            <header className="sticky top-0 z-20 border-b border-wood/15 bg-cream/90 backdrop-blur-md">
                <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
                    <Link href="/" className="flex items-center gap-2.5 group">
                        <span className="w-9 h-9 rounded-xl bg-wood text-cream flex items-center justify-center shadow-sm">
                            <Coffee size={19} />
                        </span>
                        <span className="font-bold text-lg tracking-tight text-dark group-hover:text-wood transition-colors">
                            Cafe Chaska
                        </span>
                    </Link>

                    <div className="flex items-center gap-3">
                        <Link
                            href="/signup"
                            className="hidden sm:inline-block text-xs font-semibold text-dark/70 hover:text-wood transition-colors"
                        >
                            Create Cafe
                        </Link>
                        <Link
                            href="/login"
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-wood text-cream text-sm font-semibold hover:opacity-90 transition-opacity shadow-sm"
                        >
                            Sign Up / Cafe Login
                            <ArrowRight size={15} />
                        </Link>
                    </div>
                </div>
            </header>

            <main className="flex-1">
                {/* Hero Section */}
                <section className="max-w-6xl mx-auto px-4 sm:px-6 pt-12 pb-16 sm:pt-20 sm:pb-20">
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
                        <div className="lg:col-span-7 space-y-6">
                            <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white border border-wood/20 text-xs font-semibold text-wood">
                                <Clock size={13} />
                                Built for Indian Cafes, Chai Bars &amp; QSRs
                            </span>

                            <h1 className="text-4xl sm:text-5xl font-extrabold tracking-tight text-dark leading-[1.12]">
                                Smarter <span className="text-wood">QR Table Ordering</span> &amp; Live Kitchen Operations
                            </h1>

                            <p className="text-base sm:text-lg text-dark/75 leading-relaxed max-w-2xl">
                                Turn every table into a fast digital counter. Manage menus, verify direct UPI payments,
                                track kitchen tickets in real time, print 58mm/80mm GST bills, and monitor daily or recipe
                                stock from one clean dashboard.
                            </p>

                            <div className="flex flex-wrap items-center gap-3 pt-1">
                                <Link
                                    href="/login"
                                    className="inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-wood text-cream font-bold text-sm sm:text-base hover:opacity-90 transition-opacity shadow-md"
                                >
                                    Sign Up / Cafe Login
                                    <ArrowRight size={17} />
                                </Link>
                                <Link
                                    href="/signup"
                                    className="inline-flex items-center justify-center px-5 py-3.5 rounded-xl bg-white border border-wood/25 text-wood font-semibold text-sm hover:bg-white/80 transition-colors"
                                >
                                    New cafe? Self-serve signup
                                </Link>
                            </div>
                        </div>

                        {/* Compact Product Overview Card */}
                        <div className="lg:col-span-5">
                            <div className="bg-white rounded-3xl border border-wood/15 shadow-lg p-6 sm:p-7 space-y-5">
                                <div className="flex items-center justify-between border-b border-wood/10 pb-3">
                                    <div>
                                        <p className="text-xs font-bold uppercase tracking-wider text-wood">
                                            How Cafe Chaska Works
                                        </p>
                                        <p className="text-sm font-semibold text-dark mt-0.5">
                                            From table scan to GST receipt
                                        </p>
                                    </div>
                                    <span className="w-10 h-10 rounded-2xl bg-cream flex items-center justify-center text-wood">
                                        <QrCode size={20} />
                                    </span>
                                </div>

                                <ol className="space-y-4">
                                    {WORKFLOW_STEPS.map((item) => (
                                        <li key={item.step} className="flex items-start gap-3">
                                            <span className="shrink-0 w-7 h-7 rounded-lg bg-cream border border-wood/20 text-wood font-mono text-xs font-bold flex items-center justify-center mt-0.5">
                                                {item.step}
                                            </span>
                                            <div>
                                                <p className="text-sm font-bold text-dark">{item.title}</p>
                                                <p className="text-xs text-dark/65 mt-0.5 leading-relaxed">{item.detail}</p>
                                            </div>
                                        </li>
                                    ))}
                                </ol>
                            </div>
                        </div>
                    </div>
                </section>

                {/* Feature Highlights */}
                <section className="border-t border-wood/10 bg-white/65 py-14 sm:py-16">
                    <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
                        <div className="max-w-2xl">
                            <h2 className="text-2xl sm:text-3xl font-bold text-dark">
                                Everything a cafe needs during peak rush
                            </h2>
                            <p className="text-sm text-dark/65 mt-1.5">
                                Lightweight, mobile-friendly, and designed so staff spend time serving guests rather than
                                fighting complex POS software.
                            </p>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                            {HIGHLIGHTS.map((item) => {
                                const Icon = item.icon;
                                return (
                                    <div
                                        key={item.title}
                                        className="bg-white rounded-2xl border border-wood/15 p-5 shadow-xs space-y-2.5"
                                    >
                                        <div className="w-10 h-10 rounded-xl bg-cream text-wood flex items-center justify-center">
                                            <Icon size={20} />
                                        </div>
                                        <h3 className="text-base font-bold text-dark">{item.title}</h3>
                                        <p className="text-xs text-dark/70 leading-relaxed">{item.description}</p>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </section>
            </main>

            <footer className="border-t border-wood/15 bg-cream py-6">
                <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-4">
                    <p className="text-xs text-dark/60">
                        © {new Date().getFullYear()} Cafe Chaska • Multi-Cafe QR Ordering Platform
                    </p>

                    <LegalFooter className="!py-0" />

                    <Link
                        href="/superadmin/login"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-wood/25 bg-white/80 text-xs font-semibold text-dark/75 hover:text-wood hover:border-wood transition-colors"
                    >
                        <ShieldCheck size={13} />
                        Admin Login
                    </Link>
                </div>
            </footer>
        </div>
    );
}
