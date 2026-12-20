'use client';

import Link from 'next/link';

export default function SettingsNavTabs({ cafeSlug, activeTab, billingEnabled = false }) {
    const tabs = [
        { id: 'general', label: 'General & Security', href: `/${cafeSlug}/settings` },
        { id: 'team', label: 'Team & Roles', href: `/${cafeSlug}/settings/team` },
        ...(billingEnabled ? [{ id: 'billing', label: 'Plan & Billing', href: `/${cafeSlug}/settings/billing` }] : []),
    ];

    return (
        <nav aria-label="Settings sections" className="flex flex-wrap gap-2 border-b border-wood/15 pb-3">
            {tabs.map((tab) => {
                const isActive = activeTab === tab.id;
                return (
                    <Link
                        key={tab.id}
                        href={tab.href}
                        className={`px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
                            isActive
                                ? 'bg-wood text-cream shadow-sm'
                                : 'bg-white text-dark/70 border border-wood/15 hover:bg-cream'
                        }`}
                    >
                        {tab.label}
                    </Link>
                );
            })}
        </nav>
    );
}
