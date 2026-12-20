'use client';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { API_URL } from '@/config';
import { MAX_PASSWORD_BCRYPT_BYTES, MIN_PASSWORD_LENGTH, validateNewPassword } from '@/lib/passwordPolicy';

function ResetPasswordInner() {
    const searchParams = useSearchParams();
    const token = searchParams.get('token') || '';

    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');
    const [success, setSuccess] = useState('');

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');
        setSuccess('');

        if (!token) {
            setError('Reset link is missing or invalid.');
            return;
        }
        if (newPassword !== confirmPassword) {
            setError('Passwords do not match.');
            return;
        }
        const check = validateNewPassword(newPassword);
        if (!check.valid) {
            setError(check.error);
            return;
        }

        setSubmitting(true);
        try {
            const res = await fetch(`${API_URL}/api/auth/reset-password`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token, newPassword }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to reset password');
            }
            setSuccess(data.message || 'Password reset successful. Please sign in.');
            setNewPassword('');
            setConfirmPassword('');
        } catch (err) {
            setError(err.message || 'Failed to reset password');
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-cream p-4 font-sans">
            <div className="w-full max-w-md bg-white p-8 rounded-2xl shadow-lg space-y-6">
                <div className="text-center">
                    <h1 className="text-2xl font-bold text-wood">Set New Owner Password</h1>
                    <p className="text-xs text-dark/60 mt-1">
                        Choose a strong password ({MIN_PASSWORD_LENGTH}–{MAX_PASSWORD_BCRYPT_BYTES} bytes, spaces allowed).
                    </p>
                </div>

                {success && (
                    <div role="status" className="p-4 rounded-xl bg-green-50 border border-green-200 text-green-800 text-sm space-y-2">
                        <p>{success}</p>
                        <Link href="/login" className="inline-block font-bold text-wood underline">
                            Go to Login
                        </Link>
                    </div>
                )}

                {error && (
                    <div role="alert" className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">
                        {error}
                    </div>
                )}

                {!success && (
                    <form onSubmit={handleSubmit} className="space-y-4">
                        <div>
                            <label htmlFor="rp-new" className="block text-sm font-medium text-dark/80 mb-1">
                                New Password
                            </label>
                            <input
                                id="rp-new"
                                type="password"
                                autoComplete="new-password"
                                value={newPassword}
                                onChange={(e) => setNewPassword(e.target.value)}
                                minLength={MIN_PASSWORD_LENGTH}
                                maxLength={MAX_PASSWORD_BCRYPT_BYTES}
                                required
                                className="w-full px-4 py-3 rounded-lg border border-wood/20 focus:border-wood focus:outline-none bg-cream/30"
                            />
                        </div>
                        <div>
                            <label htmlFor="rp-confirm" className="block text-sm font-medium text-dark/80 mb-1">
                                Confirm Password
                            </label>
                            <input
                                id="rp-confirm"
                                type="password"
                                autoComplete="new-password"
                                value={confirmPassword}
                                onChange={(e) => setConfirmPassword(e.target.value)}
                                required
                                className="w-full px-4 py-3 rounded-lg border border-wood/20 focus:border-wood focus:outline-none bg-cream/30"
                            />
                        </div>
                        <button
                            type="submit"
                            disabled={submitting || !token}
                            className="w-full bg-wood text-cream py-3 rounded-lg font-medium hover:opacity-90 disabled:opacity-60"
                        >
                            {submitting ? 'Updating...' : 'Reset Password'}
                        </button>
                    </form>
                )}

                <div className="text-center text-xs">
                    <Link href="/login" className="text-wood font-semibold hover:underline">
                        Back to Login
                    </Link>
                </div>
            </div>
        </div>
    );
}

export default function ResetPasswordPage() {
    return (
        <Suspense fallback={<div className="min-h-screen bg-cream flex items-center justify-center text-wood">Loading...</div>}>
            <ResetPasswordInner />
        </Suspense>
    );
}
