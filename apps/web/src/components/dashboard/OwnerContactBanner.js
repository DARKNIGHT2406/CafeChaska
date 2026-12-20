'use client';

import Link from 'next/link';
import { MailCheck } from 'lucide-react';

export default function OwnerContactBanner({ cafeSlug, user }) {
    if (!user || user.role !== 'owner' || user.emailVerified) {
        return null;
    }

    return (
        <div
            role="status"
            className="mb-6 bg-amber-50 border border-amber-300 rounded-2xl px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
            <div className="flex items-start gap-3">
                <MailCheck size={20} className="text-amber-700 shrink-0 mt-0.5" />
                <div>
                    <p className="text-sm font-bold text-amber-950">
                        Verify your owner recovery email
                    </p>
                    <p className="text-xs text-amber-900/85 mt-0.5">
                        Add and verify an email address so you can reset your password if you ever lose access.
                    </p>
                </div>
            </div>
            <Link
                href={`/${cafeSlug}/settings#owner-contact`}
                className="shrink-0 bg-wood text-cream px-4 py-2 rounded-xl text-xs font-bold hover:opacity-90 text-center"
            >
                Verify Email
            </Link>
        </div>
    );
}
