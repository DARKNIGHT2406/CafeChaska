'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { API_URL } from '@/config';

export default function SuperAdminLoginPage() {
    const router = useRouter();
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');

    const handleSubmit = async (e) => {
        e.preventDefault();
        setSubmitting(true);
        setError('');
        try {
            const res = await fetch(`${API_URL}/api/superadmin/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ email, password }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Invalid email or password');
                return;
            }
            router.push('/superadmin');
            router.refresh();
        } catch {
            setError('Failed to connect to platform authentication');
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-cream font-sans p-4">
            <div className="w-full max-w-md bg-white rounded-2xl shadow-xl p-8 border border-wood/15">
                <div className="text-center mb-6">
                    <span className="inline-block text-[11px] font-bold uppercase tracking-widest bg-wood/10 text-wood px-3 py-1 rounded-full mb-3">
                        Platform Operations
                    </span>
                    <h1 className="text-2xl font-bold text-dark">CafeChaska Super-Admin</h1>
                    <p className="text-xs text-dark/60 mt-1">
                        Authorized platform operators only. All actions are audited.
                    </p>
                </div>

                <form onSubmit={handleSubmit} className="space-y-4">
                    <div>
                        <label htmlFor="superadmin-email" className="block text-sm font-medium text-dark/80 mb-1">
                            Email
                        </label>
                        <input
                            id="superadmin-email"
                            type="email"
                            autoComplete="email"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            className="w-full px-4 py-3 rounded-lg border border-wood/20 bg-cream/30 focus:border-wood focus:outline-none"
                            placeholder="ops@cafechaska.in"
                            required
                        />
                    </div>

                    <div>
                        <label htmlFor="superadmin-password" className="block text-sm font-medium text-dark/80 mb-1">
                            Password
                        </label>
                        <input
                            id="superadmin-password"
                            type="password"
                            autoComplete="current-password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            className="w-full px-4 py-3 rounded-lg border border-wood/20 bg-cream/30 focus:border-wood focus:outline-none"
                            placeholder="••••••••••••"
                            required
                        />
                    </div>

                    {error && (
                        <div className="text-red-600 text-sm text-center bg-red-50 p-2 rounded">{error}</div>
                    )}

                    <button
                        type="submit"
                        disabled={submitting}
                        className="w-full bg-wood text-cream py-3 rounded-lg font-medium hover:opacity-90 disabled:opacity-60"
                    >
                        {submitting ? 'Signing in...' : 'Sign In to Platform Console'}
                    </button>
                </form>
            </div>
        </div>
    );
}
