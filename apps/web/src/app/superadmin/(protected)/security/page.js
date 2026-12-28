'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { API_URL } from '@/config';

export default function SuperAdminSecurityPage() {
    const router = useRouter();
    const [loading, setLoading] = useState(true);
    const [admin, setAdmin] = useState(null);
    const [error, setError] = useState('');

    const [currentPassword, setCurrentPassword] = useState('');
    const [starting, setStarting] = useState(false);
    const [setupData, setSetupData] = useState(null); // { qrDataUrl, manualEntryKey }

    const [otpCode, setOtpCode] = useState('');
    const [confirming, setConfirming] = useState(false);
    const [backupCodes, setBackupCodes] = useState(null);
    const [copiedCodes, setCopiedCodes] = useState(false);
    const [copiedKey, setCopiedKey] = useState(false);

    useEffect(() => {
        let active = true;
        fetch(`${API_URL}/api/superadmin/me`, { credentials: 'include' })
            .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Failed to load profile'))))
            .then((data) => {
                if (active) setAdmin(data.admin || null);
            })
            .catch(() => {
                if (active) setError('Unable to load super-admin security profile');
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => {
            active = false;
        };
    }, []);

    const handleStartEnroll = async (e) => {
        e.preventDefault();
        setStarting(true);
        setError('');
        try {
            const res = await fetch(`${API_URL}/api/superadmin/2fa/enroll/start`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ currentPassword }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Failed to start 2FA enrollment');
                return;
            }
            setCurrentPassword('');
            setSetupData({
                qrDataUrl: data.qrDataUrl,
                manualEntryKey: data.manualEntryKey,
            });
        } catch {
            setError('Network error starting 2FA setup');
        } finally {
            setStarting(false);
        }
    };

    const handleConfirmEnroll = async (e) => {
        e.preventDefault();
        setConfirming(true);
        setError('');
        try {
            const res = await fetch(`${API_URL}/api/superadmin/2fa/enroll/confirm`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ code: otpCode.trim() }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Invalid 6-digit verification code');
                return;
            }
            setBackupCodes(Array.isArray(data.backupCodes) ? data.backupCodes : []);
            setSetupData(null);
            setOtpCode('');
            setAdmin((prev) => (prev ? { ...prev, totpEnabled: true, unusedBackupCodes: 10 } : prev));
            router.refresh();
        } catch {
            setError('Network error verifying 2FA code');
        } finally {
            setConfirming(false);
        }
    };

    const handleCopyCodes = async () => {
        if (!backupCodes?.length) return;
        try {
            await navigator.clipboard.writeText(backupCodes.join('\n'));
            setCopiedCodes(true);
        } catch {
            // Fallback ignored if clipboard blocked
        }
    };

    const handleDownloadCodes = () => {
        if (!backupCodes?.length) return;
        const text = [
            'CafeChaska Super-Admin Single-Use Backup Codes',
            `Account: ${admin?.email || 'platform-admin'}`,
            'Each code can be used once if you lose your Authenticator app.',
            '',
            ...backupCodes,
            '',
        ].join('\n');
        const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'cafechaska-superadmin-backup-codes.txt';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    };

    const handleCopyKey = async () => {
        if (!setupData?.manualEntryKey) return;
        try {
            await navigator.clipboard.writeText(setupData.manualEntryKey);
            setCopiedKey(true);
        } catch {
            // Ignore clipboard errors
        }
    };

    return (
        <div className="max-w-2xl mx-auto space-y-6">
            <div className="flex items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-dark">Security &amp; Two-Factor Authentication</h1>
                    <p className="text-sm text-dark/60 mt-1">
                        Authenticator TOTP 2FA and single-use backup codes for your Super-Admin account.
                    </p>
                </div>
                <Link href="/superadmin" className="text-xs font-medium text-wood hover:underline">
                    ← Back to Console
                </Link>
            </div>

            {error && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                    {error}
                </div>
            )}

            {loading ? (
                <div className="bg-white rounded-2xl border border-wood/15 p-6 text-sm text-dark/60">
                    Loading security status...
                </div>
            ) : backupCodes ? (
                <div className="bg-white rounded-2xl border border-emerald-200 shadow-sm p-6 space-y-4">
                    <div className="flex items-center gap-2 text-emerald-800 font-semibold">
                        <span>Two-Factor Authentication is now enabled</span>
                    </div>
                    <p className="text-sm text-dark/75">
                        Save these <strong>10 single-use backup codes</strong> in a safe password manager right now.
                        They will <strong>never be shown again</strong>. Older sessions have been signed out.
                    </p>
                    <div className="grid grid-cols-2 gap-2 rounded-xl bg-cream/60 border border-wood/15 p-4 font-mono text-sm text-dark">
                        {backupCodes.map((c) => (
                            <div key={c} className="px-2 py-1 rounded bg-white border border-wood/10 text-center">
                                {c}
                            </div>
                        ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 pt-2">
                        <button
                            type="button"
                            onClick={handleCopyCodes}
                            className="px-4 py-2 rounded-lg bg-wood text-cream text-xs font-semibold hover:opacity-90"
                        >
                            {copiedCodes ? 'Copied!' : 'Copy All Codes'}
                        </button>
                        <button
                            type="button"
                            onClick={handleDownloadCodes}
                            className="px-4 py-2 rounded-lg border border-wood/30 text-wood text-xs font-semibold hover:bg-cream/50"
                        >
                            Download .txt
                        </button>
                        <Link
                            href="/superadmin"
                            className="ml-auto text-xs font-semibold text-dark/70 hover:text-dark underline"
                        >
                            I have saved my codes → Console
                        </Link>
                    </div>
                </div>
            ) : admin?.totpEnabled ? (
                <div className="bg-white rounded-2xl border border-wood/15 shadow-sm p-6 space-y-4">
                    <div className="flex items-center justify-between">
                        <h2 className="text-lg font-semibold text-dark">Authenticator App (TOTP)</h2>
                        <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800">
                            Active
                        </span>
                    </div>
                    <dl className="text-sm space-y-2 text-dark/80">
                        <div className="flex justify-between">
                            <dt className="text-dark/60">Account</dt>
                            <dd className="font-medium">{admin.email}</dd>
                        </div>
                        <div className="flex justify-between">
                            <dt className="text-dark/60">Unused Backup Codes</dt>
                            <dd className="font-medium">
                                {admin.unusedBackupCodes !== null ? `${admin.unusedBackupCodes} of 10 remaining` : '—'}
                            </dd>
                        </div>
                    </dl>
                    <p className="text-xs text-dark/60 pt-2 border-t border-wood/10">
                        If you lose both your phone and all backup codes, a server operator must run{' '}
                        <code className="bg-cream px-1.5 py-0.5 rounded">
                            node scripts/reset-platform-admin-2fa.mjs
                        </code>{' '}
                        before you can re-enroll.
                    </p>
                </div>
            ) : !admin?.totpSchemaReady ? (
                <div className="bg-white rounded-2xl border border-amber-200 p-6 text-sm text-amber-900">
                    Database migration 014 is pending. Run <code className="font-mono">npm run migrate</code> before enrolling in 2FA.
                </div>
            ) : !admin?.totpEncryptionConfigured ? (
                <div className="bg-white rounded-2xl border border-amber-200 p-6 text-sm text-amber-900">
                    Server environment variable <code className="font-mono">TOTP_ENCRYPTION_KEY</code> is not configured yet.
                </div>
            ) : !setupData ? (
                <form onSubmit={handleStartEnroll} className="bg-white rounded-2xl border border-wood/15 shadow-sm p-6 space-y-4">
                    <h2 className="text-lg font-semibold text-dark">Step 1: Confirm your password</h2>
                    <p className="text-sm text-dark/65">
                        Re-enter your Super-Admin password to generate a secret QR code for Google Authenticator, 1Password, or Authy.
                    </p>
                    <div>
                        <label htmlFor="enroll-current-password" className="block text-sm font-medium text-dark/80 mb-1">
                            Current Password
                        </label>
                        <input
                            id="enroll-current-password"
                            type="password"
                            autoComplete="current-password"
                            value={currentPassword}
                            onChange={(e) => setCurrentPassword(e.target.value)}
                            className="w-full px-4 py-2.5 rounded-lg border border-wood/20 bg-cream/30 focus:border-wood focus:outline-none"
                            required
                        />
                    </div>
                    <button
                        type="submit"
                        disabled={starting}
                        className="px-5 py-2.5 rounded-lg bg-wood text-cream text-sm font-semibold hover:opacity-90 disabled:opacity-60"
                    >
                        {starting ? 'Generating QR...' : 'Generate Authenticator QR'}
                    </button>
                </form>
            ) : (
                <form onSubmit={handleConfirmEnroll} className="bg-white rounded-2xl border border-wood/15 shadow-sm p-6 space-y-5">
                    <h2 className="text-lg font-semibold text-dark">Step 2: Scan QR &amp; verify code</h2>
                    <div className="flex flex-col sm:flex-row items-center gap-6">
                        <div className="p-3 bg-white border border-wood/20 rounded-xl shrink-0">
                            <Image
                                src={setupData.qrDataUrl}
                                alt="Super-Admin Authenticator QR Code"
                                width={192}
                                height={192}
                                unoptimized
                            />
                        </div>
                        <div className="space-y-2 text-sm text-dark/80">
                            <p>Scan this QR code in Google Authenticator, Microsoft Authenticator, or 1Password.</p>
                            <p className="text-xs text-dark/60">Can&apos;t scan? Enter this setup key manually:</p>
                            <div className="flex items-center gap-2">
                                <code className="px-2.5 py-1.5 rounded bg-cream border border-wood/15 font-mono text-xs break-all">
                                    {setupData.manualEntryKey}
                                </code>
                                <button
                                    type="button"
                                    onClick={handleCopyKey}
                                    className="text-xs font-semibold text-wood hover:underline shrink-0"
                                >
                                    {copiedKey ? 'Copied' : 'Copy'}
                                </button>
                            </div>
                        </div>
                    </div>

                    <div>
                        <label htmlFor="enroll-verify-code" className="block text-sm font-medium text-dark/80 mb-1">
                            6-Digit Authenticator Code
                        </label>
                        <input
                            id="enroll-verify-code"
                            type="text"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            maxLength={6}
                            value={otpCode}
                            onChange={(e) => setOtpCode(e.target.value)}
                            className="w-full max-w-xs px-4 py-2.5 rounded-lg border border-wood/20 bg-cream/30 focus:border-wood focus:outline-none font-mono tracking-widest text-lg"
                            placeholder="123456"
                            required
                        />
                    </div>

                    <div className="flex items-center gap-3">
                        <button
                            type="submit"
                            disabled={confirming}
                            className="px-5 py-2.5 rounded-lg bg-wood text-cream text-sm font-semibold hover:opacity-90 disabled:opacity-60"
                        >
                            {confirming ? 'Activating 2FA...' : 'Verify & Enable 2FA'}
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setSetupData(null);
                                setOtpCode('');
                                setError('');
                            }}
                            className="text-xs text-dark/60 hover:text-dark"
                        >
                            Cancel
                        </button>
                    </div>
                </form>
            )}
        </div>
    );
}
