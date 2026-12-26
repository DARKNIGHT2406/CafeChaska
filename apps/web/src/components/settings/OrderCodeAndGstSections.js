'use client';

import { useState } from 'react';
import { ReceiptText } from 'lucide-react';
import { API_URL } from '@/config';
import { getAuthHeaders } from '@/lib/cafeAuth';
import { GSTIN_REGEX } from '@/lib/gst';

export default function OrderCodeAndGstSections({
    cafeSlug,
    cafe,
    loading,
    dailyOrderCode,
    onDailyOrderCodeChange,
    onRefreshCafe,
}) {
    const [orderCodeSaving, setOrderCodeSaving] = useState(false);
    const [orderCodeToast, setOrderCodeToast] = useState(null);

    const [draftGstEnabled, setDraftGstEnabled] = useState(null);
    const [draftGstin, setDraftGstin] = useState(null);
    const [draftGstRate, setDraftGstRate] = useState(null);
    const [gstSaving, setGstSaving] = useState(false);
    const [gstToast, setGstToast] = useState(null);
    const [recipeSaving, setRecipeSaving] = useState(false);
    const [recipeToast, setRecipeToast] = useState(null);

    const gstEnabledInput = draftGstEnabled !== null ? draftGstEnabled : Boolean(cafe?.gstEnabled);
    const gstinInput = draftGstin !== null ? draftGstin : (cafe?.gstin || '');
    const gstRateInput = draftGstRate !== null ? draftGstRate : String(cafe?.gstRate ?? 5);

    const handleToggleOrderCode = async () => {
        if (orderCodeSaving) return;
        const nextEnabled = !cafe?.orderCodeEnabled;
        setOrderCodeSaving(true);
        setOrderCodeToast(null);
        try {
            const res = await fetch(`${API_URL}/api/cafe/settings`, {
                method: 'PATCH',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ cafeId: cafeSlug, orderCodeEnabled: nextEnabled }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to update order code setting');
            }
            onDailyOrderCodeChange(data?.dailyOrderCode || null);
            await onRefreshCafe();
            setOrderCodeToast({
                type: 'success',
                message: nextEnabled
                    ? "Daily 4-digit counter order code enabled. Display today's code inside the cafe."
                    : 'Daily 4-digit counter order code disabled.',
            });
        } catch (err) {
            setOrderCodeToast({
                type: 'error',
                message: err.message || 'Failed to update order code setting',
            });
        } finally {
            setOrderCodeSaving(false);
        }
    };

    const handleToggleRecipeInventory = async () => {
        if (recipeSaving) return;
        const nextEnabled = !cafe?.recipeInventoryEnabled;
        setRecipeSaving(true);
        setRecipeToast(null);
        try {
            const res = await fetch(`${API_URL}/api/cafe/settings`, {
                method: 'PATCH',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ cafeId: cafeSlug, recipeInventoryEnabled: nextEnabled }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to update recipe inventory setting');
            }
            await onRefreshCafe();
            setRecipeToast({
                type: 'success',
                message: nextEnabled
                    ? 'Recipe-based auto-deduction enabled. Configure ingredients & SOPs in Inventory.'
                    : 'Recipe-based auto-deduction disabled (manual daily register remains available).',
            });
        } catch (err) {
            setRecipeToast({
                type: 'error',
                message: err.message || 'Failed to update recipe inventory setting',
            });
        } finally {
            setRecipeSaving(false);
        }
    };

    const handleSaveGst = async (e) => {
        e.preventDefault();
        if (gstSaving) return;
        setGstToast(null);
        const normalizedGstin = gstinInput.trim().toUpperCase().replace(/[^0-9A-Z]/g, '');
        const numericRate = Number(gstRateInput);
        if (!Number.isFinite(numericRate) || numericRate < 0 || numericRate > 28) {
            setGstToast({ type: 'error', message: 'GST rate must be between 0% and 28%.' });
            return;
        }
        if (gstEnabledInput && !GSTIN_REGEX.test(normalizedGstin)) {
            setGstToast({ type: 'error', message: 'Enter a valid 15-character GSTIN (e.g. 29ABCDE1234F1Z5) to enable GST billing.' });
            return;
        }

        setGstSaving(true);
        try {
            const res = await fetch(`${API_URL}/api/cafe/settings`, {
                method: 'PATCH',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({
                    cafeId: cafeSlug,
                    gstEnabled: Boolean(gstEnabledInput),
                    gstin: normalizedGstin,
                    gstRate: numericRate,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to update GST settings');
            }
            setDraftGstEnabled(null);
            setDraftGstin(null);
            setDraftGstRate(null);
            await onRefreshCafe();
            setGstToast({
                type: 'success',
                message: data?.cafe?.gstEnabled
                    ? `GST-inclusive billing enabled (${data.cafe.gstRate}% • GSTIN ${data.cafe.gstin}).`
                    : 'GST billing disabled.',
            });
        } catch (err) {
            setGstToast({ type: 'error', message: err.message || 'Failed to update GST settings' });
        } finally {
            setGstSaving(false);
        }
    };

    return (
        <>
            <section className="bg-white p-6 md:p-8 rounded-2xl shadow-sm border border-wood/10">
                <div className="flex flex-wrap items-center justify-between gap-4 pb-5 mb-5 border-b border-wood/10">
                    <div>
                        <h2 className="text-xl font-bold text-dark">Counter Order Protection (Daily Code)</h2>
                        <p className="text-xs text-dark/55 mt-0.5">
                            Optionally require a daily 4-digit code (rotates at midnight IST) for Pay-at-Counter QR orders to block fake orders from saved QR links.
                        </p>
                    </div>
                    <button
                        type="button"
                        role="switch"
                        aria-checked={Boolean(cafe?.orderCodeEnabled)}
                        disabled={loading || orderCodeSaving}
                        onClick={handleToggleOrderCode}
                        className={`px-4 py-2 rounded-xl text-xs font-bold transition-colors border disabled:opacity-50 ${
                            cafe?.orderCodeEnabled
                                ? 'bg-green-600 text-white border-green-600 hover:bg-green-700'
                                : 'bg-cream text-wood border-wood/25 hover:bg-wood/10'
                        }`}
                    >
                        {orderCodeSaving
                            ? 'Updating...'
                            : cafe?.orderCodeEnabled
                                ? 'Enabled (Click to Disable)'
                                : 'Disabled (Click to Enable)'}
                    </button>
                </div>

                {orderCodeToast && (
                    <div
                        role="status"
                        className={`mb-4 px-4 py-3 rounded-xl border text-xs font-medium ${
                            orderCodeToast.type === 'success'
                                ? 'bg-green-50 border-green-200 text-green-800'
                                : 'bg-red-50 border-red-200 text-red-700'
                        }`}
                    >
                        {orderCodeToast.message}
                    </div>
                )}

                {cafe?.orderCodeEnabled && dailyOrderCode ? (
                    <div className="bg-cream/60 border border-wood/15 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <p className="text-xs font-bold uppercase tracking-wider text-wood">Today&apos;s Cafe Order Code (IST)</p>
                            <p className="text-xs text-dark/60 mt-0.5">Display this code on your counter or tent cards for dine-in counter orders.</p>
                        </div>
                        <span className="text-2xl font-mono font-extrabold tracking-[0.25em] bg-white text-dark px-4 py-2 rounded-xl border border-wood/20 shadow-sm">
                            {dailyOrderCode}
                        </span>
                    </div>
                ) : (
                    <p className="text-xs text-dark/50">
                        Currently off by default. Customers can place counter orders without entering a daily code.
                    </p>
                )}
            </section>

            <section className="bg-white p-6 md:p-8 rounded-2xl shadow-sm border border-wood/10">
                <div className="flex flex-wrap items-center justify-between gap-4 pb-5 mb-6 border-b border-wood/10">
                    <div className="flex items-center gap-3">
                        <div className="p-2.5 rounded-xl bg-cream text-wood">
                            <ReceiptText size={20} />
                        </div>
                        <div>
                            <h2 className="text-xl font-bold text-dark">GST &amp; Printable Bills</h2>
                            <p className="text-xs text-dark/55">
                                Menu prices stay GST-inclusive. Enable GST breakdown (CGST + SGST) with your GSTIN on customer bills.
                            </p>
                        </div>
                    </div>
                    <span className={`px-3 py-1 rounded-full text-xs font-bold ${cafe?.gstEnabled ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'}`}>
                        {cafe?.gstEnabled ? `GST On (${cafe.gstRate}%)` : 'GST Off'}
                    </span>
                </div>

                {gstToast && (
                    <div
                        role="status"
                        className={`mb-5 px-4 py-3 rounded-xl border text-xs font-medium ${
                            gstToast.type === 'success'
                                ? 'bg-green-50 border-green-200 text-green-800'
                                : 'bg-red-50 border-red-200 text-red-700'
                        }`}
                    >
                        {gstToast.message}
                    </div>
                )}

                <form onSubmit={handleSaveGst} className="space-y-4">
                    <div className="flex items-center justify-between p-4 rounded-xl bg-cream/40 border border-wood/15">
                        <div>
                            <p className="text-sm font-semibold text-dark">Show GST Breakdown on Bills</p>
                            <p className="text-xs text-dark/55">Off by default. Splits existing GST-inclusive totals into taxable amount + CGST/SGST.</p>
                        </div>
                        <button
                            type="button"
                            role="switch"
                            aria-checked={Boolean(gstEnabledInput)}
                            disabled={loading || gstSaving}
                            onClick={() => {
                                setDraftGstEnabled(!gstEnabledInput);
                                if (gstToast) setGstToast(null);
                            }}
                            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                                gstEnabledInput
                                    ? 'bg-green-600 text-white border-green-600'
                                    : 'bg-white text-dark/70 border-wood/25'
                            }`}
                        >
                            {gstEnabledInput ? 'Enabled' : 'Disabled'}
                        </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label htmlFor="gstin-input" className="block text-sm font-semibold text-dark/80 mb-1.5">
                                Cafe GSTIN (15 characters)
                            </label>
                            <input
                                id="gstin-input"
                                type="text"
                                maxLength={15}
                                value={gstinInput}
                                disabled={loading || gstSaving}
                                onChange={(e) => {
                                    setDraftGstin(e.target.value.toUpperCase());
                                    if (gstToast) setGstToast(null);
                                }}
                                placeholder="e.g. 29ABCDE1234F1Z5"
                                className="w-full px-4 py-2.5 rounded-xl border border-wood/20 focus:border-wood focus:outline-none bg-cream/20 text-dark font-mono text-sm uppercase"
                            />
                        </div>
                        <div>
                            <label htmlFor="gst-rate-select" className="block text-sm font-semibold text-dark/80 mb-1.5">
                                Inclusive GST Rate (%)
                            </label>
                            <select
                                id="gst-rate-select"
                                value={gstRateInput}
                                disabled={loading || gstSaving}
                                onChange={(e) => {
                                    setDraftGstRate(e.target.value);
                                    if (gstToast) setGstToast(null);
                                }}
                                className="w-full px-4 py-2.5 rounded-xl border border-wood/20 focus:border-wood focus:outline-none bg-cream/20 text-dark font-medium text-sm"
                            >
                                <option value="0">0% (Exempt / Nil)</option>
                                <option value="5">5% (CGST 2.5% + SGST 2.5%)</option>
                                <option value="12">12% (CGST 6% + SGST 6%)</option>
                                <option value="18">18% (CGST 9% + SGST 9%)</option>
                                <option value="28">28% (CGST 14% + SGST 14%)</option>
                            </select>
                        </div>
                    </div>

                    <div className="flex justify-end">
                        <button
                            type="submit"
                            disabled={loading || gstSaving}
                            className="bg-wood text-cream px-5 py-2.5 rounded-xl font-semibold text-sm hover:opacity-90 transition-opacity disabled:opacity-50"
                        >
                            {gstSaving ? 'Saving GST...' : 'Save GST Settings'}
                        </button>
                    </div>
                </form>
            </section>

            <section className="bg-white p-6 md:p-8 rounded-2xl shadow-sm border border-wood/10">
                <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                        <h2 className="text-xl font-bold text-dark">Recipe (SOP) Auto-Inventory Deduction</h2>
                        <p className="text-xs text-dark/55 mt-0.5">
                            Optional: automatically deduct raw material stock using menu SOP recipes when orders are paid/completed. Leave OFF for manual daily stock only.
                        </p>
                    </div>
                    <button
                        type="button"
                        role="switch"
                        aria-checked={Boolean(cafe?.recipeInventoryEnabled)}
                        disabled={loading || recipeSaving}
                        onClick={handleToggleRecipeInventory}
                        className={`px-4 py-2 rounded-xl text-xs font-bold border transition-colors ${
                            cafe?.recipeInventoryEnabled
                                ? 'bg-green-600 text-white border-green-600'
                                : 'bg-cream text-dark border-wood/20 hover:bg-wood hover:text-cream'
                        }`}
                    >
                        {recipeSaving
                            ? 'Updating...'
                            : cafe?.recipeInventoryEnabled
                                ? 'Enabled (Auto-Deduct ON)'
                                : 'Enable Auto-Deduction'}
                    </button>
                </div>
                {recipeToast && (
                    <div
                        role="status"
                        className={`mt-4 px-4 py-2.5 rounded-xl border text-xs font-medium ${
                            recipeToast.type === 'success'
                                ? 'bg-green-50 border-green-200 text-green-800'
                                : 'bg-red-50 border-red-200 text-red-700'
                        }`}
                    >
                        {recipeToast.message}
                    </div>
                )}
            </section>
        </>
    );
}
