'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';

function formatIstDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        dateStyle: 'medium',
        timeStyle: 'short',
    });
}

export default function SuperAdminUsersPage() {
    const [users, setUsers] = useState([]);
    const [currentAdmin, setCurrentAdmin] = useState(null);
    const [roleSchemaReady, setRoleSchemaReady] = useState(true);
    const [loading, setLoading] = useState(true);
    const [forbidden, setForbidden] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [busyId, setBusyId] = useState('');

    const [showCreate, setShowCreate] = useState(false);
    const [creating, setCreating] = useState(false);
    const [showPassword, setShowPassword] = useState(false);
    const [form, setForm] = useState({
        name: '',
        email: '',
        role: 'support',
        password: '',
        reason: 'Onboarded platform team member',
    });

    const refreshData = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const [meRes, usersRes] = await Promise.all([
                fetch('/api/superadmin/me', { cache: 'no-store' }),
                fetch('/api/superadmin/users', { cache: 'no-store' }),
            ]);
            const meData = await meRes.json().catch(() => ({}));
            if (meRes.ok && meData.admin) {
                setCurrentAdmin(meData.admin);
            }
            if (usersRes.status === 403) {
                setForbidden(true);
                return;
            }
            const usersData = await usersRes.json().catch(() => ({}));
            if (!usersRes.ok) {
                setError(usersData.message || 'Failed to load platform admin accounts');
                return;
            }
            setForbidden(false);
            setUsers(Array.isArray(usersData.users) ? usersData.users : []);
            setRoleSchemaReady(usersData.roleSchemaReady !== false);
        } catch {
            setError('Network error loading platform admin users');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const [meRes, usersRes] = await Promise.all([
                    fetch('/api/superadmin/me', { cache: 'no-store' }),
                    fetch('/api/superadmin/users', { cache: 'no-store' }),
                ]);
                if (cancelled) return;
                const meData = await meRes.json().catch(() => ({}));
                if (meRes.ok && meData.admin) {
                    setCurrentAdmin(meData.admin);
                }
                if (usersRes.status === 403) {
                    setForbidden(true);
                    return;
                }
                const usersData = await usersRes.json().catch(() => ({}));
                if (!usersRes.ok) {
                    setError(usersData.message || 'Failed to load platform admin accounts');
                    return;
                }
                setUsers(Array.isArray(usersData.users) ? usersData.users : []);
                setRoleSchemaReady(usersData.roleSchemaReady !== false);
            } catch {
                if (!cancelled) setError('Network error loading platform admin users');
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    const handleCreate = async (e) => {
        e.preventDefault();
        setCreating(true);
        setError('');
        setNotice('');
        try {
            const res = await fetch('/api/superadmin/users', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(form),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Failed to create admin user');
                return;
            }
            setNotice(data.message || 'Admin account created.');
            setShowCreate(false);
            setForm({
                name: '',
                email: '',
                role: 'support',
                password: '',
                reason: 'Onboarded platform team member',
            });
            await refreshData();
        } catch {
            setError('Network error creating admin user');
        } finally {
            setCreating(false);
        }
    };

    const handlePatchUser = async (targetUser, updates) => {
        setBusyId(targetUser.id);
        setError('');
        setNotice('');
        try {
            const res = await fetch('/api/superadmin/users', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    adminId: targetUser.id,
                    ...updates,
                    reason: `Admin RBAC update for ${targetUser.email}`,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Failed to update admin user');
                return;
            }
            setNotice(data.message || 'Platform admin updated.');
            await refreshData();
        } catch {
            setError('Network error updating platform admin');
        } finally {
            setBusyId('');
        }
    };

    if (forbidden) {
        return (
            <div className="bg-white rounded-2xl border border-red-200 p-8 shadow-sm text-center space-y-3">
                <h1 className="text-xl font-bold text-red-800">403 — Super-Admin Access Required</h1>
                <p className="text-sm text-dark/70 max-w-md mx-auto">
                    Your account has the <strong>support</strong> role. Only <strong>super_admin</strong> users can view or manage platform administrator accounts.
                </p>
                <Link
                    href="/superadmin"
                    className="inline-flex px-4 py-2 rounded-xl bg-wood text-cream text-xs font-semibold hover:opacity-90"
                >
                    &larr; Return to Dashboard
                </Link>
            </div>
        );
    }

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-dark">Platform Admin RBAC</h1>
                    <p className="text-sm text-dark/65">
                        Manage <code>super_admin</code> (full platform control) and <code>support</code> (read-only + verified owner reset links) accounts.
                    </p>
                </div>
                <div className="flex gap-2">
                    <button
                        type="button"
                        onClick={() => setShowCreate((s) => !s)}
                        className="px-4 py-2 rounded-xl bg-wood text-cream text-xs font-semibold hover:opacity-90"
                    >
                        {showCreate ? 'Close Form' : '+ Add Platform Admin'}
                    </button>
                    <Link
                        href="/superadmin"
                        className="px-3.5 py-2 rounded-xl border border-wood/20 bg-white text-xs font-semibold text-dark hover:bg-cream"
                    >
                        &larr; Dashboard
                    </Link>
                </div>
            </div>

            {!roleSchemaReady && (
                <div className="bg-amber-50 border border-amber-200 text-amber-950 px-4 py-3 rounded-xl text-sm">
                    Database migration <strong>016_platform_admin_roles.sql</strong> has not been applied yet. Existing admins are treated as{' '}
                    <code>super_admin</code>; run <code>npm run migrate</code> before creating or editing roles.
                </div>
            )}

            {error && (
                <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">
                    {error}
                </div>
            )}
            {notice && (
                <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-sm">
                    {notice}
                </div>
            )}

            {showCreate && (
                <form
                    onSubmit={handleCreate}
                    className="bg-white rounded-2xl border border-wood/20 p-6 shadow-sm space-y-4"
                >
                    <h2 className="text-base font-bold text-dark">Create Platform Admin</h2>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label htmlFor="admin-name" className="block text-xs font-semibold text-dark/75 mb-1">
                                Full Name
                            </label>
                            <input
                                id="admin-name"
                                type="text"
                                required
                                maxLength={60}
                                value={form.name}
                                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                                placeholder="e.g. Ananya Ops"
                                className="w-full px-3 py-2 rounded-lg border border-wood/20 text-sm"
                            />
                        </div>
                        <div>
                            <label htmlFor="admin-email" className="block text-xs font-semibold text-dark/75 mb-1">
                                Email Address
                            </label>
                            <input
                                id="admin-email"
                                type="email"
                                required
                                maxLength={160}
                                value={form.email}
                                onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                                placeholder="ops@cafechaska.in"
                                className="w-full px-3 py-2 rounded-lg border border-wood/20 text-sm"
                            />
                        </div>
                        <div>
                            <label htmlFor="admin-role" className="block text-xs font-semibold text-dark/75 mb-1">
                                Platform Role
                            </label>
                            <select
                                id="admin-role"
                                value={form.role}
                                onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))}
                                className="w-full px-3 py-2 rounded-lg border border-wood/20 text-sm bg-white"
                            >
                                <option value="support">support (Read-only + verified reset link)</option>
                                <option value="super_admin">super_admin (Full platform control)</option>
                            </select>
                        </div>
                        <div>
                            <label htmlFor="admin-password" className="block text-xs font-semibold text-dark/75 mb-1">
                                Initial Password (min 12 chars)
                            </label>
                            <div className="flex gap-2">
                                <input
                                    id="admin-password"
                                    type={showPassword ? 'text' : 'password'}
                                    required
                                    minLength={12}
                                    maxLength={72}
                                    autoComplete="new-password"
                                    value={form.password}
                                    onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                                    placeholder="Strong passphrase (12+ chars)"
                                    className="flex-1 px-3 py-2 rounded-lg border border-wood/20 text-sm"
                                />
                                <button
                                    type="button"
                                    onClick={() => setShowPassword((s) => !s)}
                                    className="px-3 py-2 rounded-lg border border-wood/20 text-xs font-medium hover:bg-cream"
                                >
                                    {showPassword ? 'Hide' : 'Show'}
                                </button>
                            </div>
                        </div>
                        <div className="sm:col-span-2">
                            <label htmlFor="admin-reason" className="block text-xs font-semibold text-dark/75 mb-1">
                                Audit Reason
                            </label>
                            <input
                                id="admin-reason"
                                type="text"
                                maxLength={200}
                                value={form.reason}
                                onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
                                className="w-full px-3 py-2 rounded-lg border border-wood/20 text-sm"
                            />
                        </div>
                    </div>
                    <div className="flex justify-end gap-2">
                        <button
                            type="button"
                            onClick={() => setShowCreate(false)}
                            disabled={creating}
                            className="px-4 py-2 rounded-xl border border-wood/20 text-xs font-semibold hover:bg-cream"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={creating}
                            className="px-5 py-2 rounded-xl bg-wood text-cream text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                        >
                            {creating ? 'Creating...' : 'Create Admin Account'}
                        </button>
                    </div>
                </form>
            )}

            <div className="bg-white rounded-2xl border border-wood/15 shadow-sm overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                    <thead>
                        <tr className="bg-cream/60 border-b border-wood/15 text-[11px] uppercase tracking-wider text-dark/65">
                            <th className="py-3 px-4 font-bold">Admin</th>
                            <th className="py-3 px-4 font-bold">Role</th>
                            <th className="py-3 px-4 font-bold">2FA</th>
                            <th className="py-3 px-4 font-bold">Status</th>
                            <th className="py-3 px-4 font-bold">Last Login (IST)</th>
                            <th className="py-3 px-4 font-bold text-right">Controls</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-wood/10">
                        {loading ? (
                            <tr>
                                <td colSpan={6} className="py-8 text-center text-dark/60">
                                    Loading platform admin accounts...
                                </td>
                            </tr>
                        ) : users.length === 0 ? (
                            <tr>
                                <td colSpan={6} className="py-8 text-center text-dark/60">
                                    No platform admin accounts found.
                                </td>
                            </tr>
                        ) : (
                            users.map((u) => {
                                const isSelf = currentAdmin?.id === u.id;
                                const isBusy = busyId === u.id;
                                return (
                                    <tr key={u.id} className="hover:bg-cream/30">
                                        <td className="py-3 px-4">
                                            <div className="font-semibold text-dark">
                                                {u.name} {isSelf && <span className="text-[10px] text-wood font-bold">(You)</span>}
                                            </div>
                                            <div className="text-[11px] text-dark/65 font-mono">{u.email}</div>
                                        </td>
                                        <td className="py-3 px-4">
                                            <span
                                                className={`inline-flex px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                                                    u.role === 'super_admin'
                                                        ? 'bg-wood/10 border-wood/30 text-wood'
                                                        : 'bg-blue-50 border-blue-200 text-blue-800'
                                                }`}
                                            >
                                                {u.role}
                                            </span>
                                        </td>
                                        <td className="py-3 px-4">
                                            <span
                                                className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                                                    u.totpEnabled
                                                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                                        : 'bg-amber-50 border-amber-200 text-amber-800'
                                                }`}
                                            >
                                                {u.totpEnabled ? '2FA Enabled' : '2FA Off'}
                                            </span>
                                        </td>
                                        <td className="py-3 px-4">
                                            <span
                                                className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                                    u.isActive
                                                        ? 'bg-emerald-50 text-emerald-800'
                                                        : 'bg-red-50 text-red-700'
                                                }`}
                                            >
                                                {u.isActive ? 'Active' : 'Inactive'}
                                            </span>
                                        </td>
                                        <td className="py-3 px-4 text-dark/70 whitespace-nowrap">
                                            {formatIstDateTime(u.lastLoginAt)}
                                        </td>
                                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                                            <button
                                                type="button"
                                                disabled={isSelf || isBusy}
                                                onClick={() =>
                                                    handlePatchUser(u, {
                                                        role: u.role === 'super_admin' ? 'support' : 'super_admin',
                                                    })
                                                }
                                                title={isSelf ? 'Cannot change your own role' : 'Switch role'}
                                                className="px-2.5 py-1 rounded-lg border border-wood/20 text-[11px] font-semibold hover:bg-cream disabled:opacity-40"
                                            >
                                                {u.role === 'super_admin' ? 'Set Support' : 'Promote Super Admin'}
                                            </button>
                                            <button
                                                type="button"
                                                disabled={isSelf || isBusy}
                                                onClick={() => handlePatchUser(u, { isActive: !u.isActive })}
                                                title={isSelf ? 'Cannot deactivate yourself' : 'Toggle active status'}
                                                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold disabled:opacity-40 ${
                                                    u.isActive
                                                        ? 'bg-red-50 border border-red-200 text-red-700 hover:bg-red-100'
                                                        : 'bg-emerald-50 border border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                                                }`}
                                            >
                                                {u.isActive ? 'Deactivate' : 'Reactivate'}
                                            </button>
                                        </td>
                                    </tr>
                                );
                            })
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
