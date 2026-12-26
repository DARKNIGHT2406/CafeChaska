'use client';

import { use, useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Download, Package, PlusCircle, RefreshCw } from 'lucide-react';
import RecipeStockPanel from '@/components/inventory/RecipeStockPanel';
import { API_URL } from '@/config';
import { useCafe } from '@/context/CafeContext';
import { getAuthHeaders } from '@/lib/cafeAuth';
import { getTodayIstDate, INVENTORY_UNITS, roundStock } from '@/lib/inventory';
import { getDefaultRouteForRole, PERMISSIONS } from '@/lib/permissions';

export default function DailyInventoryPage({ params }) {
    const { cafe_slug } = use(params);
    const router = useRouter();
    const { cafe, user, can, isAuthenticated, loading: cafeLoading } = useCafe();
    const canManageInventory = can(PERMISSIONS.INVENTORY_MANAGE);
    const userRole = user?.role || 'staff';
    const displayCafeName = cafe?.name || cafe_slug;

    const [selectedDate, setSelectedDate] = useState(() => getTodayIstDate());
    const [viewMode, setViewMode] = useState('manual'); // 'manual' | 'recipe'
    const [entries, setEntries] = useState([]);
    const [suggestedItems, setSuggestedItems] = useState([]);
    const [history, setHistory] = useState([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [warningBanner, setWarningBanner] = useState('');
    const [successMessage, setSuccessMessage] = useState('');

    // Form state
    const [itemName, setItemName] = useState('');
    const [unit, setUnit] = useState('kg');
    const [openingStock, setOpeningStock] = useState('');
    const [purchasedStock, setPurchasedStock] = useState('0');
    const [closingStock, setClosingStock] = useState('');
    const [notes, setNotes] = useState('');

    const fetchAndApplyInventory = useCallback(async (dateStr) => {
        const res = await fetch(`${API_URL}/api/inventory/${cafe_slug}?date=${encodeURIComponent(dateStr)}`, {
            headers: getAuthHeaders(),
            credentials: 'include',
        });
        if (res.status === 401) {
            router.push('/login');
            return;
        }
        if (res.status === 403) {
            router.push(getDefaultRouteForRole(cafe_slug, userRole));
            return;
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            throw new Error(data.message || 'Failed to load inventory');
        }
        setEntries(Array.isArray(data.entries) ? data.entries : []);
        setSuggestedItems(Array.isArray(data.suggestedItems) ? data.suggestedItems : []);
        setHistory(Array.isArray(data.history) ? data.history : []);
    }, [cafe_slug, router, userRole]);

    const loadInventory = useCallback(async (dateStr) => {
        setLoading(true);
        setError('');
        try {
            await fetchAndApplyInventory(dateStr);
        } catch (err) {
            setError(err.message || 'Unable to load inventory');
        } finally {
            setLoading(false);
        }
    }, [fetchAndApplyInventory]);

    useEffect(() => {
        if (cafeLoading) return;
        if (!isAuthenticated) {
            router.push('/login');
            return;
        }
        if (!canManageInventory) {
            router.push(getDefaultRouteForRole(cafe_slug, userRole));
            return;
        }
        let active = true;
        const init = async () => {
            try {
                await fetchAndApplyInventory(selectedDate);
                if (active) setError('');
            } catch (err) {
                if (active) setError(err.message || 'Unable to load inventory');
            } finally {
                if (active) setLoading(false);
            }
        };
        init();
        return () => { active = false; };
    }, [cafeLoading, isAuthenticated, canManageInventory, cafe_slug, userRole, router, selectedDate, fetchAndApplyInventory]);

    const applyCarryForward = (item) => {
        setItemName(item.itemName);
        setUnit(item.unit || 'kg');
        setOpeningStock(String(item.previousClosingStock ?? 0));
        setPurchasedStock('0');
        setClosingStock('');
        setNotes('');
        setError('');
        setSuccessMessage('');
    };

    const loadEntryForEdit = (entry) => {
        setSelectedDate(entry.entryDate);
        setItemName(entry.itemName);
        setUnit(entry.unit);
        setOpeningStock(String(entry.openingStock));
        setPurchasedStock(String(entry.purchasedStock));
        setClosingStock(String(entry.closingStock));
        setNotes(entry.notes || '');
        setError('');
        setSuccessMessage('');
    };

    const openNum = Number(openingStock === '' ? 0 : openingStock);
    const purchNum = Number(purchasedStock === '' ? 0 : purchasedStock);
    const closeNum = Number(closingStock === '' ? 0 : closingStock);
    const numbersValid =
        openingStock !== '' &&
        closingStock !== '' &&
        Number.isFinite(openNum) &&
        Number.isFinite(purchNum) &&
        Number.isFinite(closeNum) &&
        openNum >= 0 &&
        purchNum >= 0 &&
        closeNum >= 0;
    const availablePreview = numbersValid ? roundStock(openNum + purchNum) : null;
    const usedPreview = numbersValid ? roundStock(openNum + purchNum - closeNum) : null;
    const overAvailablePreview = Boolean(numbersValid && closeNum > availablePreview);

    const handleSaveEntry = async (e) => {
        e.preventDefault();
        setError('');
        setWarningBanner('');
        setSuccessMessage('');

        if (!itemName.trim()) {
            setError('Enter an item name');
            return;
        }
        if (
            (openingStock !== '' && Number(openingStock) < 0) ||
            Number(purchasedStock || 0) < 0 ||
            Number(closingStock) < 0
        ) {
            setError('Negative stock values are not allowed');
            return;
        }

        setSaving(true);
        try {
            const payload = {
                entryDate: selectedDate,
                itemName: itemName.trim(),
                unit: unit.trim(),
                ...(openingStock !== '' ? { openingStock: Number(openingStock) } : {}),
                purchasedStock: purchasedStock === '' ? 0 : Number(purchasedStock),
                closingStock: Number(closingStock),
                notes: notes.trim(),
            };
            const res = await fetch(`${API_URL}/api/inventory/${cafe_slug}`, {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify(payload),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to save inventory entry');
            }
            if (data.warning) {
                setWarningBanner(data.warning);
            }
            setSuccessMessage(`Saved ${data.entry.itemName} for ${data.entry.entryDate} (Used: ${data.entry.usedStock} ${data.entry.unit}).`);
            setItemName('');
            setOpeningStock('');
            setPurchasedStock('0');
            setClosingStock('');
            setNotes('');
            await loadInventory(selectedDate);
        } catch (err) {
            setError(err.message || 'Failed to save inventory entry');
        } finally {
            setSaving(false);
        }
    };

    if (!canManageInventory) {
        return null;
    }

    return (
        <div className="max-w-6xl mx-auto space-y-6">
            <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                    <h1 className="text-3xl md:text-4xl font-bold text-wood flex items-center gap-2.5">
                        <Package size={28} /> Daily Inventory
                    </h1>
                    <p className="text-xs sm:text-sm text-dark/60 mt-1">
                        {displayCafeName} • Manual daily stock register (owner &amp; manager only). Customer orders never deduct stock automatically.
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                    {viewMode === 'manual' && (
                        <>
                            <input
                                type="date"
                                aria-label="Inventory date"
                                value={selectedDate}
                                onChange={(e) => {
                                    if (e.target.value) setSelectedDate(e.target.value);
                                }}
                                className="px-3.5 py-2 rounded-xl border border-wood/20 bg-white text-sm font-medium text-dark focus:border-wood focus:outline-none"
                            />
                            <a
                                href={`${API_URL}/api/inventory/${cafe_slug}/export`}
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-wood text-cream text-xs font-bold hover:opacity-90"
                            >
                                <Download size={14} /> Export CSV
                            </a>
                        </>
                    )}
                </div>
            </header>

            <div className="inline-flex rounded-xl border border-wood/20 bg-white p-1 gap-1">
                <button
                    type="button"
                    onClick={() => setViewMode('manual')}
                    className={`px-4 py-2 rounded-lg text-xs font-bold transition-colors ${
                        viewMode === 'manual' ? 'bg-wood text-cream' : 'text-dark/70 hover:bg-cream'
                    }`}
                >
                    Daily Stock Register
                </button>
                <button
                    type="button"
                    onClick={() => setViewMode('recipe')}
                    className={`px-4 py-2 rounded-lg text-xs font-bold transition-colors ${
                        viewMode === 'recipe' ? 'bg-wood text-cream' : 'text-dark/70 hover:bg-cream'
                    }`}
                >
                    Recipe (SOP) &amp; Auto Stock
                </button>
            </div>

            {viewMode === 'recipe' ? (
                <RecipeStockPanel
                    cafeSlug={cafe_slug}
                    recipeInventoryEnabled={Boolean(cafe?.recipeInventoryEnabled)}
                />
            ) : (
                <>

            {error && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">
                    {error}
                </div>
            )}
            {warningBanner && (
                <div role="status" className="bg-amber-50 border border-amber-300 text-amber-950 px-4 py-3 rounded-xl text-sm flex items-center gap-2">
                    <AlertTriangle size={16} className="text-amber-600 shrink-0" />
                    <span>{warningBanner}</span>
                </div>
            )}
            {successMessage && (
                <div role="status" className="bg-green-50 border border-green-200 text-green-800 px-4 py-3 rounded-xl text-sm">
                    {successMessage}
                </div>
            )}

            {suggestedItems.length > 0 && (
                <section className="bg-white rounded-2xl border border-wood/15 p-4 shadow-sm space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                        <h2 className="text-xs font-bold uppercase tracking-wider text-wood">
                            Carry-Forward From Previous Closing Stock
                        </h2>
                        <button
                            type="button"
                            onClick={() => loadInventory(selectedDate)}
                            className="text-xs text-dark/60 hover:text-wood inline-flex items-center gap-1"
                        >
                            <RefreshCw size={12} /> Refresh
                        </button>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        {suggestedItems.map((item) => (
                            <button
                                key={item.itemKey}
                                type="button"
                                onClick={() => applyCarryForward(item)}
                                className={`px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors ${
                                    item.alreadyEnteredToday
                                        ? 'bg-cream/40 border-wood/15 text-dark/60'
                                        : 'bg-cream border-wood/25 text-wood hover:bg-wood hover:text-cream'
                                }`}
                            >
                                {item.itemName} • Open: {item.previousClosingStock} {item.unit}
                                {item.alreadyEnteredToday ? ' ✓' : ''}
                            </button>
                        ))}
                    </div>
                </section>
            )}

            <section className="bg-white rounded-2xl border border-wood/15 p-6 shadow-sm space-y-4">
                <h2 className="text-lg font-bold text-dark flex items-center gap-2">
                    <PlusCircle size={18} className="text-wood" /> Record Stock for {selectedDate}
                </h2>
                <form onSubmit={handleSaveEntry} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
                        <div className="lg:col-span-2">
                            <label htmlFor="inv-item" className="block text-xs font-semibold text-dark/75 mb-1">
                                Item Name
                            </label>
                            <input
                                id="inv-item"
                                type="text"
                                required
                                maxLength={80}
                                value={itemName}
                                onChange={(e) => setItemName(e.target.value)}
                                placeholder="e.g. Milk, Coffee Beans, Sugar"
                                className="w-full px-3.5 py-2.5 rounded-xl border border-wood/20 bg-cream/20 text-sm focus:border-wood focus:outline-none"
                            />
                        </div>
                        <div>
                            <label htmlFor="inv-unit" className="block text-xs font-semibold text-dark/75 mb-1">
                                Unit
                            </label>
                            <select
                                id="inv-unit"
                                value={unit}
                                onChange={(e) => setUnit(e.target.value)}
                                className="w-full px-3 py-2.5 rounded-xl border border-wood/20 bg-white text-sm focus:border-wood focus:outline-none"
                            >
                                {INVENTORY_UNITS.map((u) => (
                                    <option key={u} value={u}>
                                        {u}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label htmlFor="inv-opening" className="block text-xs font-semibold text-dark/75 mb-1">
                                Opening Stock
                            </label>
                            <input
                                id="inv-opening"
                                type="number"
                                step="any"
                                min="0"
                                value={openingStock}
                                onChange={(e) => setOpeningStock(e.target.value)}
                                placeholder="Auto prev closing"
                                className="w-full px-3 py-2.5 rounded-xl border border-wood/20 bg-cream/20 text-sm focus:border-wood focus:outline-none"
                            />
                        </div>
                        <div>
                            <label htmlFor="inv-purchased" className="block text-xs font-semibold text-dark/75 mb-1">
                                Purchased
                            </label>
                            <input
                                id="inv-purchased"
                                type="number"
                                step="any"
                                min="0"
                                value={purchasedStock}
                                onChange={(e) => setPurchasedStock(e.target.value)}
                                className="w-full px-3 py-2.5 rounded-xl border border-wood/20 bg-cream/20 text-sm focus:border-wood focus:outline-none"
                            />
                        </div>
                        <div>
                            <label htmlFor="inv-closing" className="block text-xs font-semibold text-dark/75 mb-1">
                                Closing Stock
                            </label>
                            <input
                                id="inv-closing"
                                type="number"
                                step="any"
                                min="0"
                                required
                                value={closingStock}
                                onChange={(e) => setClosingStock(e.target.value)}
                                placeholder="0"
                                className="w-full px-3 py-2.5 rounded-xl border border-wood/20 bg-cream/20 text-sm focus:border-wood focus:outline-none"
                            />
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        <div className="text-xs text-dark/70">
                            {numbersValid ? (
                                <span>
                                    Calculated Used: <strong className="font-mono text-wood">{usedPreview} {unit}</strong>{' '}
                                    (Opening + Purchased = {availablePreview} {unit})
                                    {overAvailablePreview && (
                                        <span className="ml-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-bold">
                                            <AlertTriangle size={12} /> Closing exceeds available stock
                                        </span>
                                    )}
                                </span>
                            ) : (
                                <span>Leave Opening blank to auto-fill yesterday&apos;s Closing Stock (or 0 if first entry).</span>
                            )}
                        </div>
                        <button
                            type="submit"
                            disabled={saving}
                            className="px-5 py-2.5 rounded-xl bg-wood text-cream text-xs font-bold hover:opacity-90 disabled:opacity-50"
                        >
                            {saving ? 'Saving...' : 'Save Stock Entry'}
                        </button>
                    </div>
                </form>
            </section>

            <section className="bg-white rounded-2xl border border-wood/15 shadow-sm overflow-x-auto">
                <div className="px-5 py-3.5 border-b border-wood/10 flex items-center justify-between">
                    <h2 className="text-sm font-bold text-dark">Entries for {selectedDate}</h2>
                    <span className="text-xs text-dark/55">{entries.length} item(s)</span>
                </div>
                <table className="w-full text-left text-sm">
                    <thead className="bg-cream/50 text-xs uppercase tracking-wider text-dark/60 border-b border-wood/10">
                        <tr>
                            <th className="px-4 py-2.5">Item</th>
                            <th className="px-4 py-2.5">Unit</th>
                            <th className="px-4 py-2.5 text-right">Opening</th>
                            <th className="px-4 py-2.5 text-right">Purchased</th>
                            <th className="px-4 py-2.5 text-right">Closing</th>
                            <th className="px-4 py-2.5 text-right">Used</th>
                            <th className="px-4 py-2.5">Status</th>
                            <th className="px-4 py-2.5 text-right">Edit</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-wood/10">
                        {loading ? (
                            <tr>
                                <td colSpan={8} className="px-4 py-8 text-center text-dark/50">Loading inventory...</td>
                            </tr>
                        ) : entries.length === 0 ? (
                            <tr>
                                <td colSpan={8} className="px-4 py-8 text-center text-dark/50">
                                    No inventory recorded for {selectedDate} yet.
                                </td>
                            </tr>
                        ) : (
                            entries.map((entry) => (
                                <tr key={entry.id} className="hover:bg-cream/25">
                                    <td className="px-4 py-2.5 font-semibold text-dark">{entry.itemName}</td>
                                    <td className="px-4 py-2.5 font-mono text-xs">{entry.unit}</td>
                                    <td className="px-4 py-2.5 text-right font-mono">{entry.openingStock}</td>
                                    <td className="px-4 py-2.5 text-right font-mono">{entry.purchasedStock}</td>
                                    <td className="px-4 py-2.5 text-right font-mono">{entry.closingStock}</td>
                                    <td className="px-4 py-2.5 text-right font-mono font-bold text-wood">{entry.usedStock}</td>
                                    <td className="px-4 py-2.5">
                                        {entry.closingOverAvailable ? (
                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900">
                                                <AlertTriangle size={11} /> Closing &gt; Opening+Purchased
                                            </span>
                                        ) : (
                                            <span className="inline-block px-2 py-0.5 rounded-full text-[11px] font-bold bg-green-100 text-green-800">
                                                OK
                                            </span>
                                        )}
                                    </td>
                                    <td className="px-4 py-2.5 text-right">
                                        <button
                                            type="button"
                                            onClick={() => loadEntryForEdit(entry)}
                                            className="text-xs font-semibold text-wood hover:underline"
                                        >
                                            Edit
                                        </button>
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </section>

            <section className="bg-white rounded-2xl border border-wood/15 shadow-sm overflow-x-auto">
                <div className="px-5 py-3.5 border-b border-wood/10 flex items-center justify-between">
                    <h2 className="text-sm font-bold text-dark">Recent Inventory History</h2>
                    <span className="text-xs text-dark/55">Latest {history.length} records</span>
                </div>
                <table className="w-full text-left text-xs">
                    <thead className="bg-cream/50 uppercase tracking-wider text-dark/60 border-b border-wood/10">
                        <tr>
                            <th className="px-4 py-2.5">Date</th>
                            <th className="px-4 py-2.5">Item</th>
                            <th className="px-4 py-2.5">Unit</th>
                            <th className="px-4 py-2.5 text-right">Opening</th>
                            <th className="px-4 py-2.5 text-right">Purchased</th>
                            <th className="px-4 py-2.5 text-right">Closing</th>
                            <th className="px-4 py-2.5 text-right">Used</th>
                            <th className="px-4 py-2.5">Updated By</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-wood/10">
                        {history.length === 0 ? (
                            <tr>
                                <td colSpan={8} className="px-4 py-6 text-center text-dark/50">No inventory history yet.</td>
                            </tr>
                        ) : (
                            history.map((h) => (
                                <tr key={h.id} className="hover:bg-cream/25">
                                    <td className="px-4 py-2 font-mono">{h.entryDate}</td>
                                    <td className="px-4 py-2 font-semibold text-dark">{h.itemName}</td>
                                    <td className="px-4 py-2 font-mono">{h.unit}</td>
                                    <td className="px-4 py-2 text-right font-mono">{h.openingStock}</td>
                                    <td className="px-4 py-2 text-right font-mono">{h.purchasedStock}</td>
                                    <td className="px-4 py-2 text-right font-mono">{h.closingStock}</td>
                                    <td className="px-4 py-2 text-right font-mono font-bold text-wood">
                                        {h.usedStock}
                                        {h.closingOverAvailable ? ' ⚠' : ''}
                                    </td>
                                    <td className="px-4 py-2 text-dark/65">{h.updatedBy || '—'}</td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </section>
                </>
            )}
        </div>
    );
}
