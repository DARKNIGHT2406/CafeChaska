'use client';

import { useCallback, useEffect, useState } from 'react';
import { API_URL } from '@/config';

function formatDateTime(val) {
    if (!val) return '—';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
}

export default function CafeEmployeesTab({ cafe, slug, onNotify, onRefreshDetail }) {
    const [users, setUsers] = useState([]);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);

    // Add employee modal state
    const [showAdd, setShowAdd] = useState(false);
    const [form, setForm] = useState({
        name: '',
        username: '',
        role: 'staff',
        email: '',
        password: '',
        reason: 'Onboarded cafe staff',
    });

    // Deactivate / Activate reason modal state
    const [toggleTarget, setToggleTarget] = useState(null);
    const [toggleReason, setToggleReason] = useState('');

    // Emergency temporary owner password recovery state
    const [reauthPassword, setReauthPassword] = useState('');
    const [tempTtlHours, setTempTtlHours] = useState(24);
    const [issuedTempPassword, setIssuedTempPassword] = useState(null);
    const [copiedTempPw, setCopiedTempPw] = useState(false);

    const loadUsers = useCallback(async () => {
        try {
            const res = await fetch(`${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}/users`, {
                credentials: 'include',
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                onNotify({ error: data.message || 'Failed to load cafe employees' });
                return;
            }
            setUsers(Array.isArray(data.users) ? data.users : []);
        } catch {
            onNotify({ error: 'Network error loading cafe employees' });
        } finally {
            setLoading(false);
        }
    }, [onNotify, slug]);

    useEffect(() => {
        let active = true;
        fetch(`${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}/users`, {
            credentials: 'include',
        })
            .then(async (res) => ({ ok: res.ok, data: await res.json().catch(() => ({})) }))
            .then(({ ok, data }) => {
                if (!active) return;
                if (!ok) {
                    onNotify({ error: data.message || 'Failed to load cafe employees' });
                    return;
                }
                setUsers(Array.isArray(data.users) ? data.users : []);
            })
            .catch(() => {
                if (active) onNotify({ error: 'Network error loading cafe employees' });
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => {
            active = false;
        };
    }, [onNotify, slug]);

    const handleCreateUser = async (e) => {
        e.preventDefault();
        setBusy(true);
        onNotify({ error: '', message: '' });
        try {
            const res = await fetch(`${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}/users`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify(form),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                onNotify({ error: data.message || 'Failed to add employee' });
                return;
            }
            setShowAdd(false);
            setForm({
                name: '',
                username: '',
                role: 'staff',
                email: '',
                password: '',
                reason: 'Onboarded cafe staff',
            });
            onNotify({ message: data.message || 'Employee created' });
            await Promise.all([loadUsers(), onRefreshDetail()]);
        } catch {
            onNotify({ error: 'Network error creating employee' });
        } finally {
            setBusy(false);
        }
    };

    const handleToggleActive = async (e) => {
        e.preventDefault();
        if (!toggleTarget) return;
        setBusy(true);
        onNotify({ error: '', message: '' });
        try {
            const res = await fetch(`${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}/users`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({
                    action: 'set_active',
                    userId: toggleTarget.id,
                    isActive: !toggleTarget.isActive,
                    reason: toggleReason.trim(),
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                onNotify({ error: data.message || 'Failed to update employee status' });
                return;
            }
            setToggleTarget(null);
            setToggleReason('');
            onNotify({ message: data.message || 'Employee status updated' });
            await Promise.all([loadUsers(), onRefreshDetail()]);
        } catch {
            onNotify({ error: 'Network error updating employee status' });
        } finally {
            setBusy(false);
        }
    };

    const handleSendResetLink = async (user) => {
        setBusy(true);
        onNotify({ error: '', message: '' });
        try {
            const res = await fetch(`${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}/users`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({
                    action: 'send_reset_link',
                    userId: user.id,
                    reason: `Support password reset link for ${user.username}`,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                onNotify({ error: data.message || 'Failed to send password reset link' });
                return;
            }
            onNotify({ message: data.message || 'Reset link sent to verified email.' });
            await loadUsers();
        } catch {
            onNotify({ error: 'Network error sending password reset link' });
        } finally {
            setBusy(false);
        }
    };

    const handleIssueTempPassword = async (e) => {
        e.preventDefault();
        setBusy(true);
        onNotify({ error: '', message: '' });
        try {
            const res = await fetch(`${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}/action`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({
                    action: 'issue_temp_password',
                    adminPassword: reauthPassword,
                    ttlHours: Number(tempTtlHours) || 24,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                onNotify({ error: data.message || 'Failed to issue temporary password' });
                return;
            }
            if (data.temporaryPassword) {
                setIssuedTempPassword({
                    temporaryPassword: data.temporaryPassword,
                    expiresInHours: data.expiresInHours || 24,
                    username: data.username || 'owner',
                });
                setReauthPassword('');
                setCopiedTempPw(false);
            }
            onNotify({ message: data.message || 'Temporary owner password issued' });
            await onRefreshDetail();
        } catch {
            onNotify({ error: 'Network error issuing temporary password' });
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="space-y-6">
            <section className="bg-white rounded-2xl border border-wood/15 p-6 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <h2 className="text-lg font-bold text-dark">Cafe Employees ({users.length})</h2>
                        <p className="text-xs text-dark/60">
                            Manage staff and manager accounts, revoke sessions on deactivation, and trigger verified-email resets.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={() => setShowAdd((v) => !v)}
                        className="px-4 py-2 rounded-xl bg-wood text-cream text-xs font-bold hover:opacity-90"
                    >
                        {showAdd ? 'Close' : '+ Add Employee'}
                    </button>
                </div>

                {showAdd && (
                    <form onSubmit={handleCreateUser} className="bg-cream/40 border border-wood/15 rounded-xl p-4 space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                            <div>
                                <label className="block text-xs font-semibold text-dark/75 mb-1">Full Name</label>
                                <input
                                    type="text"
                                    required
                                    maxLength={60}
                                    value={form.name}
                                    onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                                    placeholder="e.g. Rahul Verma"
                                    className="w-full px-3 py-2 rounded-lg border border-wood/20 bg-white text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-semibold text-dark/75 mb-1">Username</label>
                                <input
                                    type="text"
                                    required
                                    minLength={3}
                                    maxLength={32}
                                    value={form.username}
                                    onChange={(e) => setForm((p) => ({ ...p, username: e.target.value }))}
                                    placeholder="e.g. rahul.cashier"
                                    className="w-full px-3 py-2 rounded-lg border border-wood/20 bg-white text-sm font-mono"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-semibold text-dark/75 mb-1">Role</label>
                                <select
                                    value={form.role}
                                    onChange={(e) => setForm((p) => ({ ...p, role: e.target.value }))}
                                    className="w-full px-3 py-2 rounded-lg border border-wood/20 bg-white text-sm"
                                >
                                    <option value="staff">Staff (Orders Only)</option>
                                    <option value="manager">Manager (Menu, Inventory, Orders)</option>
                                </select>
                            </div>
                            <div>
                                <label className="block text-xs font-semibold text-dark/75 mb-1">Email (optional)</label>
                                <input
                                    type="email"
                                    value={form.email}
                                    onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
                                    placeholder="staff@cafe.in"
                                    className="w-full px-3 py-2 rounded-lg border border-wood/20 bg-white text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-semibold text-dark/75 mb-1">Temporary Password (12+ chars)</label>
                                <input
                                    type="password"
                                    required
                                    minLength={12}
                                    maxLength={72}
                                    value={form.password}
                                    onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))}
                                    placeholder="Min 12 chars passphrase"
                                    className="w-full px-3 py-2 rounded-lg border border-wood/20 bg-white text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-semibold text-dark/75 mb-1">Audit Reason</label>
                                <input
                                    type="text"
                                    required
                                    minLength={3}
                                    value={form.reason}
                                    onChange={(e) => setForm((p) => ({ ...p, reason: e.target.value }))}
                                    className="w-full px-3 py-2 rounded-lg border border-wood/20 bg-white text-sm"
                                />
                            </div>
                        </div>
                        <div className="flex justify-end gap-2">
                            <button
                                type="submit"
                                disabled={busy}
                                className="px-4 py-2 rounded-lg bg-wood text-cream text-xs font-bold hover:opacity-90 disabled:opacity-50"
                            >
                                {busy ? 'Creating...' : 'Create Employee'}
                            </button>
                        </div>
                    </form>
                )}

                {toggleTarget && (
                    <form onSubmit={handleToggleActive} className="bg-amber-50 border border-amber-300 rounded-xl p-4 space-y-3">
                        <div className="text-sm font-bold text-amber-950">
                            {toggleTarget.isActive ? `Deactivate "${toggleTarget.username}"` : `Reactivate "${toggleTarget.username}"`}
                        </div>
                        <p className="text-xs text-amber-900">
                            {toggleTarget.isActive
                                ? 'Deactivating immediately bumps token_version and revokes all active sessions for this user.'
                                : 'Reactivating allows this employee to sign in again.'}
                        </p>
                        <input
                            type="text"
                            required
                            minLength={3}
                            maxLength={200}
                            value={toggleReason}
                            onChange={(e) => setToggleReason(e.target.value)}
                            placeholder="Enter reason (min 3 chars)"
                            className="w-full px-3 py-2 rounded-lg border border-amber-300 bg-white text-sm"
                        />
                        <div className="flex gap-2">
                            <button
                                type="submit"
                                disabled={busy || toggleReason.trim().length < 3}
                                className="px-4 py-1.5 rounded-lg bg-amber-900 text-white text-xs font-bold disabled:opacity-50"
                            >
                                Confirm
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setToggleTarget(null);
                                    setToggleReason('');
                                }}
                                className="px-3 py-1.5 rounded-lg border border-amber-400 text-xs font-semibold text-amber-900"
                            >
                                Cancel
                            </button>
                        </div>
                    </form>
                )}

                {loading ? (
                    <p className="text-sm text-dark/60 py-6 text-center">Loading employees...</p>
                ) : users.length === 0 ? (
                    <p className="text-sm text-dark/60 py-6 text-center">No cafe user rows found yet.</p>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm text-left">
                            <thead className="bg-cream/60 text-xs uppercase text-dark/60">
                                <tr>
                                    <th className="px-3 py-2.5">Employee</th>
                                    <th className="px-3 py-2.5">Role</th>
                                    <th className="px-3 py-2.5">Email</th>
                                    <th className="px-3 py-2.5">Status</th>
                                    <th className="px-3 py-2.5">Last Login (IST)</th>
                                    <th className="px-3 py-2.5 text-right">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-wood/10">
                                {users.map((u) => (
                                    <tr key={u.id}>
                                        <td className="px-3 py-3">
                                            <div className="font-semibold text-dark">{u.name}</div>
                                            <div className="text-xs font-mono text-dark/60">@{u.username}</div>
                                        </td>
                                        <td className="px-3 py-3 capitalize font-medium text-xs">{u.role}</td>
                                        <td className="px-3 py-3 text-xs">
                                            {u.email ? (
                                                <span>
                                                    {u.email}{' '}
                                                    {u.emailVerified ? (
                                                        <span className="text-emerald-700 font-semibold">(verified)</span>
                                                    ) : (
                                                        <span className="text-amber-700">(unverified)</span>
                                                    )}
                                                </span>
                                            ) : (
                                                '—'
                                            )}
                                        </td>
                                        <td className="px-3 py-3">
                                            <span
                                                className={`px-2 py-0.5 rounded-full text-[11px] font-bold uppercase ${
                                                    u.isActive ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-700'
                                                }`}
                                            >
                                                {u.isActive ? 'Active' : 'Inactive'}
                                            </span>
                                        </td>
                                        <td className="px-3 py-3 text-xs text-dark/65">{formatDateTime(u.lastLoginAt)}</td>
                                        <td className="px-3 py-3 text-right space-x-2 whitespace-nowrap">
                                            {u.email && u.emailVerified && (
                                                <button
                                                    type="button"
                                                    disabled={busy}
                                                    onClick={() => handleSendResetLink(u)}
                                                    className="px-2.5 py-1 rounded-lg border border-wood/30 text-wood text-xs font-semibold hover:bg-cream disabled:opacity-50"
                                                >
                                                    Send Reset Link
                                                </button>
                                            )}
                                            {u.role !== 'owner' && (
                                                <button
                                                    type="button"
                                                    disabled={busy}
                                                    onClick={() => {
                                                        setToggleTarget(u);
                                                        setToggleReason('');
                                                    }}
                                                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold border disabled:opacity-50 ${
                                                        u.isActive
                                                            ? 'border-red-200 text-red-700 hover:bg-red-50'
                                                            : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                                                    }`}
                                                >
                                                    {u.isActive ? 'Deactivate' : 'Activate'}
                                                </button>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>

            <section className="bg-white rounded-2xl border border-wood/15 p-6 shadow-sm space-y-4">
                <div>
                    <h2 className="text-lg font-bold text-dark">Account Recovery Fallback (When Email Fails)</h2>
                    <p className="text-xs text-dark/60 mt-0.5">
                        Re-authenticate with your super-admin password to issue a one-time expiring temporary owner password.
                    </p>
                </div>

                {issuedTempPassword?.temporaryPassword && (
                    <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-bold text-amber-950">
                                Temporary Password for {cafe.slug} ({issuedTempPassword.username}) — Shown Once Only
                            </p>
                            <button
                                type="button"
                                onClick={() => setIssuedTempPassword(null)}
                                className="text-xs underline text-amber-900"
                            >
                                Clear
                            </button>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            <code className="px-3 py-1.5 rounded-lg bg-white border border-amber-300 font-mono text-sm font-bold text-dark select-all">
                                {issuedTempPassword.temporaryPassword}
                            </code>
                            <button
                                type="button"
                                onClick={async () => {
                                    try {
                                        await navigator.clipboard.writeText(issuedTempPassword.temporaryPassword);
                                        setCopiedTempPw(true);
                                    } catch {
                                        // ignore
                                    }
                                }}
                                className="px-3 py-1.5 rounded-lg bg-wood text-cream text-xs font-bold hover:opacity-90"
                            >
                                {copiedTempPw ? 'Copied!' : 'Copy'}
                            </button>
                        </div>
                        <p className="text-[11px] text-amber-900">
                            Expires in {issuedTempPassword.expiresInHours} hours. Prior owner sessions revoked.
                        </p>
                    </div>
                )}

                <form onSubmit={handleIssueTempPassword} className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                    <div>
                        <label htmlFor="superadmin-reauth-pw" className="block text-xs font-semibold text-dark/75 mb-1">
                            Your Super-Admin Password (Required)
                        </label>
                        <input
                            id="superadmin-reauth-pw"
                            type="password"
                            required
                            value={reauthPassword}
                            onChange={(e) => setReauthPassword(e.target.value)}
                            placeholder="Enter current platform password"
                            className="w-full px-3 py-2 rounded-xl border border-wood/20 text-sm focus:border-wood focus:outline-none"
                        />
                    </div>
                    <div>
                        <label htmlFor="temp-pw-ttl" className="block text-xs font-semibold text-dark/75 mb-1">
                            Expiry Window
                        </label>
                        <select
                            id="temp-pw-ttl"
                            value={tempTtlHours}
                            onChange={(e) => setTempTtlHours(Number(e.target.value))}
                            className="w-full px-3 py-2 rounded-xl border border-wood/20 bg-white text-sm focus:border-wood focus:outline-none"
                        >
                            <option value={6}>6 hours</option>
                            <option value={24}>24 hours</option>
                            <option value={48}>48 hours</option>
                            <option value={72}>72 hours</option>
                        </select>
                    </div>
                    <button
                        type="submit"
                        disabled={busy || !reauthPassword}
                        className="px-4 py-2 rounded-xl bg-dark text-white text-xs font-bold hover:bg-wood transition-colors disabled:opacity-50"
                    >
                        {busy ? 'Issuing...' : 'Issue Expiring Temp Password'}
                    </button>
                </form>
            </section>
        </div>
    );
}
