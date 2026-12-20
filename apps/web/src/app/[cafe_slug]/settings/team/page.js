'use client';

import { use } from 'react';
import SettingsNavTabs from '@/components/settings/SettingsNavTabs';
import TeamManagementSection from '@/components/settings/TeamManagementSection';
import { useCafe } from '@/context/CafeContext';

export default function TeamSettingsPage({ params }) {
    const { cafe_slug } = use(params);
    const { billingEnabled } = useCafe();

    return (
        <div className="max-w-3xl mx-auto space-y-6">
            <header>
                <h1 className="text-3xl md:text-4xl font-bold text-wood">Settings</h1>
                <p className="text-dark/60 mt-1">
                    Manage staff and manager accounts, roles, and access for your cafe.
                </p>
            </header>

            <SettingsNavTabs cafeSlug={cafe_slug} activeTab="team" billingEnabled={billingEnabled} />
            <TeamManagementSection cafeSlug={cafe_slug} />
        </div>
    );
}
