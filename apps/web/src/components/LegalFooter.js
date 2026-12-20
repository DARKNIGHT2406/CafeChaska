import Link from 'next/link';

export default function LegalFooter({ className = '' }) {
    return (
        <footer className={`text-center text-xs text-dark/55 py-4 ${className}`}>
            <nav aria-label="Legal and support links" className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5">
                <Link href="/privacy" className="hover:text-wood hover:underline">
                    Privacy Policy
                </Link>
                <Link href="/terms" className="hover:text-wood hover:underline">
                    Terms of Service
                </Link>
                <Link href="/refund-policy" className="hover:text-wood hover:underline">
                    Refund Policy
                </Link>
                <Link href="/contact" className="hover:text-wood hover:underline">
                    Contact
                </Link>
            </nav>
        </footer>
    );
}
