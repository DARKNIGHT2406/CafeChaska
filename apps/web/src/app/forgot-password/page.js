'use client';

import { useState } from 'react';
import Link from 'next/link';
import { API_URL } from '@/config';

export default function ForgotPasswordPage() {
    const [cafeId, setCafeId] = useState('');
    const [email, setEmail] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [submittedMessage, setSubmittedMessage] = useState('');
    const [error, setError] = useState('');

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');
        setSubmittedMessage('');
        setSubmitting(true);
        try {
            const res = await fetch(`${API_URL}/api/auth/forgot-password`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cafeId: cafeId.trim(), email: email.trim() }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.status === 429) {
                throw new Error(data.message || 'Too many requests. Please try again later.');
            }
            setSubmittedMessage(
                data.message || 'If an account with a verified owner email matches, we sent a password reset link.'
            );
        } catch (err) {
            setError(err.message || 'Unable to process request right now.');
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-cream p-4 font-sans">
            <div className="w-full max-w-md bg-white p-8 rounded-2xl shadow-lg space-y-6">
                <div className="text-center">
                    <h1 className="text-2xl font-bold text-wood">Reset Owner Password</h1>
                    <p className="text-xs text-dark/60 mt-1">
                        Enter your Cafe ID and verified owner email address. Managers & staff should ask their cafe owner to reset passwords in Settings &gt; Team.
                    </p>
                </div>

                {submittedMessage && (
                    <div role="status" className="p-4 rounded-xl bg-green-50 border border-green-200 text-green-800 text-sm">
                        {submittedMessage}
                    </div>
                )}

                {error && (
                    <div role="alert" className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">
                        {error}
                    </div>
                )}

                <form onSubmit={handleSubmit} className="space-y-4">
                    <div>
                        <label htmlFor="fp-cafe-id" className="block text-sm font-medium text-dark/80 mb-1">
                            Cafe ID
                        </label>
                        <input
                            id="fp-cafe-id"
                            type="text"
                            value={cafeId}
                            onChange={(e) => setCafeId(e.target.value)}
                            placeholder="e.g. CAFE001"
                            required
                            className="w-full px-4 py-3 rounded-lg border border-wood/20 focus:border-wood focus:outline-none bg-cream/30"
                        />
                    </div>
                    <div>
                        <label htmlFor="fp-email" className="block text-sm font-medium text-dark/80 mb-1">
                            Verified Owner Email
                        </label>
                        <input
                            id="fp-email"
                            type="email"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            placeholder="owner@example.com"
                            required
                            className="w-full px-4 py-3 rounded-lg border border-wood/20 focus:border-wood focus:outline-none bg-cream/30"
                        />
                    </div>
                    <button
                        type="submit"
                        disabled={submitting}
                        className="w-full bg-wood text-cream py-3 rounded-lg font-medium hover:opacity-90 disabled:opacity-60"
                    >
                        {submitting ? 'Sending...' : 'Send Reset Link'}
                    </button>
                </form>

                <div className="text-center text-xs">
                    <Link href="/login" className="text-wood font-semibold hover:underline">
                        Back to Login
                    </Link>
                </div>
            </div>
        </div>
    );
}
