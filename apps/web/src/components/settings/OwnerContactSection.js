'use client';

import { useState } from 'react';
import { AlertCircle, CheckCircle2, Mail, ShieldCheck } from 'lucide-react';
import { API_URL } from '@/config';
import { getAuthHeaders } from '@/lib/cafeAuth';

export default function OwnerContactSection({ user, onVerifiedRefresh }) {
    const [draftEmail, setDraftEmail] = useState(null);
    const [draftPhone, setDraftPhone] = useState(null);
    const [code, setCode] = useState('');
    const [codeSent, setCodeSent] = useState(false);
    const [sending, setSending] = useState(false);
    const [verifying, setVerifying] = useState(false);
    const [toast, setToast] = useState(null);

    const emailInput = draftEmail !== null ? draftEmail : (user?.email || '');
    const phoneInput = draftPhone !== null ? draftPhone : (user?.phone || '');
    const isVerified = Boolean(user?.emailVerified) && (draftEmail === null || draftEmail.trim().toLowerCase() === (user?.email || '').toLowerCase());

    const handleSendCode = async (e) => {
        e.preventDefault();
        setToast(null);
        setSending(true);
        try {
            const res = await fetch(`${API_URL}/api/cafe/contact/request-code`, {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ email: emailInput.trim(), phone: phoneInput.trim() }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to send verification code');
            }
            setCodeSent(true);
            setToast({
                type: data.delivered === false ? 'warning' : 'success',
                message: data.message || '6-digit verification code sent (valid 10 minutes).',
            });
            await onVerifiedRefresh?.();
        } catch (err) {
            setToast({ type: 'error', message: err.message || 'Failed to send verification code' });
        } finally {
            setSending(false);
        }
    };

    const handleVerifyCode = async (e) => {
        e.preventDefault();
        setToast(null);
        setVerifying(true);
        try {
            const res = await fetch(`${API_URL}/api/cafe/contact/verify-code`, {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ code: code.trim() }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Invalid verification code');
            }
            setCode('');
            setCodeSent(false);
            setDraftEmail(null);
            setDraftPhone(null);
            setToast({ type: 'success', message: `Verified recovery email: ${data.email}` });
            await onVerifiedRefresh?.();
        } catch (err) {
            setToast({ type: 'error', message: err.message || 'Verification failed' });
        } finally {
            setVerifying(false);
        }
    };

    return (
        <section id="owner-contact" className="bg-white p-6 md:p-8 rounded-2xl shadow-sm border border-wood/10">
            <div className="flex items-center justify-between gap-3 pb-5 mb-6 border-b border-wood/10">
                <div className="flex items-center gap-3">
                    <div className="p-2.5 rounded-xl bg-cream text-wood">
                        <Mail size={20} />
                    </div>
                    <div>
                        <h2 className="text-xl font-bold text-dark">Owner Recovery Email &amp; Contact</h2>
                        <p className="text-xs text-dark/55">
                            Verify your owner email with a 6-digit code to enable self-serve password resets.
                        </p>
                    </div>
                </div>
                {isVerified ? (
                    <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-bold bg-green-100 text-green-700">
                        <ShieldCheck size={14} /> Verified
                    </span>
                ) : (
                    <span className="px-3 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800">
                        Unverified
                    </span>
                )}
            </div>

            {toast && (
                <div
                    role="status"
                    className={`mb-5 px-4 py-3 rounded-xl border flex items-center justify-between gap-3 text-sm font-medium ${
                        toast.type === 'success'
                            ? 'bg-green-50 border-green-200 text-green-800'
                            : toast.type === 'warning'
                                ? 'bg-amber-50 border-amber-300 text-amber-900'
                                : 'bg-red-50 border-red-200 text-red-700'
                    }`}
                >
                    <div className="flex items-center gap-2">
                        {toast.type === 'success'
                            ? <CheckCircle2 size={16} className="shrink-0 text-green-600" />
                            : <AlertCircle size={16} className={`shrink-0 ${toast.type === 'warning' ? 'text-amber-600' : 'text-red-600'}`} />}
                        <span>{toast.message}</span>
                    </div>
                    <button type="button" onClick={() => setToast(null)} className="text-xs underline shrink-0">
                        Dismiss
                    </button>
                </div>
            )}

            <form onSubmit={handleSendCode} className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                        <label htmlFor="owner-email" className="block text-sm font-semibold text-dark/80 mb-1">
                            Owner Email
                        </label>
                        <input
                            id="owner-email"
                            type="email"
                            value={emailInput}
                            onChange={(e) => setDraftEmail(e.target.value)}
                            placeholder="owner@yourcafe.com"
                            required
                            className="w-full px-4 py-3 rounded-xl border border-wood/20 bg-cream/25 text-dark text-sm focus:border-wood focus:outline-none"
                        />
                    </div>
                    <div>
                        <label htmlFor="owner-phone" className="block text-sm font-semibold text-dark/80 mb-1">
                            Phone Number (optional)
                        </label>
                        <input
                            id="owner-phone"
                            type="tel"
                            value={phoneInput}
                            onChange={(e) => setDraftPhone(e.target.value)}
                            placeholder="+91 98765 43210"
                            className="w-full px-4 py-3 rounded-xl border border-wood/20 bg-cream/25 text-dark text-sm focus:border-wood focus:outline-none"
                        />
                    </div>
                </div>
                <div className="flex justify-end">
                    <button
                        type="submit"
                        disabled={sending}
                        className="bg-wood text-cream px-5 py-2.5 rounded-xl font-semibold text-sm hover:opacity-90 disabled:opacity-50"
                    >
                        {sending ? 'Sending Code...' : isVerified ? 'Update & Re-verify Email' : 'Send 6-Digit Verification Code'}
                    </button>
                </div>
            </form>

            {(codeSent || (!isVerified && user?.email)) && (
                <form onSubmit={handleVerifyCode} className="mt-6 pt-5 border-t border-wood/10 flex flex-col sm:flex-row gap-3 items-stretch sm:items-end">
                    <div className="flex-1">
                        <label htmlFor="owner-email-code" className="block text-sm font-semibold text-dark/80 mb-1">
                            Enter 6-Digit Code
                        </label>
                        <input
                            id="owner-email-code"
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            value={code}
                            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            placeholder="123456"
                            required
                            className="w-full px-4 py-2.5 rounded-xl border border-wood/20 bg-cream/25 text-dark font-mono text-sm tracking-widest focus:border-wood focus:outline-none"
                        />
                    </div>
                    <button
                        type="submit"
                        disabled={verifying || code.length !== 6}
                        className="bg-dark text-white px-6 py-2.5 rounded-xl font-semibold text-sm hover:bg-wood disabled:opacity-50"
                    >
                        {verifying ? 'Verifying...' : 'Verify Email'}
                    </button>
                </form>
            )}
        </section>
    );
}
