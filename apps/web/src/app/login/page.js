'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { API_URL } from '@/config';

export default function LoginPage() {
    const router = useRouter();
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [health, setHealth] = useState('Checking backend...');

    // Health Check on Mount
    useEffect(() => {
        fetch(`${API_URL}/api/health`)
            .then(res => {
                if (res.ok) return res.text();
                throw new Error(`Status: ${res.status}`);
            })
            .then(text => setHealth(`Online: ${text.substring(0, 20)}`))
            .catch(err => setHealth(`Offline: ${err.message}`));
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
                    'ngrok-skip-browser-warning': 'true'
                },
                body: JSON.stringify({ cafeId: e.target.email.value, password: e.target.password.value }),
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

            // Success
            document.cookie = `token=${data.token}; path=/; max-age=86400`;

            if (data.cafe && data.cafe.slug) {
                console.log('Redirecting to:', `/${data.cafe.slug}/dashboard`);
                router.push(`/${data.cafe.slug}/dashboard`);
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

                {/* Network Diagnostic Panel */}
                <div className="mb-6 p-3 bg-gray-50 rounded border border-gray-200 text-xs text-gray-600">
                    <p><strong>API URL:</strong> {API_URL || 'Same Origin (/api)'}</p>
                    <p><strong>Backend Status:</strong> <span className={health.startsWith('Online') ? 'text-green-600 font-bold' : 'text-red-600 font-bold'}>{health}</span></p>
                </div>

                <form onSubmit={handleLogin} className="space-y-6">
                    <div>
                        <label className="block text-sm font-medium text-dark/80 mb-1" htmlFor="email">
                            Cafe ID / Email
                        </label>
                        <input
                            type="text"
                            id="email"
                            className="w-full px-4 py-3 rounded-lg border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none transition-all bg-cream/30"
                            placeholder="e.g. CAFE001"
                            required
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
                </form>

                <div className="mt-6 text-center text-sm text-dark/40">
                    Need help? <a href="#" className="text-wood hover:underline">Contact Support</a>
                </div>
            </div>
        </div>
    );
}
