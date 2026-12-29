'use client';

import { useCallback, useEffect, useState } from 'react';
import { API_URL } from '@/config';

function formatDateTime(val) {
    if (!val) return '—';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
}

export default function CafeLogsTab({ slug, cafeAuditLogs = [] }) {
    const [logs, setLogs] = useState([]);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [totalCount, setTotalCount] = useState(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    const loadLogs = useCallback(async (targetPage = page) => {
        setLoading(true);
        try {
            const res = await fetch(
                `${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}/logs?page=${targetPage}&pageSize=25`,
                { credentials: 'include' }
            );
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(data.message || 'Failed to load update logs');
                return;
            }
            setError('');
            setLogs(Array.isArray(data.logs) ? data.logs : []);
            setTotalPages(Math.max(1, Number(data.totalPages || 1)));
            setTotalCount(Number(data.totalCount || 0));
        } catch {
            setError('Network error loading update logs');
        } finally {
            setLoading(false);
        }
    }, [page, slug]);

    useEffect(() => {
        let active = true;
        fetch(
            `${API_URL}/api/superadmin/cafes/${encodeURIComponent(slug)}/logs?page=${page}&pageSize=25`,
            { credentials: 'include' }
        )
            .then(async (res) => ({ ok: res.ok, data: await res.json().catch(() => ({})) }))
            .then(({ ok, data }) => {
                if (!active) return;
                if (!ok) {
                    setError(data.message || 'Failed to load update logs');
                    return;
                }
                setError('');
                setLogs(Array.isArray(data.logs) ? data.logs : []);
                setTotalPages(Math.max(1, Number(data.totalPages || 1)));
                setTotalCount(Number(data.totalCount || 0));
            })
            .catch(() => {
                if (active) setError('Network error loading update logs');
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => {
            active = false;
        };
    }, [page, slug]);

    return (
        <div className="space-y-6">
            <section className="bg-white rounded-2xl border border-wood/15 p-6 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h2 className="text-lg font-bold text-dark">Immutable Platform Update Logs ({totalCount})</h2>
                        <p className="text-xs text-dark/60">
                            Append-only super-admin audit timeline with before/after state snapshots.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={() => loadLogs(page)}
                        className="px-3 py-1.5 rounded-lg border border-wood/20 text-xs font-semibold text-wood hover:bg-cream"
                    >
                        Refresh
                    </button>
                </div>

                {error && (
                    <div className="bg-red-50 border border-red-200 text-red-700 px-3 py-2 rounded-lg text-xs">
                        {error}
                    </div>
                )}

                {loading ? (
                    <p className="text-sm text-dark/60 py-6 text-center">Loading platform audit logs...</p>
                ) : logs.length === 0 ? (
                    <p className="text-sm text-dark/60 py-6 text-center">No platform changes recorded for this cafe yet.</p>
                ) : (
                    <div className="space-y-3">
                        {logs.map((entry) => (
                            <div key={entry.id} className="rounded-xl border border-wood/15 bg-cream/25 p-4 text-xs space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="font-bold text-dark font-mono">{entry.action}</span>
                                        <span className="text-dark/65">by {entry.adminEmail || 'platform'}</span>
                                        {entry.revertsLogId && (
                                            <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-mono text-[10px]">
                                                reverts:{entry.revertsLogId.slice(0, 8)}
                                            </span>
                                        )}
                                    </div>
                                    <span className="text-dark/55">{formatDateTime(entry.createdAt)}</span>
                                </div>
                                {entry.details && (
                                    <p className="text-dark/80">
                                        <strong>Reason / Details:</strong> {entry.details}
                                    </p>
                                )}
                                {(entry.beforeState || entry.afterState) && (
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
                                        <div className="rounded-lg bg-white border border-wood/10 p-2">
                                            <div className="text-[10px] font-bold uppercase text-dark/50 mb-1">Before</div>
                                            <pre className="text-[11px] font-mono text-dark/80 whitespace-pre-wrap break-all">
                                                {entry.beforeState ? JSON.stringify(entry.beforeState, null, 2) : 'null'}
                                            </pre>
                                        </div>
                                        <div className="rounded-lg bg-white border border-wood/10 p-2">
                                            <div className="text-[10px] font-bold uppercase text-dark/50 mb-1">After</div>
                                            <pre className="text-[11px] font-mono text-dark/80 whitespace-pre-wrap break-all">
                                                {entry.afterState ? JSON.stringify(entry.afterState, null, 2) : 'null'}
                                            </pre>
                                        </div>
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                )}

                {totalPages > 1 && (
                    <div className="flex items-center justify-between pt-2 text-xs">
                        <span className="text-dark/60">Page {page} of {totalPages}</span>
                        <div className="flex gap-2">
                            <button
                                type="button"
                                disabled={page <= 1}
                                onClick={() => setPage((p) => Math.max(1, p - 1))}
                                className="px-3 py-1 rounded border border-wood/20 disabled:opacity-40"
                            >
                                Previous
                            </button>
                            <button
                                type="button"
                                disabled={page >= totalPages}
                                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                                className="px-3 py-1 rounded border border-wood/20 disabled:opacity-40"
                            >
                                Next
                            </button>
                        </div>
                    </div>
                )}
            </section>

            <section className="bg-white rounded-2xl border border-wood/15 p-5 shadow-sm">
                <h3 className="text-sm font-bold text-dark mb-3">Recent Cafe-Side Audit Events</h3>
                {cafeAuditLogs.length === 0 ? (
                    <p className="text-xs text-dark/50">No cafe audit entries recorded.</p>
                ) : (
                    <div className="space-y-2 max-h-60 overflow-y-auto text-xs">
                        {cafeAuditLogs.map((l) => (
                            <div key={l.id} className="border-b border-wood/10 pb-2">
                                <span className="font-semibold text-dark">{l.action}</span>{' '}
                                <span className="text-dark/60">
                                    • {l.actorName || l.actorRole} • {formatDateTime(l.createdAt)}{' '}
                                    {l.details ? `• ${l.details}` : ''}
                                </span>
                            </div>
                        ))}
                    </div>
                )}
            </section>
        </div>
    );
}
