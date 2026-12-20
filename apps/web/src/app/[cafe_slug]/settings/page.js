'use client';

import { use, useEffect, useState } from 'react';
import OrderCodeAndGstSections from '@/components/settings/OrderCodeAndGstSections';
import OwnerContactSection from '@/components/settings/OwnerContactSection';
import PasswordChangeSection from '@/components/settings/PasswordChangeSection';
import ProfileBrandingSection from '@/components/settings/ProfileBrandingSection';
import SettingsNavTabs from '@/components/settings/SettingsNavTabs';
import UpiSettingsSection from '@/components/settings/UpiSettingsSection';
import { API_URL } from '@/config';
import { useCafe } from '@/context/CafeContext';
import { getAuthHeaders } from '@/lib/cafeAuth';

export default function SettingsPage({ params }) {
    const { cafe_slug } = use(params);
    const { cafe, user, loading, billingEnabled, updateCafeProfile, refreshCafe } = useCafe();
    const [previewUpi, setPreviewUpi] = useState(null);
    const [dailyOrderCode, setDailyOrderCode] = useState(null);

    useEffect(() => {
        let active = true;
        const loadSettingsPreview = async () => {
            try {
                const res = await fetch(`${API_URL}/api/cafe/settings`, {
                    headers: getAuthHeaders(),
                    credentials: 'include',
                });
                if (!res.ok || !active) return;
                const data = await res.json();
                if (!active) return;
                setPreviewUpi(data?.previewUpi || null);
                setDailyOrderCode(data?.dailyOrderCode || null);
            } catch {
                // Handled gracefully when user saves
            }
        };
        loadSettingsPreview();
        return () => { active = false; };
    }, [cafe_slug]);

    return (
        <div className="max-w-3xl mx-auto space-y-8">
            <header>
                <h1 className="text-3xl md:text-4xl font-bold text-wood">Settings</h1>
                <p className="text-dark/60 mt-1">
                    Manage your cafe branding, payment QR, GST billing, and administrator security.
                </p>
            </header>

            <SettingsNavTabs cafeSlug={cafe_slug} activeTab="general" billingEnabled={billingEnabled} />

            <ProfileBrandingSection
                cafeSlug={cafe_slug}
                cafe={cafe}
                loading={loading}
                onUpdateCafeProfile={updateCafeProfile}
            />

            <UpiSettingsSection
                cafeSlug={cafe_slug}
                cafe={cafe}
                previewUpi={previewUpi}
                onPreviewChange={setPreviewUpi}
                onRefreshCafe={refreshCafe}
            />

            <OrderCodeAndGstSections
                cafeSlug={cafe_slug}
                cafe={cafe}
                loading={loading}
                dailyOrderCode={dailyOrderCode}
                onDailyOrderCodeChange={setDailyOrderCode}
                onRefreshCafe={refreshCafe}
            />

            <OwnerContactSection user={user} onVerifiedRefresh={refreshCafe} />

            <PasswordChangeSection cafeSlug={cafe_slug} cafe={cafe} />
        </div>
    );
}
