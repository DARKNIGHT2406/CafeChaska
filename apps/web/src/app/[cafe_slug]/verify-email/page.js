'use client';

import { use, useState } from 'react';
import { useRouter } from 'next/navigation';
import { MailCheck } from 'lucide-react';
import { API_URL } from '@/config';
import { useCafe } from '@/context/CafeContext';
import { getAuthHeaders } from '@/lib/cafeAuth';

export default function VerifyEmailPage({ params }) {
    const { cafe_slug } = use(params);
    const router = useRouter();
    const { user, setUser, refreshCafe } = useCafe();
    const [code, setCode] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [resending, setResending] = useState(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');

    const handleVerify = async (e) => {
        e.preventDefault();
        setSubmitting(true);
        setError('');
        setMessage('');
        try {
            const res = await fetch(`${API_URL}/api/cafe/contact/verify-code`, {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ code: code.trim() }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Verification failed');
                return;
            }
            if (setUser) {
                setUser((prev) =>
                    prev ? { ...prev, emailVerified: true, emailVerificationRequired: false } : prev
                );
            }
            await refreshCafe();
            router.push(user?.mustChangePassword ? `/${cafe_slug}/change-password` : `/${cafe_slug}/dashboard`);
        } catch {
            setError('Failed to verify email');
        } finally {
            setSubmitting(false);
        }
    };

    const handleResend = async () => {
        if (!user?.email) {
            setError('No email found on account. Contact support.');
            return;
        }
        setResending(true);
        setError('');
        setMessage('');
        try {
            const res = await fetch(`${API_URL}/api/cafe/contact/request-code`, {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ email: user.email, phone: user.phone || '' }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Could not resend verification code');
                return;
            }
            if (data.delivered === false) {
                setError(data.message || 'Email delivery is not configured on this server.');
                return;
            }
            setMessage(data.message || 'A new 6-digit code has been sent to your email.');
        } catch {
            setError('Failed to resend verification code');
        } finally {
            setResending(false);
        }
    };

    return (
        <div className="max-w-lg mx-auto py-8">
            <div className="bg-white p-6 md:p-8 rounded-2xl shadow-sm border border-wood/15 space-y-6">
                <div className="flex items-center gap-3 pb-4 border-b border-wood/10">
                    <div className="p-2.5 rounded-xl bg-amber-50 text-amber-700">
                        <MailCheck size={22} />
                    </div>
                    <div>
                        <h1 className="text-2xl font-bold text-dark">Verify Your Email</h1>
                        <p className="text-xs text-dark/60 mt-0.5">
                            Complete email verification for {user?.email || cafe_slug} before accessing your dashboard or taking orders.
                        </p>
                    </div>
                </div>

                <form onSubmit={handleVerify} className="space-y-4">
                    <div>
                        <label htmlFor="verify-otp" className="block text-sm font-medium text-dark/80 mb-1">
                            6-Digit Verification Code
                        </label>
                        <input
                            id="verify-otp"
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            value={code}
                            onChange={(e) => setCode(e.target.value)}
                            className="w-full px-4 py-3 rounded-lg border border-wood/20 bg-cream/30 text-center font-mono text-lg tracking-[0.35em] focus:border-wood focus:outline-none"
                            placeholder="000000"
                            required
                        />
                    </div>

                    {error && (
                        <div className="text-red-600 text-sm bg-red-50 border border-red-200 p-2.5 rounded-lg">
                            {error}
                        </div>
                    )}
                    {message && (
                        <div className="text-green-800 text-sm bg-green-50 border border-green-200 p-2.5 rounded-lg">
                            {message}
                        </div>
                    )}

                    <button
                        type="submit"
                        disabled={submitting}
                        className="w-full bg-wood text-cream py-3 rounded-xl font-bold text-sm hover:opacity-90 disabled:opacity-60"
                    >
                        {submitting ? 'Verifying...' : 'Verify Email & Continue'}
                    </button>
                </form>

                <div className="text-center pt-1">
                    <button
                        type="button"
                        disabled={resending}
                        onClick={handleResend}
                        className="text-xs font-semibold text-wood hover:underline disabled:opacity-50"
                    >
                        {resending ? 'Sending code...' : 'Resend 6-digit verification code'}
                    </button>
                </div>
            </div>
        </div>
    );
}
