'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ShieldCheck } from 'lucide-react';
import LegalFooter from '@/components/LegalFooter';
import { API_URL } from '@/config';
import { getDefaultRouteForRole } from '@/lib/permissions';

export default function LoginPage() {
    const router = useRouter();
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [health, setHealth] = useState('Checking service...');
    const [signupEnabled, setSignupEnabled] = useState(false);

    // Health Check + Signup availability on Mount
    useEffect(() => {
        fetch(`${API_URL}/api/health`)
            .then(res => {
                if (!res.ok) throw new Error('Service unavailable');
                setHealth('Online');
            })
            .catch(() => setHealth('Offline'));

        fetch(`${API_URL}/api/auth/signup`)
            .then(res => (res.ok ? res.json() : null))
            .then(data => {
                if (data?.signupEnabled) setSignupEnabled(true);
            })
            .catch(() => {});
    }, []);

    const handleLogin = async (e) => {
        e.preventDefault();
        setLoading(true);
        setError('');

        try {
            console.log('Attempting login to:', `${API_URL}/api/auth/login`);
            const res = await fetch(`${API_URL}/api/auth/login`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                credentials: 'include',
                body: JSON.stringify({
                    cafeId: e.target.email.value,
                    username: e.target.username?.value || '',
                    password: e.target.password.value,
                }),
            });

            let data;
            const contentType = res.headers.get('content-type');
            if (contentType && contentType.includes('application/json')) {
                data = await res.json();
            } else {
                const text = await res.text();
                console.error('Non-JSON response:', text);
                throw new Error(`Server returned ${res.status} (${res.statusText}). Body: ${text.substring(0, 100)}...`);
            }

            if (!res.ok) {
                throw new Error(data.message || 'Login failed');
            }

            if (data.cafe && data.cafe.slug) {
                if (data.user?.emailVerificationRequired) {
                    router.push(`/${data.cafe.slug}/verify-email`);
                } else if (data.user?.mustChangePassword) {
                    router.push(`/${data.cafe.slug}/change-password`);
                } else {
                    router.push(getDefaultRouteForRole(data.cafe.slug, data.user?.role));
                }
            } else {
                console.error('Login successful but no slug found:', data);
                setError('Login successful, but Cafe data is missing. Please contact support.');
            }

        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-cream p-4 font-sans">
            <div className="w-full max-w-md bg-white p-8 rounded-2xl shadow-lg animate-in zoom-in-95 duration-300">
                <h2 className="text-3xl font-bold text-wood mb-2 text-center">Welcome Back</h2>
                <p className="text-center text-dark/60 mb-8">Sign in to manage your cafe</p>

                {/* Service Status Indicator */}
                <div className="mb-6 px-3 py-2 bg-cream/40 rounded-xl border border-wood/10 text-xs text-dark/70 flex items-center justify-between">
                    <span className="font-medium">System Status</span>
                    <span className={`inline-flex items-center gap-1.5 font-semibold ${health === 'Online' ? 'text-green-700' : health === 'Offline' ? 'text-red-600' : 'text-amber-700'}`}>
                        <span className={`w-2 h-2 rounded-full ${health === 'Online' ? 'bg-green-500' : health === 'Offline' ? 'bg-red-500' : 'bg-amber-500'}`} />
                        {health}
                    </span>
                </div>

                <form onSubmit={handleLogin} className="space-y-6">
                    <div>
                        <label className="block text-sm font-medium text-dark/80 mb-1" htmlFor="email">
                            Cafe ID
                        </label>
                        <input
                            type="text"
                            id="email"
                            autoComplete="organization"
                            className="w-full px-4 py-3 rounded-lg border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none transition-all bg-cream/30"
                            placeholder="e.g. CAFE001"
                            required
                        />
                    </div>

                    <div>
                        <label className="block text-sm font-medium text-dark/80 mb-1" htmlFor="username">
                            Username <span className="text-xs text-dark/45 font-normal">(optional — leave blank for Owner)</span>
                        </label>
                        <input
                            type="text"
                            id="username"
                            autoComplete="username"
                            className="w-full px-4 py-3 rounded-lg border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none transition-all bg-cream/30"
                            placeholder="Optional (blank for Owner)"
                        />
                    </div>

                    <div>
                        <label className="block text-sm font-medium text-dark/80 mb-1" htmlFor="password">
                            Password
                        </label>
                        <input
                            type="password"
                            id="password"
                            className="w-full px-4 py-3 rounded-lg border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none transition-all bg-cream/30"
                            placeholder="••••••••"
                            required
                        />
                    </div>

                    {error && (
                        <div className="text-red-500 text-sm text-center bg-red-50 p-2 rounded">
                            {error}
                        </div>
                    )}

                    <button
                        type="submit"
                        disabled={loading}
                        className="w-full bg-wood text-cream py-3 rounded-lg font-medium hover:opacity-90 transition-all active:scale-95 disabled:opacity-70 disabled:cursor-not-allowed"
                    >
                        {loading ? 'Signing in...' : 'Sign In'}
                    </button>

                    <div className="flex items-center justify-between text-xs pt-1">
                        <Link href="/forgot-password" className="text-wood font-semibold hover:underline">
                            Forgot password?
                        </Link>
                        <span className="text-dark/45">Staff? Use your username</span>
                    </div>
                </form>

                <div className="mt-6 text-center text-xs text-dark/45">
                    {signupEnabled ? (
                        <span>
                            New cafe?{' '}
                            <Link href="/signup" className="text-wood font-semibold hover:underline">
                                Start a 14-day free trial
                            </Link>
                        </span>
                    ) : (
                        'Need access? Contact your cafe administrator.'
                    )}
                </div>

                <div className="mt-4 pt-3 border-t border-wood/10 flex flex-col items-center gap-3">
                    <Link
                        href="/superadmin/login"
                        className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg border border-wood/25 bg-cream/40 text-xs font-semibold text-dark/75 hover:text-wood hover:border-wood transition-colors"
                    >
                        <ShieldCheck size={14} />
                        Admin Login
                    </Link>

                    <LegalFooter className="!py-0" />
                </div>
            </div>
        </div>
    );
}
