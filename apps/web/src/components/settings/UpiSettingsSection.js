'use client';

import { useState } from 'react';
import Image from 'next/image';
import { AlertCircle, CheckCircle2, ExternalLink, QrCode } from 'lucide-react';
import { API_URL } from '@/config';
import { getAuthHeaders } from '@/lib/cafeAuth';
import { UPI_ID_REGEX } from '@/lib/upi';

export default function UpiSettingsSection({ cafeSlug, cafe, previewUpi, onPreviewChange, onRefreshCafe }) {
    const currentName = cafe?.name || cafeSlug;
    const [draftUpiId, setDraftUpiId] = useState(null);
    const [draftUpiPayee, setDraftUpiPayee] = useState(null);
    const [upiPassword, setUpiPassword] = useState('');
    const [upiSaving, setUpiSaving] = useState(false);
    const [upiToast, setUpiToast] = useState(null);

    const upiIdInput = draftUpiId !== null ? draftUpiId : (cafe?.upiId || '');
    const upiPayeeInput = draftUpiPayee !== null ? draftUpiPayee : (cafe?.upiPayeeName || currentName);

    const handleUpiSubmit = async (e) => {
        e.preventDefault();
        setUpiToast(null);

        const normalizedUpi = upiIdInput.trim().toLowerCase();
        if (normalizedUpi && !UPI_ID_REGEX.test(normalizedUpi)) {
            setUpiToast({ type: 'error', message: 'Enter a valid UPI ID (e.g. yourcafe@okaxis or name@upi)' });
            return;
        }
        if (!upiPassword) {
            setUpiToast({ type: 'error', message: 'Enter your current password to save UPI settings' });
            return;
        }

        setUpiSaving(true);
        try {
            const res = await fetch(`${API_URL}/api/cafe/upi`, {
                method: 'PATCH',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({
                    cafeId: cafeSlug,
                    upiId: normalizedUpi,
                    upiPayeeName: upiPayeeInput.trim(),
                    currentPassword: upiPassword,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to update UPI settings');
            }
            setUpiPassword('');
            setDraftUpiId(null);
            setDraftUpiPayee(null);
            onPreviewChange(data?.previewUpi || null);
            await onRefreshCafe();
            setUpiToast({
                type: 'success',
                message: data?.cafe?.upiId
                    ? `Online UPI payments enabled for ${data.cafe.upiId}`
                    : 'Online UPI payments disabled',
            });
        } catch (err) {
            setUpiToast({ type: 'error', message: err.message || 'Failed to update UPI settings' });
        } finally {
            setUpiSaving(false);
        }
    };

    return (
        <section className="bg-white p-6 md:p-8 rounded-2xl shadow-sm border border-wood/10">
            <div className="flex items-center justify-between gap-3 pb-5 mb-6 border-b border-wood/10">
                <div className="flex items-center gap-3">
                    <div className="p-2.5 rounded-xl bg-cream text-wood">
                        <QrCode size={20} />
                    </div>
                    <div>
                        <h2 className="text-xl font-bold text-dark">UPI Online Payments</h2>
                        <p className="text-xs text-dark/55">
                            Enter a <strong>Business / Merchant UPI ID</strong> so customers can scan QR or copy your UPI ID and submit their 12-digit UTR. Staff must verify and click &ldquo;Payment received&rdquo; before any order is marked paid.
                        </p>
                    </div>
                </div>
                <span className={`px-3 py-1 rounded-full text-xs font-bold ${cafe?.upiEnabled || upiIdInput.trim() ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'}`}>
                    {cafe?.upiEnabled ? 'Enabled' : 'Counter Only'}
                </span>
            </div>

            {upiToast && (
                <div
                    role="status"
                    className={`mb-5 px-4 py-3 rounded-xl border flex items-center justify-between gap-3 text-sm font-medium ${upiToast.type === 'success'
                        ? 'bg-green-50 border-green-200 text-green-800'
                        : 'bg-red-50 border-red-200 text-red-700'
                        }`}
                >
                    <div className="flex items-center gap-2">
                        {upiToast.type === 'success'
                            ? <CheckCircle2 size={16} className="text-green-600 shrink-0" />
                            : <AlertCircle size={16} className="text-red-600 shrink-0" />}
                        <span>{upiToast.message}</span>
                    </div>
                    <button
                        type="button"
                        onClick={() => setUpiToast(null)}
                        className="text-xs opacity-70 hover:opacity-100"
                    >
                        Dismiss
                    </button>
                </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-start">
                <form onSubmit={handleUpiSubmit} className="md:col-span-2 space-y-4">
                    <div>
                        <label htmlFor="upi-id" className="block text-sm font-semibold text-dark/80 mb-1.5">
                            Merchant / Business UPI ID (VPA)
                        </label>
                        <input
                            id="upi-id"
                            type="text"
                            placeholder="e.g. mycafe@okbizaxis or merchant@paytm (blank to disable)"
                            value={upiIdInput}
                            disabled={upiSaving}
                            onChange={(e) => setDraftUpiId(e.target.value)}
                            className="w-full px-4 py-3 rounded-xl border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none bg-cream/25 text-dark font-mono text-sm"
                        />
                        <p className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-2 leading-snug">
                            <strong>Use a Business / Merchant UPI ID</strong> (Google Pay for Business, PhonePe Business, Paytm for Business, or bank merchant VPA). Personal savings UPI IDs are often blocked by bank risk policies during mobile checkout. Leave blank to accept counter payments only.
                        </p>
                    </div>

                    <div>
                        <label htmlFor="upi-payee-name" className="block text-sm font-semibold text-dark/80 mb-1.5">
                            Payee Display Name
                        </label>
                        <input
                            id="upi-payee-name"
                            type="text"
                            maxLength={50}
                            placeholder={currentName}
                            value={upiPayeeInput}
                            disabled={upiSaving}
                            onChange={(e) => setDraftUpiPayee(e.target.value)}
                            className="w-full px-4 py-3 rounded-xl border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none bg-cream/25 text-dark text-sm"
                        />
                    </div>

                    <div>
                        <label htmlFor="upi-current-password" className="block text-sm font-semibold text-dark/80 mb-1.5">
                            Current Password (required to update UPI ID)
                        </label>
                        <input
                            id="upi-current-password"
                            type="password"
                            value={upiPassword}
                            disabled={upiSaving}
                            onChange={(e) => setUpiPassword(e.target.value)}
                            placeholder="Enter admin password to confirm"
                            className="w-full px-4 py-3 rounded-xl border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none bg-cream/25 text-dark text-sm"
                            required
                        />
                    </div>

                    <div className="pt-2 flex justify-end">
                        <button
                            type="submit"
                            disabled={upiSaving || !upiPassword}
                            className="bg-wood text-cream px-6 py-2.5 rounded-xl font-semibold text-sm hover:opacity-90 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {upiSaving ? 'Saving...' : 'Save UPI Settings'}
                        </button>
                    </div>
                </form>

                <div className="bg-cream/50 border border-wood/15 rounded-2xl p-4 text-center space-y-3">
                    <p className="text-xs font-bold uppercase tracking-wider text-wood">Test Preview QR (₹1)</p>
                    {previewUpi?.qrCodeData ? (
                        <>
                            <Image
                                src={previewUpi.qrCodeData}
                                alt="Preview UPI test QR code"
                                width={160}
                                height={160}
                                unoptimized
                                className="w-40 h-40 mx-auto rounded-xl bg-white p-2 border border-wood/10"
                            />
                            <div className="text-xs text-dark/70 space-y-0.5 break-all">
                                <p className="font-mono font-semibold text-dark">{previewUpi.upiId}</p>
                                <p>{previewUpi.payeeName}</p>
                            </div>
                            <a
                                href={previewUpi.upiUri}
                                className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-wood hover:underline"
                            >
                                <ExternalLink size={13} />
                                Test ₹1 in UPI app
                            </a>
                        </>
                    ) : (
                        <p className="text-xs text-dark/50 py-8">
                            Save a UPI ID to preview a ₹1 test QR and verify deposits reach your bank account.
                        </p>
                    )}
                </div>
            </div>
        </section>
    );
}
