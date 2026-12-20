'use client';

import { use, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { API_URL } from '@/config';
import { useCafe } from '@/context/CafeContext';
import { getAuthHeaders } from '@/lib/cafeAuth';
import { MAX_PASSWORD_BCRYPT_BYTES, MIN_PASSWORD_LENGTH, validateNewPassword } from '@/lib/passwordPolicy';
import { getDefaultRouteForRole } from '@/lib/permissions';

export default function ChangePasswordPage({ params }) {
    const { cafe_slug } = use(params);
    const router = useRouter();
    const { cafe, user, setUser } = useCafe();

    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [showCurrent, setShowCurrent] = useState(false);
    const [showNew, setShowNew] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');

        if (newPassword !== confirmPassword) {
            setError('New password and confirmation do not match');
            return;
        }

        const check = validateNewPassword(newPassword, {
            currentPassword,
            cafeSlug: cafe_slug,
            cafeName: cafe?.name,
        });
        if (!check.valid) {
            setError(check.error);
            return;
        }

        setSaving(true);
        try {
            const res = await fetch(`${API_URL}/api/auth/change-password`, {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ currentPassword, newPassword }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to update password');
            }
            if (setUser) {
                setUser((prev) => (prev ? { ...prev, mustChangePassword: false } : prev));
            }
            router.push(getDefaultRouteForRole(cafe_slug, data.role || user?.role));
        } catch (err) {
            setError(err.message || 'Failed to update password');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="max-w-lg mx-auto py-8">
            <div className="bg-white p-6 md:p-8 rounded-2xl shadow-sm border border-wood/15 space-y-6">
                <div className="flex items-center gap-3 pb-4 border-b border-wood/10">
                    <div className="p-2.5 rounded-xl bg-amber-50 text-amber-700">
                        <KeyRound size={22} />
                    </div>
                    <div>
                        <h1 className="text-2xl font-bold text-dark">Set Your New Password</h1>
                        <p className="text-xs text-dark/60 mt-0.5">
                            {user?.mustChangePassword
                                ? 'For security, you must change your temporary password before accessing your cafe workspace.'
                                : 'Choose a strong passphrase for your account.'}
                        </p>
                    </div>
                </div>

                {error && (
                    <div role="alert" className="px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">
                        {error}
                    </div>
                )}

                <form onSubmit={handleSubmit} className="space-y-4">
                    <div>
                        <label htmlFor="force-current-pw" className="block text-sm font-semibold text-dark/80 mb-1">
                            Current / Temporary Password
                        </label>
                        <div className="relative">
                            <input
                                id="force-current-pw"
                                type={showCurrent ? 'text' : 'password'}
                                autoComplete="current-password"
                                value={currentPassword}
                                onChange={(e) => setCurrentPassword(e.target.value)}
                                required
                                className="w-full px-4 py-3 pr-11 rounded-xl border border-wood/20 bg-cream/25 text-dark text-sm focus:border-wood focus:outline-none"
                            />
                            <button
                                type="button"
                                aria-label={showCurrent ? 'Hide current password' : 'Show current password'}
                                onClick={() => setShowCurrent((v) => !v)}
                                className="absolute right-3 top-1/2 -translate-y-1/2 text-dark/50"
                            >
                                {showCurrent ? <EyeOff size={18} /> : <Eye size={18} />}
                            </button>
                        </div>
                    </div>

                    <div>
                        <label htmlFor="force-new-pw" className="block text-sm font-semibold text-dark/80 mb-1">
                            New Password ({MIN_PASSWORD_LENGTH}–{MAX_PASSWORD_BCRYPT_BYTES} bytes, spaces allowed)
                        </label>
                        <div className="relative">
                            <input
                                id="force-new-pw"
                                type={showNew ? 'text' : 'password'}
                                autoComplete="new-password"
                                value={newPassword}
                                onChange={(e) => setNewPassword(e.target.value)}
                                minLength={MIN_PASSWORD_LENGTH}
                                maxLength={MAX_PASSWORD_BCRYPT_BYTES}
                                required
                                className="w-full px-4 py-3 pr-11 rounded-xl border border-wood/20 bg-cream/25 text-dark text-sm focus:border-wood focus:outline-none"
                            />
                            <button
                                type="button"
                                aria-label={showNew ? 'Hide new password' : 'Show new password'}
                                onClick={() => setShowNew((v) => !v)}
                                className="absolute right-3 top-1/2 -translate-y-1/2 text-dark/50"
                            >
                                {showNew ? <EyeOff size={18} /> : <Eye size={18} />}
                            </button>
                        </div>
                    </div>

                    <div>
                        <label htmlFor="force-confirm-pw" className="block text-sm font-semibold text-dark/80 mb-1">
                            Confirm New Password
                        </label>
                        <input
                            id="force-confirm-pw"
                            type={showNew ? 'text' : 'password'}
                            autoComplete="new-password"
                            value={confirmPassword}
                            onChange={(e) => setConfirmPassword(e.target.value)}
                            required
                            className="w-full px-4 py-3 rounded-xl border border-wood/20 bg-cream/25 text-dark text-sm focus:border-wood focus:outline-none"
                        />
                    </div>

                    <button
                        type="submit"
                        disabled={saving}
                        className="w-full bg-wood text-cream py-3 rounded-xl font-bold text-sm hover:opacity-90 disabled:opacity-60"
                    >
                        {saving ? 'Updating Password...' : 'Update Password & Continue'}
                    </button>
                </form>
            </div>
        </div>
    );
}
