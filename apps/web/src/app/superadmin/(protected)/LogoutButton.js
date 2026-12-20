'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { API_URL } from '@/config';

export default function SuperAdminLogoutButton() {
    const router = useRouter();
    const [busy, setBusy] = useState(false);

    const handleLogout = async () => {
        setBusy(true);
        try {
            await fetch(`${API_URL}/api/superadmin/logout`, {
                method: 'POST',
                credentials: 'include',
            });
        } finally {
            setBusy(false);
            router.push('/superadmin/login');
            router.refresh();
        }
    };

    return (
        <button
            type="button"
            disabled={busy}
            onClick={handleLogout}
            className="px-3.5 py-1.5 rounded-lg border border-wood/25 text-xs font-semibold text-wood hover:bg-cream disabled:opacity-60"
        >
            {busy ? 'Signing out...' : 'Sign Out'}
        </button>
    );
}
