'use client';

import Link from 'next/link';
import { AlertTriangle, ShieldAlert } from 'lucide-react';

export default function BillingStatusBanner({ cafeSlug, entitlement, billingEnabled, isOwner = false }) {
    if (!billingEnabled || !entitlement?.warning) {
        return null;
    }

    const isSuspended = entitlement.readOnly === true;

    return (
        <div
            role="status"
            className={`mb-6 rounded-2xl px-5 py-4 border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                isSuspended
                    ? 'bg-red-50 border-red-300 text-red-950'
                    : 'bg-amber-50 border-amber-300 text-amber-950'
            }`}
        >
            <div className="flex items-start gap-3">
                {isSuspended ? (
                    <ShieldAlert size={20} className="text-red-700 shrink-0 mt-0.5" />
                ) : (
                    <AlertTriangle size={20} className="text-amber-700 shrink-0 mt-0.5" />
                )}
                <div>
                    <p className="text-sm font-bold">
                        {isSuspended ? 'Account in Read-Only Mode' : 'Subscription Payment Action Needed'}
                    </p>
                    <p className="text-xs opacity-90 mt-0.5">{entitlement.warning}</p>
                </div>
            </div>
            {isOwner && (
                <Link
                    href={`/${cafeSlug}/settings/billing`}
                    className="shrink-0 bg-wood text-cream px-4 py-2 rounded-xl text-xs font-bold hover:opacity-90 text-center"
                >
                    Manage Billing
                </Link>
            )}
        </div>
    );
}
