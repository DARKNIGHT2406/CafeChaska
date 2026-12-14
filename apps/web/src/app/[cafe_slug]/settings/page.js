'use client';

import { use, useEffect, useRef, useState } from 'react';
import { CheckCircle2, AlertCircle, ExternalLink, Eye, EyeOff, KeyRound, QrCode, ReceiptText, Store, Trash2, Upload } from 'lucide-react';
import CafeBrandLogo from '@/components/CafeBrandLogo';
import { API_URL } from '@/config';
import { useCafe } from '@/context/CafeContext';
import { getAuthHeaders } from '@/lib/cafeAuth';
import { MAX_CAFE_NAME_LENGTH, validateCafeName } from '@/lib/cafeValidation';
import { prepareCompressedLogo, uploadLogoAsset } from '@/lib/logoUpload';
import {
    getUtf8ByteLength,
    MAX_PASSWORD_BCRYPT_BYTES,
    MIN_PASSWORD_LENGTH,
    validateNewPassword,
} from '@/lib/passwordPolicy';

const CLIENT_UPI_ID_REGEX = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,64}$/;

export default function SettingsPage({ params }) {
    const { cafe_slug } = use(params);
    const { cafe, loading, updateCafeProfile, refreshCafe } = useCafe();

    const currentName = cafe?.name || cafe_slug;
    const currentLogoUrl = cafe?.logoUrl || null;
    const [draftName, setDraftName] = useState(null);
    const [draftLogoUrl, setDraftLogoUrl] = useState(undefined);
    const [pendingLogo, setPendingLogo] = useState(null);
    const [logoProcessing, setLogoProcessing] = useState(false);
    const [logoError, setLogoError] = useState('');
    const logoInputRef = useRef(null);
    const [saving, setSaving] = useState(false);
    const [toast, setToast] = useState(null);

    const [draftUpiId, setDraftUpiId] = useState(null);
    const [draftUpiPayee, setDraftUpiPayee] = useState(null);
    const [upiPassword, setUpiPassword] = useState('');
    const [upiSaving, setUpiSaving] = useState(false);
    const [upiToast, setUpiToast] = useState(null);
    const [previewUpi, setPreviewUpi] = useState(null);
    const [dailyOrderCode, setDailyOrderCode] = useState(null);
    const [orderCodeSaving, setOrderCodeSaving] = useState(false);
    const [orderCodeToast, setOrderCodeToast] = useState(null);

    const [draftGstEnabled, setDraftGstEnabled] = useState(null);
    const [draftGstin, setDraftGstin] = useState(null);
    const [draftGstRate, setDraftGstRate] = useState(null);
    const [gstSaving, setGstSaving] = useState(false);
    const [gstToast, setGstToast] = useState(null);

    const gstEnabledInput = draftGstEnabled !== null ? draftGstEnabled : Boolean(cafe?.gstEnabled);
    const gstinInput = draftGstin !== null ? draftGstin : (cafe?.gstin || '');
    const gstRateInput = draftGstRate !== null ? draftGstRate : String(cafe?.gstRate ?? 5);

    const upiIdInput = draftUpiId !== null ? draftUpiId : (cafe?.upiId || '');
    const upiPayeeInput = draftUpiPayee !== null ? draftUpiPayee : (cafe?.upiPayeeName || currentName);

    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [showCurrentPassword, setShowCurrentPassword] = useState(false);
    const [showNewPassword, setShowNewPassword] = useState(false);
    const [showConfirmPassword, setShowConfirmPassword] = useState(false);
    const [passwordSaving, setPasswordSaving] = useState(false);
    const [passwordToast, setPasswordToast] = useState(null);

    useEffect(() => {
        let active = true;
        const loadSettingsPreview = async () => {
            try {
                const res = await fetch(`${API_URL}/api/cafe/settings`, {
                    headers: getAuthHeaders(),
                    credentials: 'include',
                });
                if (!res.ok || !active) return;
                const data = await res.json();
                if (!active) return;
                setPreviewUpi(data?.previewUpi || null);
                setDailyOrderCode(data?.dailyOrderCode || null);
            } catch {
                // Handled gracefully when user saves
            }
        };
        loadSettingsPreview();
        return () => { active = false; };
    }, [cafe_slug]);

    const inputValue = draftName !== null ? draftName : currentName;
    const trimmedInput = inputValue.trim();
    const isNameUnchanged = trimmedInput === currentName.trim();
    const previewLogoUrl = draftLogoUrl !== undefined ? (draftLogoUrl || null) : currentLogoUrl;
    const isLogoChanged = draftLogoUrl !== undefined && (previewLogoUrl || null) !== currentLogoUrl;
    const isDisabled = loading || saving || logoProcessing || trimmedInput.length === 0 || (isNameUnchanged && !isLogoChanged);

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

    const newPasswordBytes = getUtf8ByteLength(newPassword);
    const newPasswordPolicy = newPassword
        ? validateNewPassword(newPassword, {
            currentPassword,
            cafeSlug: cafe?.slug || cafe_slug,
            cafeName: currentName,
        })
        : { valid: true };
    const isPasswordMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;

    const isPasswordDisabled =
        passwordSaving ||
        !currentPassword ||
        !newPassword ||
        !newPasswordPolicy.valid ||
        newPassword !== confirmPassword;

    const handleSubmit = async (e) => {
        e.preventDefault();
        setToast(null);
        setLogoError('');

        const check = validateCafeName(inputValue);
        if (!check.valid) {
            setToast({ type: 'error', message: check.error });
            return;
        }

        setSaving(true);
        try {
            let finalLogoUrl;
            if (isLogoChanged) {
                if (pendingLogo) {
                    finalLogoUrl = await uploadLogoAsset({
                        cafeSlug: cafe?.slug || cafe_slug,
                        compressed: pendingLogo,
                    });
                } else {
                    finalLogoUrl = previewLogoUrl || null;
                }
            }

            const updated = await updateCafeProfile({
                name: check.name,
                ...(isLogoChanged ? { logoUrl: finalLogoUrl } : {}),
            });
            setDraftName(null);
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

    const handlePasswordSubmit = async (e) => {
        e.preventDefault();
        setPasswordToast(null);

        const policyCheck = validateNewPassword(newPassword, {
            currentPassword,
            cafeSlug: cafe?.slug || cafe_slug,
            cafeName: currentName,
        });
        if (!policyCheck.valid) {
            setPasswordToast({ type: 'error', message: policyCheck.error });
            return;
        }
        if (newPassword !== confirmPassword) {
            setPasswordToast({ type: 'error', message: 'New passwords do not match' });
            return;
        }

        setPasswordSaving(true);
        try {
            const res = await fetch(`${API_URL}/api/cafe/password`, {
                method: 'PATCH',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ currentPassword, newPassword }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to update password');
            }
            setCurrentPassword('');
            setNewPassword('');
            setConfirmPassword('');
            setShowCurrentPassword(false);
            setShowNewPassword(false);
            setShowConfirmPassword(false);
            setPasswordToast({
                type: 'success',
                message: data.message || 'Password updated successfully. Other active sessions have been signed out.',
            });
        } catch (err) {
            setPasswordToast({ type: 'error', message: err.message || 'Failed to update password' });
        } finally {
            setPasswordSaving(false);
        }
    };

    const handleUpiSubmit = async (e) => {
        e.preventDefault();
        setUpiToast(null);

        const normalizedUpi = upiIdInput.trim().toLowerCase();
        if (normalizedUpi && !CLIENT_UPI_ID_REGEX.test(normalizedUpi)) {
            setUpiToast({ type: 'error', message: 'Enter a valid UPI ID (e.g. merchant@okaxis or name@upi)' });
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
                    cafeId: cafe_slug,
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
            setPreviewUpi(data?.previewUpi || null);
            await refreshCafe();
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
                body: JSON.stringify({ cafeId: cafe_slug, orderCodeEnabled: nextEnabled }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to update order code setting');
            }
            setDailyOrderCode(data?.dailyOrderCode || null);
            await refreshCafe();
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
        if (gstEnabledInput && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(normalizedGstin)) {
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
                    cafeId: cafe_slug,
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
            await refreshCafe();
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
        <div className="max-w-3xl mx-auto space-y-8">
            <header>
                <h1 className="text-3xl md:text-4xl font-bold text-wood">Settings</h1>
                <p className="text-dark/60 mt-1">
                    Manage your cafe branding and security for <span className="font-semibold text-wood">{cafe_slug}</span>
                </p>
            </header>

            {toast && (
                <div
                    role="status"
                    className={`px-4 py-3 rounded-2xl border flex items-center justify-between gap-3 text-sm font-medium shadow-sm animate-in fade-in slide-in-from-top-2 ${toast.type === 'success'
                        ? 'bg-green-50 border-green-200 text-green-800'
                        : 'bg-red-50 border-red-200 text-red-700'
                        }`}
                >
                    <div className="flex items-center gap-2.5">
                        {toast.type === 'success'
                            ? <CheckCircle2 size={18} className="text-green-600 shrink-0" />
                            : <AlertCircle size={18} className="text-red-600 shrink-0" />}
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
                    {/* Cafe Logo + Display Name */}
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
                                <label htmlFor="cafe-code" className="block text-sm font-semibold text-dark/80 mb-1.5">
                                    Cafe Code / Route Identifier
                                </label>
                                <input
                                    id="cafe-code"
                                    type="text"
                                    value={cafe?.slug || cafe_slug}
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
                        {(!isNameUnchanged || isLogoChanged) && (
                            <button
                                type="button"
                                disabled={saving || logoProcessing}
                                onClick={() => {
                                    setDraftName(null);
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

            {/* UPI Online Payments Section */}
            <section className="bg-white p-6 md:p-8 rounded-2xl shadow-sm border border-wood/10">
                <div className="flex items-center justify-between gap-3 pb-5 mb-6 border-b border-wood/10">
                    <div className="flex items-center gap-3">
                        <div className="p-2.5 rounded-xl bg-cream text-wood">
                            <QrCode size={20} />
                        </div>
                        <div>
                            <h2 className="text-xl font-bold text-dark">UPI Online Payments</h2>
                            <p className="text-xs text-dark/50">
                                Configure your UPI ID to let QR customers pay online. Leave UPI ID blank to accept counter payments only.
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
                                UPI ID (VPA)
                            </label>
                            <input
                                id="upi-id"
                                type="text"
                                placeholder="e.g. yourcafe@okaxis (leave blank to disable)"
                                value={upiIdInput}
                                disabled={upiSaving}
                                onChange={(e) => setDraftUpiId(e.target.value)}
                                className="w-full px-4 py-3 rounded-xl border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none bg-cream/25 text-dark font-mono text-sm"
                            />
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
                                <img
                                    src={previewUpi.qrCodeData}
                                    alt="Preview UPI test QR code"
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

            {/* Counter Order Security (Daily 4-Digit Code) */}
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

            {/* GST & Tax Billing Section */}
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

            {/* Change Password Section */}
            <section className="bg-white p-6 md:p-8 rounded-2xl shadow-sm border border-wood/10">
                <div className="flex items-center gap-3 pb-5 mb-6 border-b border-wood/10">
                    <div className="p-2.5 rounded-xl bg-cream text-wood">
                        <KeyRound size={20} />
                    </div>
                    <div>
                        <h2 className="text-xl font-bold text-dark">Change Password</h2>
                        <p className="text-xs text-dark/50">
                            Use at least {MIN_PASSWORD_LENGTH} characters (spaces &amp; passphrases allowed, max {MAX_PASSWORD_BCRYPT_BYTES} bytes). Changing your password signs out other sessions.
                        </p>
                    </div>
                </div>

                {passwordToast && (
                    <div
                        role="status"
                        className={`mb-5 px-4 py-3 rounded-xl border flex items-center justify-between gap-3 text-sm font-medium ${passwordToast.type === 'success'
                            ? 'bg-green-50 border-green-200 text-green-800'
                            : 'bg-red-50 border-red-200 text-red-700'
                            }`}
                    >
                        <div className="flex items-center gap-2">
                            {passwordToast.type === 'success'
                                ? <CheckCircle2 size={16} className="text-green-600 shrink-0" />
                                : <AlertCircle size={16} className="text-red-600 shrink-0" />}
                            <span>{passwordToast.message}</span>
                        </div>
                        <button
                            type="button"
                            onClick={() => setPasswordToast(null)}
                            className="text-xs opacity-70 hover:opacity-100"
                        >
                            Dismiss
                        </button>
                    </div>
                )}

                <form onSubmit={handlePasswordSubmit} className="space-y-4">
                    <div>
                        <label htmlFor="current-password" className="block text-sm font-semibold text-dark/80 mb-1.5">
                            Current Password
                        </label>
                        <div className="relative">
                            <input
                                id="current-password"
                                type={showCurrentPassword ? 'text' : 'password'}
                                autoComplete="current-password"
                                value={currentPassword}
                                disabled={passwordSaving}
                                onChange={(e) => setCurrentPassword(e.target.value)}
                                className="w-full px-4 py-3 pr-11 rounded-xl border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none bg-cream/25 text-dark"
                                required
                            />
                            <button
                                type="button"
                                onClick={() => setShowCurrentPassword((v) => !v)}
                                aria-label={showCurrentPassword ? 'Hide current password' : 'Show current password'}
                                className="absolute right-3 top-1/2 -translate-y-1/2 text-dark/50 hover:text-wood p-1"
                            >
                                {showCurrentPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                            </button>
                        </div>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <div className="flex items-center justify-between mb-1.5">
                                <label htmlFor="new-password" className="block text-sm font-semibold text-dark/80">
                                    New Password
                                </label>
                                {newPasswordBytes > 0 && (
                                    <span className={`text-xs ${newPasswordBytes > MAX_PASSWORD_BCRYPT_BYTES ? 'text-red-600 font-semibold' : 'text-dark/45'}`}>
                                        {newPasswordBytes}/{MAX_PASSWORD_BCRYPT_BYTES} bytes
                                    </span>
                                )}
                            </div>
                            <div className="relative">
                                <input
                                    id="new-password"
                                    type={showNewPassword ? 'text' : 'password'}
                                    autoComplete="new-password"
                                    minLength={MIN_PASSWORD_LENGTH}
                                    value={newPassword}
                                    disabled={passwordSaving}
                                    onChange={(e) => setNewPassword(e.target.value)}
                                    className="w-full px-4 py-3 pr-11 rounded-xl border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none bg-cream/25 text-dark"
                                    required
                                />
                                <button
                                    type="button"
                                    onClick={() => setShowNewPassword((v) => !v)}
                                    aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-dark/50 hover:text-wood p-1"
                                >
                                    {showNewPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                                </button>
                            </div>
                            {!newPasswordPolicy.valid && (
                                <p className="mt-1 text-xs text-red-600">{newPasswordPolicy.error}</p>
                            )}
                        </div>
                        <div>
                            <label htmlFor="confirm-password" className="block text-sm font-semibold text-dark/80 mb-1.5">
                                Confirm New Password
                            </label>
                            <div className="relative">
                                <input
                                    id="confirm-password"
                                    type={showConfirmPassword ? 'text' : 'password'}
                                    autoComplete="new-password"
                                    minLength={MIN_PASSWORD_LENGTH}
                                    value={confirmPassword}
                                    disabled={passwordSaving}
                                    onChange={(e) => setConfirmPassword(e.target.value)}
                                    className="w-full px-4 py-3 pr-11 rounded-xl border border-wood/20 focus:border-wood focus:ring-1 focus:ring-wood focus:outline-none bg-cream/25 text-dark"
                                    required
                                />
                                <button
                                    type="button"
                                    onClick={() => setShowConfirmPassword((v) => !v)}
                                    aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-dark/50 hover:text-wood p-1"
                                >
                                    {showConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                                </button>
                            </div>
                            {isPasswordMismatch && (
                                <p className="mt-1 text-xs text-red-600">Passwords do not match.</p>
                            )}
                        </div>
                    </div>
                    <div className="pt-2 flex justify-end">
                        <button
                            type="submit"
                            disabled={isPasswordDisabled}
                            className="bg-dark text-white px-6 py-2.5 rounded-xl font-semibold text-sm hover:bg-wood transition-colors shadow-sm disabled:bg-gray-200 disabled:text-gray-500 disabled:shadow-none disabled:cursor-not-allowed"
                        >
                            {passwordSaving ? 'Updating...' : 'Update Password'}
                        </button>
                    </div>
                </form>
            </section>
        </div>
    );
}
