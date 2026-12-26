'use client';

import { useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Store, Trash2, Upload } from 'lucide-react';
import CafeBrandLogo from '@/components/CafeBrandLogo';
import { MAX_CAFE_ADDRESS_LENGTH, MAX_CAFE_NAME_LENGTH, validateCafeAddress, validateCafeName } from '@/lib/cafeValidation';
import { prepareCompressedLogo, uploadLogoAsset } from '@/lib/logoUpload';

export default function ProfileBrandingSection({ cafeSlug, cafe, loading, onUpdateCafeProfile }) {
    const currentName = cafe?.name || cafeSlug;
    const currentAddress = cafe?.address || '';
    const currentLogoUrl = cafe?.logoUrl || null;

    const [draftName, setDraftName] = useState(null);
    const [draftAddress, setDraftAddress] = useState(null);
    const [draftLogoUrl, setDraftLogoUrl] = useState(undefined);
    const [pendingLogo, setPendingLogo] = useState(null);
    const [logoProcessing, setLogoProcessing] = useState(false);
    const [logoError, setLogoError] = useState('');
    const [saving, setSaving] = useState(false);
    const [toast, setToast] = useState(null);
    const logoInputRef = useRef(null);

    const inputValue = draftName !== null ? draftName : currentName;
    const trimmedInput = inputValue.trim();
    const isNameUnchanged = trimmedInput === currentName.trim();
    const addressValue = draftAddress !== null ? draftAddress : currentAddress;
    const trimmedAddress = addressValue.trim();
    const isAddressChanged = draftAddress !== null && trimmedAddress !== currentAddress.trim();
    const previewLogoUrl = draftLogoUrl !== undefined ? (draftLogoUrl || null) : currentLogoUrl;
    const isLogoChanged = draftLogoUrl !== undefined && (previewLogoUrl || null) !== currentLogoUrl;
    const isDisabled = loading || saving || logoProcessing || trimmedInput.length === 0 || (isNameUnchanged && !isAddressChanged && !isLogoChanged);

    const handleLogoFileChange = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setLogoError('');
        setToast(null);
        setLogoProcessing(true);
        try {
            const compressed = await prepareCompressedLogo(file);
            setPendingLogo(compressed);
            setDraftLogoUrl(compressed.dataUrl);
        } catch (err) {
            setLogoError(err.message || 'Failed to process logo image');
        } finally {
            setLogoProcessing(false);
            if (e.target) e.target.value = '';
        }
    };

    const handleRemoveLogo = () => {
        setLogoError('');
        setToast(null);
        setPendingLogo(null);
        setDraftLogoUrl('');
        if (logoInputRef.current) logoInputRef.current.value = '';
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        setToast(null);
        setLogoError('');

        const check = validateCafeName(inputValue);
        if (!check.valid) {
            setToast({ type: 'error', message: check.error });
            return;
        }
        const addrCheck = validateCafeAddress(addressValue);
        if (!addrCheck.valid) {
            setToast({ type: 'error', message: addrCheck.error });
            return;
        }

        setSaving(true);
        try {
            let finalLogoUrl;
            if (isLogoChanged) {
                if (pendingLogo) {
                    finalLogoUrl = await uploadLogoAsset({
                        cafeSlug: cafe?.slug || cafeSlug,
                        compressed: pendingLogo,
                    });
                } else {
                    finalLogoUrl = previewLogoUrl || null;
                }
            }

            const updated = await onUpdateCafeProfile({
                name: check.name,
                ...(isAddressChanged ? { address: addrCheck.address } : {}),
                ...(isLogoChanged ? { logoUrl: finalLogoUrl } : {}),
            });
            setDraftName(null);
            setDraftAddress(null);
            setDraftLogoUrl(undefined);
            setPendingLogo(null);
            setToast({
                type: 'success',
                message: isLogoChanged
                    ? `Branding updated for "${updated?.name || check.name}"`
                    : `Cafe name updated to "${updated?.name || check.name}"`,
            });
        } catch (err) {
            setToast({
                type: 'error',
                message: err.message || 'Failed to save changes',
            });
        } finally {
            setSaving(false);
        }
    };

    return (
        <>
            {toast && (
                <div
                    role="status"
                    className={`px-4 py-3 rounded-xl border flex items-center justify-between gap-3 text-sm font-medium ${toast.type === 'success'
                        ? 'bg-green-50 border-green-200 text-green-800'
                        : 'bg-red-50 border-red-200 text-red-700'
                        }`}
                >
                    <div className="flex items-center gap-2">
                        {toast.type === 'success'
                            ? <CheckCircle2 size={16} className="text-green-600 shrink-0" />
                            : <AlertCircle size={16} className="text-red-600 shrink-0" />}
                        <span>{toast.message}</span>
                    </div>
                    <button
                        type="button"
                        onClick={() => setToast(null)}
                        className="text-xs opacity-70 hover:opacity-100"
                    >
                        Dismiss
                    </button>
                </div>
            )}

            <section className="bg-white p-6 md:p-8 rounded-2xl shadow-sm border border-wood/10">
                <div className="flex items-center gap-3 pb-5 mb-6 border-b border-wood/10">
                    <div className="p-2.5 rounded-xl bg-cream text-wood">
                        <Store size={20} />
                    </div>
                    <div>
                        <h2 className="text-xl font-bold text-dark">Cafe Profile &amp; Branding</h2>
                        <p className="text-xs text-dark/50">
                            Customize the display name shown in your dashboard, sidebar, and customer QR menus.
                        </p>
                    </div>
                </div>

                <form onSubmit={handleSubmit} className="space-y-6">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-start">
                        <div className="bg-cream/40 border border-wood/15 rounded-2xl p-4 flex flex-col items-center text-center gap-3">
                            <CafeBrandLogo
                                logoUrl={previewLogoUrl}
                                cafeName={trimmedInput || currentName}
                                sizeClass="w-20 h-20"
                                textClass="text-2xl"
                                shapeClass="rounded-2xl"
                            />
                            <div className="space-y-2 w-full">
                                <input
                                    ref={logoInputRef}
                                    id="cafe-logo-input"
                                    type="file"
                                    accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                                    disabled={loading || saving || logoProcessing}
                                    onChange={handleLogoFileChange}
                                    className="sr-only"
                                />
                                <label
                                    htmlFor="cafe-logo-input"
                                    className={`w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border border-wood/25 bg-white text-wood hover:bg-cream transition-colors cursor-pointer ${loading || saving || logoProcessing ? 'opacity-50 pointer-events-none' : ''}`}
                                >
                                    <Upload size={14} />
                                    {logoProcessing
                                        ? 'Processing...'
                                        : previewLogoUrl
                                            ? 'Change Logo'
                                            : 'Upload Logo'}
                                </label>
                                {previewLogoUrl && (
                                    <button
                                        type="button"
                                        disabled={loading || saving || logoProcessing}
                                        onClick={handleRemoveLogo}
                                        className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 transition-colors disabled:opacity-50"
                                    >
                                        <Trash2 size={13} />
                                        Remove Logo
                                    </button>
                                )}
                                <p className="text-[11px] text-dark/50">
                                    PNG, JPG, WEBP • Max 2MB
                                </p>
                                {logoError && (
                                    <p role="alert" className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5 text-left">
                                        {logoError}
                                    </p>
                                )}
                            </div>
                        </div>

                        <div className="md:col-span-2 space-y-5">
                            <div>
                                <div className="flex items-center justify-between mb-1.5">
                                    <label htmlFor="cafe-name" className="block text-sm font-semibold text-dark/80">
                                        Cafe Display Name
                                    </label>
                                    <span className="text-xs text-dark/45">
                                        {inputValue.length}/{MAX_CAFE_NAME_LENGTH}
                                    </span>
                                </div>
                                <input
                                    id="cafe-name"
                                    type="text"
                                    maxLength={MAX_CAFE_NAME_LENGTH}
                                    value={inputValue}
                                    disabled={loading || saving}
                                    onChange={(e) => {
                                        setDraftName(e.target.value);
                                        if (toast) setToast(null);
                                    }}
                                    placeholder="e.g. Brew & Bites"
                                    className="w-full px-4 py-3 rounded-xl border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none transition-all bg-cream/25 text-dark font-medium disabled:opacity-60"
                                    required
                                />
                                <p className="mt-1.5 text-xs text-dark/50">
                                    Updates your sidebar, mobile header, QR menu, and browser tab immediately.
                                </p>
                            </div>

                            <div>
                                <div className="flex items-center justify-between mb-1.5">
                                    <label htmlFor="cafe-address" className="block text-sm font-semibold text-dark/80">
                                        Cafe Address <span className="font-normal text-dark/50">(shown on printed bills)</span>
                                    </label>
                                    <span className="text-xs text-dark/45">
                                        {addressValue.length}/{MAX_CAFE_ADDRESS_LENGTH}
                                    </span>
                                </div>
                                <input
                                    id="cafe-address"
                                    type="text"
                                    maxLength={MAX_CAFE_ADDRESS_LENGTH}
                                    value={addressValue}
                                    disabled={loading || saving}
                                    onChange={(e) => {
                                        setDraftAddress(e.target.value);
                                        if (toast) setToast(null);
                                    }}
                                    placeholder="e.g. 12 MG Road, Indiranagar, Bengaluru"
                                    className="w-full px-4 py-3 rounded-xl border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none transition-all bg-cream/25 text-dark text-sm disabled:opacity-60"
                                />
                            </div>

                            <div>
                                <label htmlFor="cafe-code" className="block text-sm font-semibold text-dark/80 mb-1.5">
                                    Cafe Code / Route Identifier
                                </label>
                                <input
                                    id="cafe-code"
                                    type="text"
                                    value={cafe?.slug || cafeSlug}
                                    readOnly
                                    disabled
                                    className="w-full px-4 py-3 rounded-xl border border-wood/10 bg-gray-50 text-dark/60 font-mono text-sm cursor-not-allowed"
                                />
                                <p className="mt-1.5 text-xs text-dark/45">
                                    Your Cafe Code stays fixed so printed table QR codes and dashboard URLs remain valid.
                                </p>
                            </div>
                        </div>
                    </div>

                    <div className="pt-2 flex items-center justify-end gap-3">
                        {(!isNameUnchanged || isAddressChanged || isLogoChanged) && (
                            <button
                                type="button"
                                disabled={saving || logoProcessing}
                                onClick={() => {
                                    setDraftName(null);
                                    setDraftAddress(null);
                                    setDraftLogoUrl(undefined);
                                    setPendingLogo(null);
                                    setLogoError('');
                                    setToast(null);
                                    if (logoInputRef.current) logoInputRef.current.value = '';
                                }}
                                className="px-5 py-2.5 rounded-xl border border-wood/20 text-sm font-medium text-dark/70 hover:bg-cream/50 transition-colors disabled:opacity-50"
                            >
                                Reset
                            </button>
                        )}
                        <button
                            type="submit"
                            disabled={isDisabled}
                            className="bg-wood text-cream px-6 py-2.5 rounded-xl font-semibold text-sm hover:opacity-90 transition-all active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {saving ? 'Saving...' : 'Save Changes'}
                        </button>
                    </div>
                </form>
            </section>
        </>
    );
}
