'use client';

import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Copy, Eye, EyeOff, KeyRound, ShieldCheck, UserPlus, Users } from 'lucide-react';
import { API_URL } from '@/config';
import { getAuthHeaders } from '@/lib/cafeAuth';
import { validateNewPassword } from '@/lib/passwordPolicy';

export default function TeamManagementSection({ cafeSlug }) {
    const [users, setUsers] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [toast, setToast] = useState(null);
    const [revealedReset, setRevealedReset] = useState(null);
    const [busyId, setBusyId] = useState('');

    const [name, setName] = useState('');
    const [username, setUsername] = useState('');
    const [role, setRole] = useState('staff');
    const [temporaryPassword, setTemporaryPassword] = useState('');
    const [showTempPassword, setShowTempPassword] = useState(false);
    const [creating, setCreating] = useState(false);

    useEffect(() => {
        let active = true;
        const load = async () => {
            try {
                const res = await fetch(`${API_URL}/api/cafe/team`, {
                    headers: getAuthHeaders(),
                    credentials: 'include',
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                    throw new Error(data.message || 'Failed to load team');
                }
                if (active) {
                    setUsers(Array.isArray(data.users) ? data.users : []);
                    setError('');
                }
            } catch (err) {
                if (active) {
                    setError(err.message || 'Failed to load team');
                }
            } finally {
                if (active) {
                    setLoading(false);
                }
            }
        };
        load();
        return () => { active = false; };
    }, []);

    const handleCreate = async (e) => {
        e.preventDefault();
        setToast(null);
        setRevealedReset(null);

        const cleanName = name.replace(/[<>]/g, '').trim();
        const cleanUsername = username.trim().toLowerCase();
        if (!cleanName) {
            setToast({ type: 'error', message: 'Display name is required.' });
            return;
        }
        if (!/^[a-z0-9._-]{3,32}$/.test(cleanUsername)) {
            setToast({ type: 'error', message: 'Username must be 3-32 characters (letters, numbers, ., _, -).' });
            return;
        }
        if (cleanUsername === 'owner') {
            setToast({ type: 'error', message: 'Username "owner" is reserved.' });
            return;
        }
        const pwCheck = validateNewPassword(temporaryPassword, {
            cafeSlug,
            cafeName: cleanName,
        });
        if (!pwCheck.valid) {
            setToast({ type: 'error', message: pwCheck.error });
            return;
        }

        setCreating(true);
        try {
            const res = await fetch(`${API_URL}/api/cafe/team`, {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({
                    cafeId: cafeSlug,
                    name: cleanName,
                    username: cleanUsername,
                    role,
                    temporaryPassword,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to add team member');
            }
            setUsers((prev) => [...prev, data.user]);
            if (data.temporaryPassword) {
                setRevealedReset({
                    username: data.user.username,
                    name: data.user.name,
                    temporaryPassword: data.temporaryPassword,
                });
            }
            setName('');
            setUsername('');
            setRole('staff');
            setTemporaryPassword('');
            setToast({
                type: 'success',
                message: `Added ${data.user.name} (@${data.user.username}) as ${data.user.role}. They will be asked to change their password on first login.`,
            });
        } catch (err) {
            setToast({ type: 'error', message: err.message || 'Failed to add team member' });
        } finally {
            setCreating(false);
        }
    };

    const handleUpdateMember = async (member, payload, successMsg) => {
        setBusyId(member.id);
        setToast(null);
        try {
            const res = await fetch(`${API_URL}/api/cafe/team/${member.id}`, {
                method: 'PATCH',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify(payload),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to update team member');
            }
            setUsers((prev) => prev.map((u) => (u.id === member.id ? data.user : u)));
            if (data.temporaryPassword) {
                setRevealedReset({
                    username: data.user.username,
                    name: data.user.name,
                    temporaryPassword: data.temporaryPassword,
                });
            }
            setToast({ type: 'success', message: successMsg });
        } catch (err) {
            setToast({ type: 'error', message: err.message || 'Failed to update team member' });
        } finally {
            setBusyId('');
        }
    };

    const copyTempPassword = async () => {
        if (!revealedReset?.temporaryPassword) return;
        try {
            await navigator.clipboard.writeText(revealedReset.temporaryPassword);
            setToast({ type: 'success', message: 'Temporary password copied to clipboard.' });
        } catch {
            setToast({ type: 'error', message: 'Copy failed — please copy manually before closing.' });
        }
    };

    return (
        <div className="space-y-6">
            {toast && (
                <div
                    role="status"
                    className={`px-4 py-3 rounded-xl border flex items-center justify-between gap-3 text-sm font-medium ${
                        toast.type === 'success'
                            ? 'bg-green-50 border-green-200 text-green-800'
                            : 'bg-red-50 border-red-200 text-red-700'
                    }`}
                >
                    <div className="flex items-center gap-2">
                        {toast.type === 'success'
                            ? <CheckCircle2 size={16} className="shrink-0 text-green-600" />
                            : <AlertCircle size={16} className="shrink-0 text-red-600" />}
                        <span>{toast.message}</span>
                    </div>
                    <button type="button" onClick={() => setToast(null)} className="text-xs underline shrink-0">
                        Dismiss
                    </button>
                </div>
            )}

            {revealedReset && (
                <div className="bg-amber-50 border border-amber-300 rounded-2xl p-5 space-y-2">
                    <p className="text-sm font-bold text-amber-950">
                        One-Time Temporary Password for {revealedReset.name} (@{revealedReset.username})
                    </p>
                    <p className="text-xs text-amber-900">
                        Copy and share this now—it will not be shown again. They will be forced to set a new password upon login.
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                        <code className="px-3 py-2 rounded-lg bg-white border border-amber-300 font-mono text-sm font-bold text-dark">
                            {revealedReset.temporaryPassword}
                        </code>
                        <button
                            type="button"
                            onClick={copyTempPassword}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-wood text-cream text-xs font-semibold"
                        >
                            <Copy size={14} /> Copy
                        </button>
                    </div>
                </div>
            )}

            <section className="bg-white p-6 md:p-8 rounded-2xl shadow-sm border border-wood/10">
                <div className="flex items-center gap-3 pb-4 mb-5 border-b border-wood/10">
                    <div className="p-2.5 rounded-xl bg-cream text-wood">
                        <UserPlus size={20} />
                    </div>
                    <div>
                        <h2 className="text-xl font-bold text-dark">Add Manager or Staff</h2>
                        <p className="text-xs text-dark/55">
                            Staff can handle orders, payments, and sold-out toggles. Managers can also edit menus, categories, tables, and view the dashboard.
                        </p>
                    </div>
                </div>

                <form onSubmit={handleCreate} className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                        <label htmlFor="team-name" className="block text-sm font-semibold text-dark/80 mb-1">
                            Display Name
                        </label>
                        <input
                            id="team-name"
                            type="text"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            maxLength={60}
                            placeholder="e.g. Aarav Sharma"
                            required
                            className="w-full px-3.5 py-2.5 rounded-xl border border-wood/20 bg-cream/25 text-dark text-sm focus:border-wood focus:outline-none"
                        />
                    </div>
                    <div>
                        <label htmlFor="team-username" className="block text-sm font-semibold text-dark/80 mb-1">
                            Username (for login)
                        </label>
                        <input
                            id="team-username"
                            type="text"
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            maxLength={32}
                            placeholder="e.g. aarav.cashier"
                            required
                            className="w-full px-3.5 py-2.5 rounded-xl border border-wood/20 bg-cream/25 text-dark text-sm font-mono focus:border-wood focus:outline-none"
                        />
                    </div>
                    <div>
                        <label htmlFor="team-role" className="block text-sm font-semibold text-dark/80 mb-1">
                            Role
                        </label>
                        <select
                            id="team-role"
                            value={role}
                            onChange={(e) => setRole(e.target.value)}
                            className="w-full px-3.5 py-2.5 rounded-xl border border-wood/20 bg-cream/25 text-dark text-sm focus:border-wood focus:outline-none"
                        >
                            <option value="staff">Staff (Orders, Payments, Sold-out)</option>
                            <option value="manager">Manager (+ Menu, Tables, Dashboard)</option>
                        </select>
                    </div>
                    <div>
                        <label htmlFor="team-temp-pw" className="block text-sm font-semibold text-dark/80 mb-1">
                            Temporary Password (min 12 chars)
                        </label>
                        <div className="relative">
                            <input
                                id="team-temp-pw"
                                type={showTempPassword ? 'text' : 'password'}
                                value={temporaryPassword}
                                onChange={(e) => setTemporaryPassword(e.target.value)}
                                minLength={12}
                                maxLength={72}
                                placeholder="At least 12 characters"
                                required
                                className="w-full px-3.5 py-2.5 pr-10 rounded-xl border border-wood/20 bg-cream/25 text-dark text-sm focus:border-wood focus:outline-none"
                            />
                            <button
                                type="button"
                                aria-label={showTempPassword ? 'Hide temporary password' : 'Show temporary password'}
                                onClick={() => setShowTempPassword((v) => !v)}
                                className="absolute right-3 top-1/2 -translate-y-1/2 text-dark/50 hover:text-wood"
                            >
                                {showTempPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                            </button>
                        </div>
                    </div>
                    <div className="md:col-span-2 flex justify-end pt-1">
                        <button
                            type="submit"
                            disabled={creating}
                            className="bg-wood text-cream px-6 py-2.5 rounded-xl font-semibold text-sm hover:opacity-90 disabled:opacity-50"
                        >
                            {creating ? 'Creating...' : 'Create Team Account'}
                        </button>
                    </div>
                </form>
            </section>

            <section className="bg-white p-6 md:p-8 rounded-2xl shadow-sm border border-wood/10">
                <div className="flex items-center gap-3 pb-4 mb-5 border-b border-wood/10">
                    <div className="p-2.5 rounded-xl bg-cream text-wood">
                        <Users size={20} />
                    </div>
                    <div>
                        <h2 className="text-xl font-bold text-dark">Team Accounts</h2>
                        <p className="text-xs text-dark/55">
                            Deactivating an account immediately revokes its active sessions.
                        </p>
                    </div>
                </div>

                {error && (
                    <div role="alert" className="mb-4 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">
                        {error}
                    </div>
                )}

                {loading ? (
                    <p className="text-sm text-dark/50 py-6 text-center">Loading team accounts...</p>
                ) : (
                    <div className="divide-y divide-wood/10">
                        {users.map((member) => {
                            const isOwnerRow = member.role === 'owner';
                            const isBusy = busyId === member.id;
                            return (
                                <div key={member.id} className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                    <div className="min-w-0 space-y-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="font-bold text-dark">{member.name}</span>
                                            <span className="text-xs font-mono text-dark/60">@{member.username}</span>
                                            <span className={`text-[11px] uppercase font-bold px-2 py-0.5 rounded-full ${
                                                isOwnerRow
                                                    ? 'bg-wood text-cream'
                                                    : member.role === 'manager'
                                                        ? 'bg-indigo-100 text-indigo-800'
                                                        : 'bg-cream text-wood border border-wood/20'
                                            }`}>
                                                {member.role}
                                            </span>
                                            {!member.isActive && (
                                                <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700">
                                                    Deactivated
                                                </span>
                                            )}
                                            {member.mustChangePassword && (
                                                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                                                    Password reset required
                                                </span>
                                            )}
                                        </div>
                                        <p className="text-xs text-dark/50">
                                            {member.lastLoginAt
                                                ? `Last login: ${new Date(member.lastLoginAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`
                                                : 'Never logged in yet'}
                                        </p>
                                    </div>

                                    {isOwnerRow ? (
                                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-wood">
                                            <ShieldCheck size={14} /> Primary Owner
                                        </span>
                                    ) : (
                                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                                            <select
                                                aria-label={`Role for ${member.username}`}
                                                value={member.role}
                                                disabled={isBusy}
                                                onChange={(e) =>
                                                    handleUpdateMember(
                                                        member,
                                                        { role: e.target.value },
                                                        `Updated ${member.username}'s role to ${e.target.value}.`
                                                    )
                                                }
                                                className="px-2.5 py-1.5 rounded-lg border border-wood/20 text-xs font-semibold bg-white text-dark"
                                            >
                                                <option value="staff">Staff</option>
                                                <option value="manager">Manager</option>
                                            </select>

                                            <button
                                                type="button"
                                                disabled={isBusy}
                                                onClick={() =>
                                                    handleUpdateMember(
                                                        member,
                                                        { resetPassword: true },
                                                        `Generated a one-time temporary password for ${member.username}.`
                                                    )
                                                }
                                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-wood/20 text-xs font-semibold text-wood hover:bg-cream disabled:opacity-50"
                                            >
                                                <KeyRound size={13} /> Reset Password
                                            </button>

                                            <button
                                                type="button"
                                                disabled={isBusy}
                                                onClick={() =>
                                                    handleUpdateMember(
                                                        member,
                                                        { isActive: !member.isActive },
                                                        member.isActive
                                                            ? `Deactivated ${member.username} and revoked active sessions.`
                                                            : `Reactivated ${member.username}.`
                                                    )
                                                }
                                                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border disabled:opacity-50 ${
                                                    member.isActive
                                                        ? 'border-red-200 text-red-600 hover:bg-red-50'
                                                        : 'border-green-200 text-green-700 hover:bg-green-50'
                                                }`}
                                            >
                                                {member.isActive ? 'Deactivate' : 'Reactivate'}
                                            </button>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </section>
        </div>
    );
}
