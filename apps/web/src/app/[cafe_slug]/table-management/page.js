'use client';

import { useState, useEffect, useCallback, use } from 'react';
import Image from 'next/image';
import { Trash2 } from 'lucide-react';
import { API_URL } from '@/config';
import { getAuthHeaders } from '@/lib/cafeAuth';

export default function TableManagement({ params }) {
    const { cafe_slug } = use(params);
    const [tables, setTables] = useState([]);
    const [newTableNum, setNewTableNum] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [qrLimit, setQrLimit] = useState(null);

    const fetchTables = useCallback(async () => {
        try {
            const res = await fetch(`${API_URL}/api/tables/${cafe_slug}`, {
                headers: getAuthHeaders(),
                credentials: 'include'
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.message || 'Failed to fetch tables');
            }
            const headerLimit = Number(res.headers.get('x-qr-limit'));
            if (Number.isFinite(headerLimit) && headerLimit > 0) setQrLimit(headerLimit);
            const data = await res.json();
            setTables(Array.isArray(data) ? data : []);
            setError('');
            setLoading(false);
        } catch (err) {
            console.error('Failed to fetch tables', err);
            setError(err.message || 'Failed to fetch tables');
            setLoading(false);
        }
    }, [cafe_slug]);

    useEffect(() => {
        let active = true;
        const loadTables = async () => {
            try {
                const res = await fetch(`${API_URL}/api/tables/${cafe_slug}`, {
                    headers: getAuthHeaders(),
                    credentials: 'include'
                });
                if (!res.ok) {
                    const err = await res.json().catch(() => ({}));
                    throw new Error(err.message || 'Failed to fetch tables');
                }
                const headerLimit = Number(res.headers.get('x-qr-limit'));
                const data = await res.json();
                if (active) {
                    if (Number.isFinite(headerLimit) && headerLimit > 0) setQrLimit(headerLimit);
                    setTables(Array.isArray(data) ? data : []);
                    setError('');
                    setLoading(false);
                }
            } catch (err) {
                console.error('Failed to fetch tables', err);
                if (active) {
                    setError(err.message || 'Failed to fetch tables');
                    setLoading(false);
                }
            }
        };
        loadTables();
        return () => { active = false; };
    }, [cafe_slug]);

    const handleAddTable = async (e) => {
        e.preventDefault();
        if (!newTableNum.trim() || submitting) return;
        setSubmitting(true);

        try {
            const res = await fetch(`${API_URL}/api/tables/${cafe_slug}`, {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ tableNumber: newTableNum })
            });

            if (res.ok) {
                setNewTableNum('');
                setError('');
                fetchTables();
            } else {
                const err = await res.json().catch(() => ({}));
                setError(err.message || 'Failed to add table');
            }
        } catch {
            setError('Error adding table');
        } finally {
            setSubmitting(false);
        }
    };

    const handleDelete = async (id) => {
        if (!confirm('Are you sure? This will delete the QR code too.')) return;

        try {
            const res = await fetch(`${API_URL}/api/tables/${id}`, {
                method: 'DELETE',
                headers: getAuthHeaders(),
                credentials: 'include'
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.message || 'Failed to delete table');
            }
            setTables((prev) => prev.filter(t => t.id !== id));
            setError('');
        } catch (err) {
            console.error(err);
            setError(err.message || 'Failed to delete table');
        }
    };

    const downloadQR = (qrData, tableNum) => {
        const link = document.createElement('a');
        link.href = qrData;
        link.download = `QR-Table-${tableNum}.png`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    return (
        <div className="p-4 md:p-8 max-w-6xl mx-auto">
            <div className="flex flex-wrap items-center justify-between gap-4 mb-2">
                <h1 className="text-4xl font-bold text-wood">Table Management</h1>
                {qrLimit !== null && (
                    <span
                        className={`text-xs font-semibold px-3 py-1.5 rounded-full border ${
                            tables.length >= qrLimit
                                ? 'bg-amber-50 border-amber-300 text-amber-900'
                                : 'bg-white border-wood/15 text-dark/75'
                        }`}
                    >
                        QR Tables: {tables.length} / {qrLimit} used
                    </span>
                )}
            </div>
            <p className="text-wood/60 mb-8">Manage tables and generate specific QR codes for ordering.</p>

            {/* Add Table Form */}
            <form onSubmit={handleAddTable} className="bg-white p-6 rounded-2xl shadow-sm border border-wood/10 mb-8 flex flex-col md:flex-row md:items-end gap-4">
                <div className="flex-1">
                    <label htmlFor="new-table-number" className="block text-sm font-medium text-dark/70 mb-1">New Table Number / Name</label>
                    <input
                        id="new-table-number"
                        value={newTableNum}
                        onChange={(e) => setNewTableNum(e.target.value)}
                        placeholder="e.g. Table 5 or Window A"
                        className="w-full px-4 py-3 border border-wood/20 rounded-xl focus:ring-wood focus:border-wood outline-none"
                    />
                </div>
                <button
                    type="submit"
                    disabled={submitting || !newTableNum.trim()}
                    className="bg-wood text-cream px-8 py-3 rounded-xl hover:opacity-90 transition-opacity font-medium h-[50px] w-full md:w-auto disabled:opacity-50"
                >
                    {submitting ? 'Adding...' : '+ Add Table'}
                </button>
            </form>

            {/* Table Grid */}
            {error && (
                <div className="mb-6 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">
                    {error}
                </div>
            )}
            {loading ? (
                <div className="text-center py-12 text-wood/40">Loading tables...</div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {tables.map(table => (
                        <div key={table.id} className="bg-white rounded-2xl p-6 shadow-sm border border-wood/10 flex flex-col items-center text-center">
                            <h3 className="text-2xl font-bold text-wood mb-4">Table {table.tableNumber}</h3>

                            <div className="bg-white p-2 border border-wood/10 rounded-lg mb-4 flex justify-center items-center min-h-[200px]">
                                {table.qrCodeData ? (
                                    <Image src={table.qrCodeData} alt={`QR Code for Table ${table.tableNumber}`} width={192} height={192} unoptimized className="w-48 h-48" />
                                ) : (
                                    <span className="text-sm text-red-500">QR Missing</span>
                                )}
                            </div>

                            <div className="flex gap-2 w-full">
                                <button
                                    type="button"
                                    disabled={!table.qrCodeData}
                                    onClick={() => downloadQR(table.qrCodeData, table.tableNumber)}
                                    className="flex-1 bg-cream text-wood py-2 rounded-lg hover:bg-wood/10 transition-colors font-medium border border-wood/20 disabled:opacity-40 disabled:cursor-not-allowed"
                                >
                                    Download QR
                                </button>
                                <button
                                    type="button"
                                    onClick={() => handleDelete(table.id)}
                                    aria-label={`Delete Table ${table.tableNumber}`}
                                    title={`Delete Table ${table.tableNumber}`}
                                    className="px-4 py-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors border border-red-200 inline-flex items-center justify-center"
                                >
                                    <Trash2 size={18} />
                                </button>
                            </div>
                            <a href={`/scan/${cafe_slug}/${table.id}`} target="_blank" className="mt-4 text-xs text-wood/40 hover:text-wood underline">
                                Test Link
                            </a>
                        </div>
                    ))}

                    {tables.length === 0 && (
                        <div className="col-span-full text-center py-12 text-wood/40 bg-cream/30 rounded-2xl border border-dashed border-wood/20">
                            No tables added yet. Add one to generate a QR code.
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
