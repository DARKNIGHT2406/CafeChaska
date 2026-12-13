'use client';

import { use, useState } from 'react';
import { CheckCircle2, AlertCircle, Eye, EyeOff, KeyRound, Store } from 'lucide-react';
import { API_URL } from '@/config';
import { useCafe } from '@/context/CafeContext';
import { getAuthHeaders } from '@/lib/cafeAuth';
import { MAX_CAFE_NAME_LENGTH, validateCafeName } from '@/lib/cafeValidation';
import {
    getUtf8ByteLength,
    MAX_PASSWORD_BCRYPT_BYTES,
    MIN_PASSWORD_LENGTH,
    validateNewPassword,
} from '@/lib/passwordPolicy';

export default function SettingsPage({ params }) {
    const { cafe_slug } = use(params);
    const { cafe, loading, updateCafeName } = useCafe();

    const currentName = cafe?.name || cafe_slug;
    const [draftName, setDraftName] = useState(null);
    const [saving, setSaving] = useState(false);
    const [toast, setToast] = useState(null);

    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [showCurrentPassword, setShowCurrentPassword] = useState(false);
    const [showNewPassword, setShowNewPassword] = useState(false);
    const [showConfirmPassword, setShowConfirmPassword] = useState(false);
    const [passwordSaving, setPasswordSaving] = useState(false);
    const [passwordToast, setPasswordToast] = useState(null);

    const inputValue = draftName !== null ? draftName : currentName;
    const trimmedInput = inputValue.trim();
    const isUnchanged = trimmedInput === currentName.trim();
    const isDisabled = loading || saving || trimmedInput.length === 0 || isUnchanged;

    const newPasswordBytes = getUtf8ByteLength(newPassword);
    const newPasswordPolicy = newPassword
        ? validateNewPassword(newPassword, {
            currentPassword,
            cafeSlug: cafe?.slug || cafe_slug,
            cafeName: currentName,
        })
        : { valid: true };
    const isPasswordMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;

    const isPasswordDisabled =
        passwordSaving ||
        !currentPassword ||
        !newPassword ||
        !newPasswordPolicy.valid ||
        newPassword !== confirmPassword;

    const handleSubmit = async (e) => {
        e.preventDefault();
        setToast(null);

        const check = validateCafeName(inputValue);
        if (!check.valid) {
            setToast({ type: 'error', message: check.error });
            return;
        }

        setSaving(true);
        try {
            const updated = await updateCafeName(check.name);
            setDraftName(null);
            setToast({
                type: 'success',
                message: `Cafe name updated to "${updated?.name || check.name}"`,
            });
        } catch (err) {
            setToast({
                type: 'error',
                message: err.message || 'Failed to save changes',
            });
        } finally {
            setSaving(false);
        }
    };

    const handlePasswordSubmit = async (e) => {
        e.preventDefault();
        setPasswordToast(null);

        const policyCheck = validateNewPassword(newPassword, {
            currentPassword,
            cafeSlug: cafe?.slug || cafe_slug,
            cafeName: currentName,
        });
        if (!policyCheck.valid) {
            setPasswordToast({ type: 'error', message: policyCheck.error });
            return;
        }
        if (newPassword !== confirmPassword) {
            setPasswordToast({ type: 'error', message: 'New passwords do not match' });
            return;
        }

        setPasswordSaving(true);
        try {
            const res = await fetch(`${API_URL}/api/cafe/password`, {
                method: 'PATCH',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ currentPassword, newPassword }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to update password');
            }
            setCurrentPassword('');
            setNewPassword('');
            setConfirmPassword('');
            setShowCurrentPassword(false);
            setShowNewPassword(false);
            setShowConfirmPassword(false);
            setPasswordToast({
                type: 'success',
                message: data.message || 'Password updated successfully. Other active sessions have been signed out.',
            });
        } catch (err) {
            setPasswordToast({ type: 'error', message: err.message || 'Failed to update password' });
        } finally {
            setPasswordSaving(false);
        }
    };

    return (
        <div className="max-w-3xl mx-auto space-y-8">
            <header>
                <h1 className="text-3xl md:text-4xl font-bold text-wood">Settings</h1>
                <p className="text-dark/60 mt-1">
                    Manage your cafe branding and security for <span className="font-semibold text-wood">{cafe_slug}</span>
                </p>
            </header>

            {toast && (
                <div
                    role="status"
                    className={`px-4 py-3 rounded-2xl border flex items-center justify-between gap-3 text-sm font-medium shadow-sm animate-in fade-in slide-in-from-top-2 ${toast.type === 'success'
                        ? 'bg-green-50 border-green-200 text-green-800'
                        : 'bg-red-50 border-red-200 text-red-700'
                        }`}
                >
                    <div className="flex items-center gap-2.5">
                        {toast.type === 'success'
                            ? <CheckCircle2 size={18} className="text-green-600 shrink-0" />
                            : <AlertCircle size={18} className="text-red-600 shrink-0" />}
                        <span>{toast.message}</span>
                    </div>
                    <button
                        type="button"
                        onClick={() => setToast(null)}
                        className="text-xs opacity-70 hover:opacity-100"
                    >
                        Dismiss
                    </button>
                </div>
            )}

            <section className="bg-white p-6 md:p-8 rounded-2xl shadow-sm border border-wood/10">
                <div className="flex items-center gap-3 pb-5 mb-6 border-b border-wood/10">
                    <div className="p-2.5 rounded-xl bg-cream text-wood">
                        <Store size={20} />
                    </div>
                    <div>
                        <h2 className="text-xl font-bold text-dark">Cafe Profile &amp; Branding</h2>
                        <p className="text-xs text-dark/50">
                            Customize the display name shown in your dashboard, sidebar, and customer QR menus.
                        </p>
                    </div>
                </div>

                <form onSubmit={handleSubmit} className="space-y-6">
                    <div>
                        <div className="flex items-center justify-between mb-1.5">
                            <label htmlFor="cafe-name" className="block text-sm font-semibold text-dark/80">
                                Cafe Display Name
                            </label>
                            <span className="text-xs text-dark/45">
                                {inputValue.length}/{MAX_CAFE_NAME_LENGTH}
                            </span>
                        </div>
                        <input
                            id="cafe-name"
                            type="text"
                            maxLength={MAX_CAFE_NAME_LENGTH}
                            value={inputValue}
                            disabled={loading || saving}
                            onChange={(e) => {
                                setDraftName(e.target.value);
                                if (toast) setToast(null);
                            }}
                            placeholder="e.g. Brew & Bites"
                            className="w-full px-4 py-3 rounded-xl border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none transition-all bg-cream/25 text-dark font-medium disabled:opacity-60"
                            required
                        />
                        <p className="mt-1.5 text-xs text-dark/50">
                            Updates your sidebar, mobile header, and browser tab immediately.
                        </p>
                    </div>

                    <div>
                        <label htmlFor="cafe-code" className="block text-sm font-semibold text-dark/80 mb-1.5">
                            Cafe Code / Route Identifier
                        </label>
                        <input
                            id="cafe-code"
                            type="text"
                            value={cafe?.slug || cafe_slug}
                            readOnly
                            disabled
                            className="w-full px-4 py-3 rounded-xl border border-wood/10 bg-gray-50 text-dark/60 font-mono text-sm cursor-not-allowed"
                        />
                        <p className="mt-1.5 text-xs text-dark/45">
                            Your Cafe Code stays fixed so printed table QR codes and dashboard URLs remain valid.
                        </p>
                    </div>

                    <div className="pt-2 flex items-center justify-end gap-3">
                        {draftName !== null && !isUnchanged && (
                            <button
                                type="button"
                                disabled={saving}
                                onClick={() => {
                                    setDraftName(null);
                                    setToast(null);
                                }}
                                className="px-5 py-2.5 rounded-xl border border-wood/20 text-sm font-medium text-dark/70 hover:bg-cream/50 transition-colors disabled:opacity-50"
                            >
                                Reset
                            </button>
                        )}
                        <button
                            type="submit"
                            disabled={isDisabled}
                            className="bg-wood text-cream px-6 py-2.5 rounded-xl font-semibold text-sm hover:opacity-90 transition-all active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {saving ? 'Saving...' : 'Save Changes'}
                        </button>
                    </div>
                </form>
            </section>

            {/* Change Password Section */}
            <section className="bg-white p-6 md:p-8 rounded-2xl shadow-sm border border-wood/10">
                <div className="flex items-center gap-3 pb-5 mb-6 border-b border-wood/10">
                    <div className="p-2.5 rounded-xl bg-cream text-wood">
                        <KeyRound size={20} />
                    </div>
                    <div>
                        <h2 className="text-xl font-bold text-dark">Change Password</h2>
                        <p className="text-xs text-dark/50">
                            Use at least {MIN_PASSWORD_LENGTH} characters (spaces &amp; passphrases allowed, max {MAX_PASSWORD_BCRYPT_BYTES} bytes). Changing your password signs out other sessions.
                        </p>
                    </div>
                </div>

                {passwordToast && (
                    <div
                        role="status"
                        className={`mb-5 px-4 py-3 rounded-xl border flex items-center justify-between gap-3 text-sm font-medium ${passwordToast.type === 'success'
                            ? 'bg-green-50 border-green-200 text-green-800'
                            : 'bg-red-50 border-red-200 text-red-700'
                            }`}
                    >
                        <div className="flex items-center gap-2">
                            {passwordToast.type === 'success'
                                ? <CheckCircle2 size={16} className="text-green-600 shrink-0" />
                                : <AlertCircle size={16} className="text-red-600 shrink-0" />}
                            <span>{passwordToast.message}</span>
                        </div>
                        <button
                            type="button"
                            onClick={() => setPasswordToast(null)}
                            className="text-xs opacity-70 hover:opacity-100"
                        >
                            Dismiss
                        </button>
                    </div>
                )}

                <form onSubmit={handlePasswordSubmit} className="space-y-4">
                    <div>
                        <label htmlFor="current-password" className="block text-sm font-semibold text-dark/80 mb-1.5">
                            Current Password
                        </label>
                        <div className="relative">
                            <input
                                id="current-password"
                                type={showCurrentPassword ? 'text' : 'password'}
                                autoComplete="current-password"
                                value={currentPassword}
                                disabled={passwordSaving}
                                onChange={(e) => setCurrentPassword(e.target.value)}
                                className="w-full px-4 py-3 pr-11 rounded-xl border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none bg-cream/25 text-dark"
                                required
                            />
                            <button
                                type="button"
                                onClick={() => setShowCurrentPassword((v) => !v)}
                                aria-label={showCurrentPassword ? 'Hide current password' : 'Show current password'}
                                className="absolute right-3 top-1/2 -translate-y-1/2 text-dark/50 hover:text-wood p-1"
                            >
                                {showCurrentPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                            </button>
                        </div>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <div className="flex items-center justify-between mb-1.5">
                                <label htmlFor="new-password" className="block text-sm font-semibold text-dark/80">
                                    New Password
                                </label>
                                {newPasswordBytes > 0 && (
                                    <span className={`text-xs ${newPasswordBytes > MAX_PASSWORD_BCRYPT_BYTES ? 'text-red-600 font-semibold' : 'text-dark/45'}`}>
                                        {newPasswordBytes}/{MAX_PASSWORD_BCRYPT_BYTES} bytes
                                    </span>
                                )}
                            </div>
                            <div className="relative">
                                <input
                                    id="new-password"
                                    type={showNewPassword ? 'text' : 'password'}
                                    autoComplete="new-password"
                                    minLength={MIN_PASSWORD_LENGTH}
                                    value={newPassword}
                                    disabled={passwordSaving}
                                    onChange={(e) => setNewPassword(e.target.value)}
                                    className="w-full px-4 py-3 pr-11 rounded-xl border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none bg-cream/25 text-dark"
                                    required
                                />
                                <button
                                    type="button"
                                    onClick={() => setShowNewPassword((v) => !v)}
                                    aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-dark/50 hover:text-wood p-1"
                                >
                                    {showNewPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                                </button>
                            </div>
                            {!newPasswordPolicy.valid && (
                                <p className="mt-1 text-xs text-red-600">{newPasswordPolicy.error}</p>
                            )}
                        </div>
                        <div>
                            <label htmlFor="confirm-password" className="block text-sm font-semibold text-dark/80 mb-1.5">
                                Confirm New Password
                            </label>
                            <div className="relative">
                                <input
                                    id="confirm-password"
                                    type={showConfirmPassword ? 'text' : 'password'}
                                    autoComplete="new-password"
                                    minLength={MIN_PASSWORD_LENGTH}
                                    value={confirmPassword}
                                    disabled={passwordSaving}
                                    onChange={(e) => setConfirmPassword(e.target.value)}
                                    className="w-full px-4 py-3 pr-11 rounded-xl border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none bg-cream/25 text-dark"
                                    required
                                />
                                <button
                                    type="button"
                                    onClick={() => setShowConfirmPassword((v) => !v)}
                                    aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-dark/50 hover:text-wood p-1"
                                >
                                    {showConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                                </button>
                            </div>
                            {isPasswordMismatch && (
                                <p className="mt-1 text-xs text-red-600">Passwords do not match.</p>
                            )}
                        </div>
                    </div>
                    <div className="pt-2 flex justify-end">
                        <button
                            type="submit"
                            disabled={isPasswordDisabled}
                            className="bg-dark text-white px-6 py-2.5 rounded-xl font-semibold text-sm hover:bg-wood transition-colors shadow-sm disabled:bg-gray-200 disabled:text-gray-500 disabled:shadow-none disabled:cursor-not-allowed"
                        >
                            {passwordSaving ? 'Updating...' : 'Update Password'}
                        </button>
                    </div>
                </form>
            </section>
        </div>
    );
}
