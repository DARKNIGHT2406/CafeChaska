import Link from 'next/link';

export default function NotFound() {
    return (
        <div className="min-h-screen flex flex-col items-center justify-center bg-cream text-dark font-sans p-4 text-center">
            <h2 className="text-4xl font-bold text-wood mb-4">Page Not Found</h2>
            <p className="text-lg text-dark/60 mb-8 max-w-md">
                The page or table link you requested could not be found.
            </p>
            <Link href="/login" className="px-6 py-2.5 bg-wood text-cream rounded-full font-medium hover:opacity-90 transition-opacity">
                Return to Login
            </Link>
        </div>
    );
}
