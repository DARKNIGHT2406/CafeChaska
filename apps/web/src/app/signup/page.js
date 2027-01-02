'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import LegalFooter from '@/components/LegalFooter';
import { API_URL } from '@/config';
import { CAPTCHA_PROVIDERS, evaluateClientCaptchaSubmission } from '@/lib/signupCaptcha';

export default function SignupPage() {
    const router = useRouter();
    const [checkingStatus, setCheckingStatus] = useState(true);
    const [signupEnabled, setSignupEnabled] = useState(false);
    const [captchaRequired, setCaptchaRequired] = useState(false);
    const [captchaSiteKey, setCaptchaSiteKey] = useState(process.env.NEXT_PUBLIC_CAPTCHA_SITE_KEY || '');
    const [captchaProvider, setCaptchaProvider] = useState(process.env.NEXT_PUBLIC_CAPTCHA_PROVIDER || 'turnstile');
    const [captchaMisconfigured, setCaptchaMisconfigured] = useState(false);
    const [captchaConfigError, setCaptchaConfigError] = useState('');
    const [captchaLoadError, setCaptchaLoadError] = useState('');
    const [captchaToken, setCaptchaToken] = useState('');
    const captchaContainerRef = useRef(null);
    const captchaWidgetIdRef = useRef(null);
    const [step, setStep] = useState('form'); // 'form' | 'verify'
    const [createdSlug, setCreatedSlug] = useState('');
    const [cafeName, setCafeName] = useState('');
    const [ownerName, setOwnerName] = useState('');
    const [email, setEmail] = useState('');
    const [phone, setPhone] = useState('');
    const [password, setPassword] = useState('');
    const [acceptTerms, setAcceptTerms] = useState(false);
    const [code, setCode] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [verifying, setVerifying] = useState(false);
    const [resending, setResending] = useState(false);
    const [emailWarning, setEmailWarning] = useState('');
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');

    useEffect(() => {
        let active = true;
        const check = async () => {
            try {
                const res = await fetch(`${API_URL}/api/auth/signup`);
                const data = await res.json().catch(() => ({}));
                if (active) {
                    const required = Boolean(data?.captchaRequired ?? data?.captchaEnabled);
                    const serverSiteKey = typeof data?.captchaSiteKey === 'string' ? data.captchaSiteKey.trim() : '';
                    const resolvedSiteKey = serverSiteKey || (process.env.NEXT_PUBLIC_CAPTCHA_SITE_KEY || '').trim();
                    setSignupEnabled(Boolean(data?.signupEnabled));
                    setCaptchaRequired(required);
                    setCaptchaSiteKey(resolvedSiteKey);
                    setCaptchaProvider(data?.captchaProvider || process.env.NEXT_PUBLIC_CAPTCHA_PROVIDER || 'turnstile');
                    setCaptchaMisconfigured(Boolean(data?.captchaMisconfigured || (required && !resolvedSiteKey)));
                    setCaptchaConfigError(
                        data?.captchaConfigError ||
                            (required && !resolvedSiteKey
                                ? 'CAPTCHA verification is enabled on the server, but NEXT_PUBLIC_CAPTCHA_SITE_KEY is missing.'
                                : '')
                    );
                }
            } catch {
                if (active) setSignupEnabled(false);
            } finally {
                if (active) setCheckingStatus(false);
            }
        };
        check();
        return () => { active = false; };
    }, []);

    useEffect(() => {
        if (!signupEnabled || step !== 'form' || !captchaRequired || !captchaSiteKey || captchaMisconfigured) {
            return;
        }
        const providerCfg = CAPTCHA_PROVIDERS[captchaProvider] || CAPTCHA_PROVIDERS.turnstile;
        let cancelled = false;
        let scriptEl = null;

        const resetContainer = () => {
            setCaptchaToken('');
            try {
                const api = typeof window !== 'undefined' ? window[providerCfg.globalKey] : null;
                if (api && typeof api.reset === 'function' && captchaWidgetIdRef.current !== null) {
                    api.reset(captchaWidgetIdRef.current);
                }
            } catch {
                // Ignore provider widget reset error
            }
        };

        const renderWidget = () => {
            if (cancelled || !captchaContainerRef.current) return;
            const api = typeof window !== 'undefined' ? window[providerCfg.globalKey] : null;
            if (!api || typeof api.render !== 'function') return;
            captchaContainerRef.current.innerHTML = '';
            try {
                if (providerCfg.id === 'recaptcha' && typeof api.ready === 'function') {
                    api.ready(() => {
                        if (cancelled || !captchaContainerRef.current) return;
                        captchaWidgetIdRef.current = api.render(captchaContainerRef.current, {
                            sitekey: captchaSiteKey,
                            callback: (token) => { if (!cancelled) setCaptchaToken(String(token || '')); },
                            'expired-callback': () => { if (!cancelled) setCaptchaToken(''); },
                            'error-callback': () => {
                                if (!cancelled) {
                                    setCaptchaToken('');
                                    setCaptchaLoadError('Verification widget encountered an error. Please reload.');
                                }
                            },
                        });
                    });
                } else {
                    captchaWidgetIdRef.current = api.render(captchaContainerRef.current, {
                        sitekey: captchaSiteKey,
                        callback: (token) => { if (!cancelled) setCaptchaToken(String(token || '')); },
                        'expired-callback': () => { if (!cancelled) setCaptchaToken(''); },
                        'error-callback': () => {
                            if (!cancelled) {
                                setCaptchaToken('');
                                setCaptchaLoadError('Verification widget encountered an error. Please reload.');
                            }
                        },
                    });
                }
                setCaptchaLoadError('');
            } catch {
                setCaptchaLoadError('Could not initialize security verification widget.');
            }
        };

        if (typeof window !== 'undefined' && window[providerCfg.globalKey]) {
            renderWidget();
            return () => {
                cancelled = true;
                resetContainer();
            };
        }

        const existing = typeof document !== 'undefined'
            ? document.querySelector(`script[src="${providerCfg.scriptSrc}"]`)
            : null;
        if (existing) {
            existing.addEventListener('load', renderWidget);
        } else if (typeof document !== 'undefined') {
            scriptEl = document.createElement('script');
            scriptEl.src = providerCfg.scriptSrc;
            scriptEl.async = true;
            scriptEl.defer = true;
            scriptEl.addEventListener('load', renderWidget);
            scriptEl.addEventListener('error', () => {
                if (!cancelled) {
                    setCaptchaLoadError(
                        `Could not load ${providerCfg.label} widget. If CSP is strict, verify script-src & frame-src configuration.`
                    );
                }
            });
            document.head.appendChild(scriptEl);
        }

        return () => {
            cancelled = true;
            if (existing) existing.removeEventListener('load', renderWidget);
            resetContainer();
        };
    }, [signupEnabled, step, captchaRequired, captchaSiteKey, captchaProvider, captchaMisconfigured]);

    const handleSignup = async (e) => {
        e.preventDefault();
        setError('');
        setMessage('');

        const captchaCheck = evaluateClientCaptchaSubmission({
            captchaRequired,
            captchaSiteKey,
            captchaMisconfigured,
            captchaToken,
        });
        if (!captchaCheck.ok) {
            setError(captchaCheck.message);
            return;
        }

        setSubmitting(true);
        try {
            const res = await fetch(`${API_URL}/api/auth/signup`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({
                    cafeName,
                    ownerName,
                    email,
                    phone,
                    password,
                    acceptTerms,
                    ...(captchaRequired ? { captchaToken: captchaCheck.token } : {}),
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Unable to create cafe account');
                if (captchaRequired) {
                    setCaptchaToken('');
                    const providerCfg = CAPTCHA_PROVIDERS[captchaProvider] || CAPTCHA_PROVIDERS.turnstile;
                    const api = typeof window !== 'undefined' ? window[providerCfg.globalKey] : null;
                    if (api && typeof api.reset === 'function' && captchaWidgetIdRef.current !== null) {
                        try { api.reset(captchaWidgetIdRef.current); } catch {}
                    }
                }
                return;
            }
            const slug = data?.cafe?.slug || '';
            setCreatedSlug(slug);
            setStep('verify');
            if (data?.emailDelivered === false) {
                setEmailWarning('Verification email could not be sent right now. Click Resend Code below or open Verify Email in Settings.');
                setMessage('');
            } else {
                setEmailWarning('');
                setMessage(data.message || 'Account created. Enter the 6-digit verification code sent to your email.');
            }
        } catch {
            setError('Failed to submit signup');
        } finally {
            setSubmitting(false);
        }
    };

    const handleVerifyEmail = async (e) => {
        e.preventDefault();
        setVerifying(true);
        setError('');
        try {
            const res = await fetch(`${API_URL}/api/cafe/contact/verify-code`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ code: code.trim() }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Invalid verification code');
                return;
            }
            router.push(`/${createdSlug}/dashboard`);
        } catch {
            setError('Failed to verify email code');
        } finally {
            setVerifying(false);
        }
    };

    const handleResendCode = async () => {
        setResending(true);
        setError('');
        setMessage('');
        setEmailWarning('');
        try {
            const res = await fetch(`${API_URL}/api/cafe/contact/request-code`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ email, phone }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Could not resend verification code');
                return;
            }
            if (data?.delivered === false) {
                setEmailWarning(data.message || 'Email provider unavailable.');
                return;
            }
            setMessage(data.message || 'A fresh verification code was sent to your email.');
        } catch {
            setError('Failed to resend verification code');
        } finally {
            setResending(false);
        }
    };

    return (
        <div className="min-h-screen flex flex-col items-center justify-center bg-cream font-sans p-4">
            <div className="w-full max-w-md bg-white rounded-2xl shadow-xl p-8 border border-wood/10">
                <div className="text-center mb-6">
                    <h1 className="text-3xl font-bold text-wood tracking-tight">Cafe Chaska</h1>
                    <p className="text-dark/60 mt-2 text-sm">
                        {step === 'verify'
                            ? `Verify your email for ${createdSlug}`
                            : 'Start your 14-day free trial (no card required)'}
                    </p>
                </div>

                {checkingStatus ? (
                    <div className="py-8 text-center text-sm text-dark/60">Checking availability...</div>
                ) : !signupEnabled ? (
                    <div className="space-y-4 text-center">
                        <p className="text-sm text-dark/75 bg-cream/60 border border-wood/15 rounded-xl p-4">
                            Self-serve onboarding is not open yet on this deployment. Please sign in with your existing Cafe ID or contact support.
                        </p>
                        <Link
                            href="/login"
                            className="inline-block w-full bg-wood text-cream py-3 rounded-lg font-medium hover:opacity-90"
                        >
                            Go to Login
                        </Link>
                    </div>
                ) : step === 'verify' ? (
                    <form onSubmit={handleVerifyEmail} className="space-y-4">
                        {message && (
                            <div className="bg-green-50 border border-green-200 text-green-800 text-xs rounded-lg p-3">
                                {message}
                            </div>
                        )}
                        {emailWarning && (
                            <div className="bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-lg p-3">
                                {emailWarning}
                            </div>
                        )}
                        <div className="bg-cream/60 border border-wood/15 rounded-lg p-3 text-xs text-dark/80">
                            Your Cafe ID: <strong className="font-mono text-wood">{createdSlug}</strong> (save this for future logins).
                        </div>
                        <div>
                            <label htmlFor="verify-code" className="block text-sm font-medium text-dark/80 mb-1">
                                6-Digit Email Code
                            </label>
                            <input
                                id="verify-code"
                                type="text"
                                inputMode="numeric"
                                maxLength={6}
                                value={code}
                                onChange={(e) => setCode(e.target.value)}
                                className="w-full px-4 py-3 rounded-lg border border-wood/20 focus:border-wood focus:outline-none tracking-[0.35em] text-center font-mono text-lg"
                                placeholder="000000"
                                required
                            />
                        </div>
                        {error && (
                            <div className="text-red-600 text-sm text-center bg-red-50 p-2 rounded">{error}</div>
                        )}
                        <button
                            type="submit"
                            disabled={verifying}
                            className="w-full bg-wood text-cream py-3 rounded-lg font-medium hover:opacity-90 disabled:opacity-60"
                        >
                            {verifying ? 'Verifying...' : 'Verify Email & Open Dashboard'}
                        </button>
                        <div className="flex items-center justify-between text-xs pt-1">
                            <button
                                type="button"
                                disabled={resending}
                                onClick={handleResendCode}
                                className="text-wood font-semibold hover:underline disabled:opacity-50"
                            >
                                {resending ? 'Sending code...' : 'Resend verification code'}
                            </button>
                            <Link href={`/${createdSlug}/verify-email`} className="text-dark/65 hover:text-wood hover:underline">
                                Open verify page
                            </Link>
                        </div>
                    </form>
                ) : (
                    <form onSubmit={handleSignup} className="space-y-4">
                        <div>
                            <label htmlFor="cafeName" className="block text-sm font-medium text-dark/80 mb-1">
                                Cafe Name
                            </label>
                            <input
                                id="cafeName"
                                type="text"
                                value={cafeName}
                                onChange={(e) => setCafeName(e.target.value)}
                                className="w-full px-4 py-2.5 rounded-lg border border-wood/20 bg-cream/30 focus:border-wood focus:outline-none"
                                placeholder="e.g. Brew & Bites"
                                required
                            />
                        </div>

                        <div>
                            <label htmlFor="ownerName" className="block text-sm font-medium text-dark/80 mb-1">
                                Owner Name
                            </label>
                            <input
                                id="ownerName"
                                type="text"
                                value={ownerName}
                                onChange={(e) => setOwnerName(e.target.value)}
                                className="w-full px-4 py-2.5 rounded-lg border border-wood/20 bg-cream/30 focus:border-wood focus:outline-none"
                                placeholder="Your full name"
                                required
                            />
                        </div>

                        <div>
                            <label htmlFor="email" className="block text-sm font-medium text-dark/80 mb-1">
                                Owner Email
                            </label>
                            <input
                                id="email"
                                type="email"
                                autoComplete="email"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                className="w-full px-4 py-2.5 rounded-lg border border-wood/20 bg-cream/30 focus:border-wood focus:outline-none"
                                placeholder="owner@cafe.com"
                                required
                            />
                        </div>

                        <div>
                            <label htmlFor="phone" className="block text-sm font-medium text-dark/80 mb-1">
                                Phone Number
                            </label>
                            <input
                                id="phone"
                                type="tel"
                                autoComplete="tel"
                                value={phone}
                                onChange={(e) => setPhone(e.target.value)}
                                className="w-full px-4 py-2.5 rounded-lg border border-wood/20 bg-cream/30 focus:border-wood focus:outline-none"
                                placeholder="+91 9876543210"
                                required
                            />
                        </div>

                        <div>
                            <label htmlFor="password" className="block text-sm font-medium text-dark/80 mb-1">
                                Password <span className="text-xs text-dark/50">(min 12 chars)</span>
                            </label>
                            <input
                                id="password"
                                type="password"
                                autoComplete="new-password"
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                className="w-full px-4 py-2.5 rounded-lg border border-wood/20 bg-cream/30 focus:border-wood focus:outline-none"
                                placeholder="Use a strong passphrase"
                                required
                            />
                        </div>

                        <label className="flex items-start gap-2.5 text-xs text-dark/75 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={acceptTerms}
                                onChange={(e) => setAcceptTerms(e.target.checked)}
                                className="mt-0.5 rounded border-wood/30"
                                required
                            />
                            <span>
                                I accept the{' '}
                                <Link href="/terms" className="text-wood font-semibold hover:underline">
                                    Terms of Service
                                </Link>{' '}
                                and{' '}
                                <Link href="/privacy" className="text-wood font-semibold hover:underline">
                                    Privacy Policy
                                </Link>
                                .
                            </span>
                        </label>

                        {captchaRequired && (
                            <div className="space-y-2">
                                {captchaMisconfigured || !captchaSiteKey ? (
                                    <div role="alert" className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-3">
                                        {captchaConfigError || 'CAPTCHA is enabled on the server, but client site key configuration is missing.'}
                                    </div>
                                ) : (
                                    <div>
                                        <div ref={captchaContainerRef} className="min-h-[65px] flex items-center justify-center" />
                                        {captchaLoadError && (
                                            <p role="alert" className="text-xs text-red-600 mt-1 text-center">
                                                {captchaLoadError}
                                            </p>
                                        )}
                                    </div>
                                )}
                            </div>
                        )}

                        {error && (
                            <div className="text-red-600 text-sm text-center bg-red-50 p-2 rounded">{error}</div>
                        )}

                        <button
                            type="submit"
                            disabled={submitting || (captchaRequired && (captchaMisconfigured || !captchaSiteKey || !captchaToken))}
                            className="w-full bg-wood text-cream py-3 rounded-lg font-medium hover:opacity-90 disabled:opacity-60"
                        >
                            {submitting ? 'Creating Cafe...' : 'Create Cafe Account'}
                        </button>
                    </form>
                )}

                <div className="mt-5 text-center text-xs text-dark/55">
                    Already registered?{' '}
                    <Link href="/login" className="text-wood font-semibold hover:underline">
                        Sign in
                    </Link>
                </div>

                <LegalFooter className="mt-4 pt-3 border-t border-wood/10 pb-0" />
            </div>
        </div>
    );
}
