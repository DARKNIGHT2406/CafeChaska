'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
    AUDIT_ACTION_LABELS,
    formatAuditActionLabel,
    formatAuditDiffLines,
} from '@/lib/superadminAuditFormat';

function formatIstDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        dateStyle: 'medium',
        timeStyle: 'short',
    });
}

export default function SuperAdminAuditLogsPage() {
    const [logs, setLogs] = useState([]);
    const [availableActions, setAvailableActions] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    const [cafeSlug, setCafeSlug] = useState('');
    const [actorEmail, setActorEmail] = useState('');
    const [actionFilter, setActionFilter] = useState('');
    const [fromDate, setFromDate] = useState('');
    const [toDate, setToDate] = useState('');

    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [totalCount, setTotalCount] = useState(0);

    const [revertTarget, setRevertTarget] = useState(null);
    const [revertReason, setRevertReason] = useState('');
    const [revertError, setRevertError] = useState('');
    const [reverting, setReverting] = useState(false);

    const fetchLogs = useCallback(async (opts = {}) => {
        const nextPage = opts.page ?? page;
        const nextCafe = opts.cafeSlug ?? cafeSlug;
        const nextActor = opts.actorEmail ?? actorEmail;
        const nextAction = opts.actionFilter ?? actionFilter;
        const nextFrom = opts.fromDate ?? fromDate;
        const nextTo = opts.toDate ?? toDate;

        setLoading(true);
        setError('');
        try {
            const params = new URLSearchParams({
                page: String(nextPage),
                pageSize: '25',
            });
            if (nextCafe.trim()) params.set('cafe_slug', nextCafe.trim());
            if (nextActor.trim()) params.set('actor_email', nextActor.trim());
            if (nextAction.trim()) params.set('action', nextAction.trim());
            if (nextFrom.trim()) params.set('from', nextFrom.trim());
            if (nextTo.trim()) params.set('to', nextTo.trim());

            const res = await fetch(`/api/superadmin/logs?${params.toString()}`, {
                cache: 'no-store',
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Failed to load audit logs');
                return;
            }
            setLogs(Array.isArray(data.logs) ? data.logs : []);
            setAvailableActions(Array.isArray(data.actions) ? data.actions : []);
            setPage(Number(data.page || nextPage));
            setTotalPages(Number(data.totalPages || 1));
            setTotalCount(Number(data.totalCount || 0));
        } catch {
            setError('Network error loading audit logs');
        } finally {
            setLoading(false);
        }
    }, [page, cafeSlug, actorEmail, actionFilter, fromDate, toDate]);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await fetch('/api/superadmin/logs?page=1&pageSize=25', {
                    cache: 'no-store',
                });
                const data = await res.json().catch(() => ({}));
                if (cancelled) return;
                if (!res.ok) {
                    setError(data.message || 'Failed to load audit logs');
                    return;
                }
                setLogs(Array.isArray(data.logs) ? data.logs : []);
                setAvailableActions(Array.isArray(data.actions) ? data.actions : []);
                setPage(Number(data.page || 1));
                setTotalPages(Number(data.totalPages || 1));
                setTotalCount(Number(data.totalCount || 0));
            } catch {
                if (!cancelled) setError('Network error loading audit logs');
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    const handleApplyFilters = (e) => {
        e.preventDefault();
        fetchLogs({ page: 1 });
    };

    const handleResetFilters = () => {
        setCafeSlug('');
        setActorEmail('');
        setActionFilter('');
        setFromDate('');
        setToDate('');
        fetchLogs({
            page: 1,
            cafeSlug: '',
            actorEmail: '',
            actionFilter: '',
            fromDate: '',
            toDate: '',
        });
    };

    const openRevertModal = (logRow) => {
        setRevertTarget(logRow);
        setRevertReason('');
        setRevertError('');
    };

    const closeRevertModal = () => {
        if (reverting) return;
        setRevertTarget(null);
        setRevertReason('');
        setRevertError('');
    };

    const handleConfirmRevert = async (e) => {
        e.preventDefault();
        if (!revertTarget) return;
        const trimmed = revertReason.trim();
        if (trimmed.length < 3) {
            setRevertError('Please enter a reason (at least 3 characters).');
            return;
        }
        setReverting(true);
        setRevertError('');
        try {
            const res = await fetch(`/api/superadmin/logs/${encodeURIComponent(revertTarget.id)}/revert`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reason: trimmed }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setRevertError(data.message || 'Failed to revert action');
                if (res.status === 409) {
                    // Refresh background table so status reflects newer state or already-reverted flag
                    fetchLogs({ page });
                }
                return;
            }
            setNotice(
                `Reverted "${formatAuditActionLabel(revertTarget.action)}" on ${revertTarget.targetCafeSlug}. Audit entry ${data.revertLogId} appended.`
            );
            setRevertTarget(null);
            setRevertReason('');
            await fetchLogs({ page: 1 });
        } catch {
            setRevertError('Network error submitting revert request');
        } finally {
            setReverting(false);
        }
    };

    const actionOptions = Array.from(
        new Set([...Object.keys(AUDIT_ACTION_LABELS), ...availableActions])
    ).sort();

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-dark">Global Platform Audit Logs</h1>
                    <p className="text-sm text-dark/65">
                        Append-only immutable history ({totalCount} total events). Supported changes can be atomically reverted when no newer edits conflict.
                    </p>
                </div>
                <Link
                    href="/superadmin"
                    className="px-3.5 py-2 rounded-xl border border-wood/20 bg-white text-xs font-semibold text-dark hover:bg-cream"
                >
                    &larr; Dashboard
                </Link>
            </div>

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

            <form
                onSubmit={handleApplyFilters}
                className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end"
            >
                <div>
                    <label htmlFor="filter-cafe" className="block text-[11px] font-semibold text-dark/70 mb-1">
                        Cafe Slug
                    </label>
                    <input
                        id="filter-cafe"
                        type="text"
                        placeholder="e.g. chai-point"
                        value={cafeSlug}
                        onChange={(e) => setCafeSlug(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-wood/20 text-xs"
                    />
                </div>
                <div>
                    <label htmlFor="filter-actor" className="block text-[11px] font-semibold text-dark/70 mb-1">
                        Actor Email
                    </label>
                    <input
                        id="filter-actor"
                        type="text"
                        placeholder="admin@..."
                        value={actorEmail}
                        onChange={(e) => setActorEmail(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-wood/20 text-xs"
                    />
                </div>
                <div>
                    <label htmlFor="filter-action" className="block text-[11px] font-semibold text-dark/70 mb-1">
                        Action
                    </label>
                    <select
                        id="filter-action"
                        value={actionFilter}
                        onChange={(e) => setActionFilter(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-wood/20 text-xs bg-white"
                    >
                        <option value="">All Actions</option>
                        {actionOptions.map((act) => (
                            <option key={act} value={act}>
                                {formatAuditActionLabel(act)} ({act})
                            </option>
                        ))}
                    </select>
                </div>
                <div>
                    <label htmlFor="filter-from" className="block text-[11px] font-semibold text-dark/70 mb-1">
                        From Date (IST)
                    </label>
                    <input
                        id="filter-from"
                        type="date"
                        value={fromDate}
                        onChange={(e) => setFromDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-wood/20 text-xs"
                    />
                </div>
                <div>
                    <label htmlFor="filter-to" className="block text-[11px] font-semibold text-dark/70 mb-1">
                        To Date (IST)
                    </label>
                    <input
                        id="filter-to"
                        type="date"
                        value={toDate}
                        onChange={(e) => setToDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-wood/20 text-xs"
                    />
                </div>
                <div className="flex gap-2">
                    <button
                        type="submit"
                        disabled={loading}
                        className="flex-1 px-3 py-2 rounded-lg bg-wood text-cream text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                    >
                        Filter
                    </button>
                    <button
                        type="button"
                        onClick={handleResetFilters}
                        disabled={loading}
                        className="px-3 py-2 rounded-lg border border-wood/20 text-xs font-medium hover:bg-cream disabled:opacity-50"
                    >
                        Reset
                    </button>
                </div>
            </form>

            <div className="bg-white rounded-2xl border border-wood/15 shadow-sm overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                    <thead>
                        <tr className="bg-cream/60 border-b border-wood/15 text-[11px] uppercase tracking-wider text-dark/65">
                            <th className="py-3 px-4 font-bold">Timestamp (IST)</th>
                            <th className="py-3 px-4 font-bold">Actor</th>
                            <th className="py-3 px-4 font-bold">Cafe</th>
                            <th className="py-3 px-4 font-bold">Action</th>
                            <th className="py-3 px-4 font-bold">Reason</th>
                            <th className="py-3 px-4 font-bold">Before &rarr; After</th>
                            <th className="py-3 px-4 font-bold">Status</th>
                            <th className="py-3 px-4 font-bold text-right">Revert</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-wood/10">
                        {loading ? (
                            <tr>
                                <td colSpan={8} className="py-8 text-center text-dark/60">
                                    Loading audit logs...
                                </td>
                            </tr>
                        ) : logs.length === 0 ? (
                            <tr>
                                <td colSpan={8} className="py-8 text-center text-dark/60">
                                    No audit events match the selected filters.
                                </td>
                            </tr>
                        ) : (
                            logs.map((row) => {
                                const diffLines = formatAuditDiffLines(row.beforeState, row.afterState);
                                return (
                                    <tr key={row.id} className="hover:bg-cream/30 align-top">
                                        <td className="py-3 px-4 whitespace-nowrap text-dark/75">
                                            {formatIstDateTime(row.createdAt)}
                                        </td>
                                        <td className="py-3 px-4">
                                            <div className="font-medium text-dark">{row.adminEmail || '—'}</div>
                                            {row.ip && <div className="text-[10px] text-dark/50 font-mono">{row.ip}</div>}
                                        </td>
                                        <td className="py-3 px-4 whitespace-nowrap">
                                            {row.targetCafeSlug ? (
                                                <Link
                                                    href={`/superadmin/cafes/${encodeURIComponent(row.targetCafeSlug)}`}
                                                    className="font-mono font-semibold text-wood hover:underline"
                                                >
                                                    {row.targetCafeSlug}
                                                </Link>
                                            ) : (
                                                <span className="text-dark/45">—</span>
                                            )}
                                        </td>
                                        <td className="py-3 px-4">
                                            <div className="font-semibold text-dark">{formatAuditActionLabel(row.action)}</div>
                                            <div className="text-[10px] font-mono text-dark/50">{row.action}</div>
                                        </td>
                                        <td className="py-3 px-4 max-w-[200px] break-words text-dark/80">
                                            {row.details || '—'}
                                            {row.revertsLogId && (
                                                <div className="text-[10px] font-mono text-wood mt-0.5">
                                                    reverts: {row.revertsLogId.slice(0, 8)}...
                                                </div>
                                            )}
                                        </td>
                                        <td className="py-3 px-4 max-w-[240px]">
                                            {diffLines.length > 0 ? (
                                                <ul className="space-y-1">
                                                    {diffLines.slice(0, 4).map((d) => (
                                                        <li key={d.key} className="text-[11px] leading-snug break-words">
                                                            <span className="font-mono text-dark/65">{d.key}:</span>{' '}
                                                            <span className="text-red-700/90 line-through">{d.before}</span>{' '}
                                                            <span className="text-dark/45">&rarr;</span>{' '}
                                                            <span className="text-emerald-800 font-semibold">{d.after}</span>
                                                        </li>
                                                    ))}
                                                    {diffLines.length > 4 && (
                                                        <li className="text-[10px] text-dark/50">
                                                            +{diffLines.length - 4} more field(s)
                                                        </li>
                                                    )}
                                                </ul>
                                            ) : (
                                                <span className="text-dark/45">—</span>
                                            )}
                                        </td>
                                        <td className="py-3 px-4 whitespace-nowrap">
                                            {row.isReverted ? (
                                                <span
                                                    className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 border border-amber-200 text-amber-900"
                                                    title={row.revertedByLogId ? `Reverted by log ${row.revertedByLogId}` : ''}
                                                >
                                                    Reverted
                                                </span>
                                            ) : (
                                                <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 border border-emerald-200 text-emerald-800">
                                                    Active
                                                </span>
                                            )}
                                        </td>
                                        <td className="py-3 px-4 text-right whitespace-nowrap">
                                            {row.isReversible && !row.isReverted ? (
                                                <button
                                                    type="button"
                                                    onClick={() => openRevertModal(row)}
                                                    className="px-3 py-1.5 rounded-lg bg-dark text-cream text-[11px] font-semibold hover:opacity-90"
                                                >
                                                    Revert
                                                </button>
                                            ) : (
                                                <span className="text-[11px] text-dark/40">
                                                    {row.isReverted ? 'Already reverted' : 'Not reversible'}
                                                </span>
                                            )}
                                        </td>
                                    </tr>
                                );
                            })
                        )}
                    </tbody>
                </table>
            </div>

            {totalPages > 1 && (
                <div className="flex items-center justify-between text-xs text-dark/70">
                    <span>
                        Page {page} of {totalPages} ({totalCount} events)
                    </span>
                    <div className="flex gap-2">
                        <button
                            type="button"
                            disabled={page <= 1 || loading}
                            onClick={() => fetchLogs({ page: page - 1 })}
                            className="px-3 py-1.5 rounded-lg border border-wood/20 bg-white disabled:opacity-40"
                        >
                            Previous
                        </button>
                        <button
                            type="button"
                            disabled={page >= totalPages || loading}
                            onClick={() => fetchLogs({ page: page + 1 })}
                            className="px-3 py-1.5 rounded-lg border border-wood/20 bg-white disabled:opacity-40"
                        >
                            Next
                        </button>
                    </div>
                </div>
            )}

            {revertTarget && (
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="revert-modal-title"
                    className="fixed inset-0 z-50 flex items-center justify-center bg-dark/50 px-4"
                >
                    <div className="bg-white rounded-2xl border border-wood/20 shadow-xl max-w-lg w-full p-6 space-y-4">
                        <div className="flex items-start justify-between gap-3">
                            <div>
                                <h2 id="revert-modal-title" className="text-lg font-bold text-dark">
                                    Confirm Atomic Revert
                                </h2>
                                <p className="text-xs text-dark/65 mt-0.5">
                                    Action: <strong>{formatAuditActionLabel(revertTarget.action)}</strong> on{' '}
                                    <code className="font-mono">{revertTarget.targetCafeSlug}</code>
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={closeRevertModal}
                                disabled={reverting}
                                className="text-xs text-dark/60 hover:text-dark px-2 py-1"
                            >
                                Close
                            </button>
                        </div>

                        {revertError && (
                            <div className="bg-red-50 border border-red-200 text-red-800 px-3.5 py-2.5 rounded-xl text-xs font-medium">
                                {revertError}
                            </div>
                        )}

                        <div className="rounded-xl bg-cream/60 border border-wood/15 p-3.5 space-y-1.5">
                            <p className="text-[11px] font-bold uppercase tracking-wider text-dark/65">
                                State Preview (Current &rarr; Will Restore To)
                            </p>
                            {formatAuditDiffLines(revertTarget.beforeState, revertTarget.afterState).map((d) => (
                                <div key={d.key} className="text-xs">
                                    <span className="font-mono text-dark/70">{d.key}:</span>{' '}
                                    <span className="text-red-700 font-medium">{d.after}</span>{' '}
                                    <span className="text-dark/50">&rarr;</span>{' '}
                                    <span className="text-emerald-800 font-bold">{d.before}</span>
                                </div>
                            ))}
                        </div>

                        <form onSubmit={handleConfirmRevert} className="space-y-4">
                            <div>
                                <label htmlFor="revert-reason-input" className="block text-xs font-semibold text-dark/80 mb-1">
                                    Revert Reason (Required for immutable audit log)
                                </label>
                                <textarea
                                    id="revert-reason-input"
                                    rows={3}
                                    required
                                    minLength={3}
                                    maxLength={200}
                                    placeholder="Explain why this change is being reverted..."
                                    value={revertReason}
                                    onChange={(e) => setRevertReason(e.target.value)}
                                    className="w-full px-3 py-2 rounded-lg border border-wood/20 text-sm"
                                />
                            </div>
                            <div className="flex justify-end gap-2">
                                <button
                                    type="button"
                                    onClick={closeRevertModal}
                                    disabled={reverting}
                                    className="px-4 py-2 rounded-lg border border-wood/20 text-xs font-semibold hover:bg-cream disabled:opacity-50"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={reverting}
                                    className="px-4 py-2 rounded-lg bg-red-700 text-white text-xs font-semibold hover:bg-red-800 disabled:opacity-50"
                                >
                                    {reverting ? 'Reverting...' : 'Confirm Revert'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
}
