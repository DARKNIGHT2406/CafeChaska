'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, BookOpen, Boxes, Plus, RefreshCw, Scale, ShoppingBag, Trash2 } from 'lucide-react';
import { API_URL } from '@/config';
import { getAuthHeaders } from '@/lib/cafeAuth';
import { COMPATIBLE_INPUT_UNITS, RECIPE_BASE_UNITS } from '@/lib/recipeInventory';

export default function RecipeStockPanel({ cafeSlug, recipeInventoryEnabled }) {
    const [subTab, setSubTab] = useState('stock'); // 'stock' | 'recipes' | 'ledger'
    const [ingredients, setIngredients] = useState([]);
    const [ledger, setLedger] = useState([]);
    const [syncFailures, setSyncFailures] = useState([]);
    const [retryingFailureId, setRetryingFailureId] = useState('');
    const [menuItems, setMenuItems] = useState([]);
    const [recipes, setRecipes] = useState([]);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [statusMsg, setStatusMsg] = useState('');

    // New ingredient state
    const [newIngName, setNewIngName] = useState('');
    const [newIngUnit, setNewIngUnit] = useState('g');
    const [newIngOpening, setNewIngOpening] = useState('');
    const [newIngThreshold, setNewIngThreshold] = useState('0');

    // Purchase / Wastage / Physical Count panel
    const [selectedIngId, setSelectedIngId] = useState('');
    const [stockAction, setStockAction] = useState('purchase');
    const [actionQty, setActionQty] = useState('');
    const [actionUnit, setActionUnit] = useState('kg');
    const [actionRef, setActionRef] = useState('');
    const [actionNotes, setActionNotes] = useState('');

    // SOP Recipe Mapper
    const [selectedMenuId, setSelectedMenuId] = useState('');
    const [recipeDraftLines, setRecipeDraftLines] = useState([]);

    const fetchAllRecipeData = useCallback(async () => {
        const [ingRes, recRes] = await Promise.all([
            fetch(`${API_URL}/api/inventory/${cafeSlug}/ingredients`, {
                headers: getAuthHeaders(),
                credentials: 'include',
            }),
            fetch(`${API_URL}/api/inventory/${cafeSlug}/recipes`, {
                headers: getAuthHeaders(),
                credentials: 'include',
            }),
        ]);
        const [ingJson, recJson] = await Promise.all([
            ingRes.json().catch(() => ({})),
            recRes.json().catch(() => ({})),
        ]);
        if (!ingRes.ok) throw new Error(ingJson.message || 'Failed to load raw materials');
        if (!recRes.ok) throw new Error(recJson.message || 'Failed to load recipes');

        const ings = Array.isArray(ingJson.ingredients) ? ingJson.ingredients : [];
        const items = Array.isArray(recJson.menuItems) ? recJson.menuItems : [];
        const recs = Array.isArray(recJson.recipes) ? recJson.recipes : [];

        setIngredients(ings);
        setLedger(Array.isArray(ingJson.ledger) ? ingJson.ledger : []);
        setSyncFailures(Array.isArray(ingJson.syncFailures) ? ingJson.syncFailures : []);
        setMenuItems(items);
        setRecipes(recs);
        return { ings, items, recs };
    }, [cafeSlug]);

    useEffect(() => {
        let active = true;
        const init = async () => {
            try {
                const { ings, items, recs } = await fetchAllRecipeData();
                if (!active) return;
                if (ings.length > 0) {
                    setSelectedIngId((cur) => cur || ings[0].id);
                    const unit = ings[0].baseUnit;
                    setActionUnit(unit === 'g' ? 'kg' : unit === 'ml' ? 'l' : 'pcs');
                }
                if (items.length > 0) {
                    const firstMenuId = items[0].id;
                    setSelectedMenuId(firstMenuId);
                    setRecipeDraftLines(
                        recs
                            .filter((r) => r.menuItemId === firstMenuId)
                            .map((r) => ({ ingredientId: r.ingredientId, quantityPerUnit: String(r.quantityPerUnit) }))
                    );
                }
            } catch (err) {
                if (active) setError(err.message || 'Unable to load recipe inventory');
            } finally {
                if (active) setLoading(false);
            }
        };
        init();
        return () => { active = false; };
    }, [fetchAllRecipeData]);

    const handleSelectMenu = (menuItemId) => {
        setSelectedMenuId(menuItemId);
        setRecipeDraftLines(
            recipes
                .filter((r) => r.menuItemId === menuItemId)
                .map((r) => ({ ingredientId: r.ingredientId, quantityPerUnit: String(r.quantityPerUnit) }))
        );
    };

    const handleCreateIngredient = async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        setStatusMsg('');
        try {
            const res = await fetch(`${API_URL}/api/inventory/${cafeSlug}/ingredients`, {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({
                    name: newIngName.trim(),
                    baseUnit: newIngUnit,
                    initialStock: newIngOpening === '' ? 0 : Number(newIngOpening),
                    lowStockThreshold: newIngThreshold === '' ? 0 : Number(newIngThreshold),
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || 'Failed to add ingredient');
            setNewIngName('');
            setNewIngOpening('');
            setNewIngThreshold('0');
            setStatusMsg(`Added raw material "${data.ingredient.name}" (${data.ingredient.baseUnit}).`);
            await fetchAllRecipeData();
            setSelectedIngId(data.ingredient.id);
            setActionUnit(data.ingredient.baseUnit === 'g' ? 'kg' : data.ingredient.baseUnit === 'ml' ? 'l' : 'pcs');
        } catch (err) {
            setError(err.message || 'Failed to add ingredient');
        } finally {
            setBusy(false);
        }
    };

    const selectedIng = ingredients.find((i) => i.id === selectedIngId) || null;
    const compatibleUnits = selectedIng ? COMPATIBLE_INPUT_UNITS[selectedIng.baseUnit] || [selectedIng.baseUnit] : ['g', 'kg'];

    const handleStockAction = async (e) => {
        e.preventDefault();
        if (!selectedIngId) return;
        setBusy(true);
        setError('');
        setStatusMsg('');
        try {
            const numericVal = Number(actionQty);
            const payload =
                stockAction === 'physical_count'
                    ? { action: 'physical_count', actualStock: numericVal, inputUnit: actionUnit, notes: actionNotes.trim() }
                    : { action: stockAction, quantity: numericVal, inputUnit: actionUnit, refId: actionRef.trim(), notes: actionNotes.trim() };

            const res = await fetch(`${API_URL}/api/inventory/${cafeSlug}/ingredients/${selectedIngId}`, {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify(payload),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || 'Failed to update stock');
            setActionQty('');
            setActionRef('');
            setActionNotes('');
            if (data.variance) {
                setStatusMsg(
                    `Physical count saved for ${data.ingredient.name}: Theoretical ${data.variance.theoreticalStock} -> Actual ${data.variance.actualStock} ${data.ingredient.baseUnit} (Variance: ${data.variance.variance >= 0 ? '+' : ''}${data.variance.variance}).`
                );
            } else {
                setStatusMsg(
                    `Updated ${data.ingredient.name}: new balance ${data.ingredient.currentStock} ${data.ingredient.baseUnit}.`
                );
            }
            await fetchAllRecipeData();
        } catch (err) {
            setError(err.message || 'Failed to adjust stock');
        } finally {
            setBusy(false);
        }
    };

    const handleDeleteIngredient = async (ing) => {
        setBusy(true);
        setError('');
        setStatusMsg('');
        try {
            const res = await fetch(`${API_URL}/api/inventory/${cafeSlug}/ingredients/${ing.id}`, {
                method: 'DELETE',
                headers: getAuthHeaders(),
                credentials: 'include',
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || 'Cannot delete ingredient');
            setStatusMsg(`Deleted "${ing.name}".`);
            await fetchAllRecipeData();
        } catch (err) {
            setError(err.message || 'Cannot delete ingredient');
        } finally {
            setBusy(false);
        }
    };

    const handleSaveRecipe = async (e) => {
        e.preventDefault();
        if (!selectedMenuId) return;
        setBusy(true);
        setError('');
        setStatusMsg('');
        try {
            const lines = recipeDraftLines
                .filter((l) => l.ingredientId && Number(l.quantityPerUnit) > 0)
                .map((l) => ({ ingredientId: l.ingredientId, quantityPerUnit: Number(l.quantityPerUnit) }));
            const res = await fetch(`${API_URL}/api/inventory/${cafeSlug}/recipes`, {
                method: 'PUT',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ menuItemId: selectedMenuId, lines }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || 'Failed to save SOP recipe');
            setStatusMsg(`Saved SOP recipe (${data.recipes.length} ingredient(s)).`);
            await fetchAllRecipeData();
        } catch (err) {
            setError(err.message || 'Failed to save SOP recipe');
        } finally {
            setBusy(false);
        }
    };

    const handleRetrySyncFailure = async (failure) => {
        setRetryingFailureId(failure.id);
        setError('');
        setStatusMsg('');
        try {
            const res = await fetch(`${API_URL}/api/inventory/${cafeSlug}/sync-failures/${failure.id}/retry`, {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || 'Retry failed');
            setStatusMsg(data.message || `Recovered stock sync for order #${failure.orderId.slice(0, 8).toUpperCase()}.`);
            await fetchAllRecipeData();
        } catch (err) {
            setError(err.message || 'Failed to retry stock sync');
        } finally {
            setRetryingFailureId('');
        }
    };

    return (
        <div className="space-y-6">
            {syncFailures.length > 0 && (
                <div role="alert" className="bg-red-50 border border-red-200 rounded-2xl p-4 space-y-2.5">
                    <div className="flex items-center gap-2 text-red-900 font-bold text-sm">
                        <AlertTriangle size={16} className="text-red-600 shrink-0" />
                        <span>
                            {syncFailures.length} failed recipe stock sync{syncFailures.length === 1 ? '' : 's'} need{syncFailures.length === 1 ? 's' : ''} retry
                        </span>
                    </div>
                    <p className="text-xs text-red-800/85">
                        Orders were not blocked, but automatic stock {syncFailures[0]?.operation === 'reverse' ? 'reversal' : 'deduction'} hit an error. Retry safely below (idempotent — never double-deducts).
                    </p>
                    <div className="space-y-2">
                        {syncFailures.map((failure) => (
                            <div
                                key={failure.id}
                                className="flex flex-wrap items-center justify-between gap-2 bg-white border border-red-200/80 rounded-xl px-3 py-2 text-xs"
                            >
                                <div className="space-y-0.5">
                                    <p className="font-semibold text-dark">
                                        Order #{failure.orderId.slice(0, 8).toUpperCase()} •{' '}
                                        <span className="font-mono uppercase">{failure.operation}</span> • Attempt #{failure.attempts}
                                    </p>
                                    {failure.errorMessage && (
                                        <p className="text-[11px] text-red-700">{failure.errorMessage}</p>
                                    )}
                                </div>
                                <button
                                    type="button"
                                    disabled={busy || retryingFailureId === failure.id}
                                    onClick={() => handleRetrySyncFailure(failure)}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 text-white font-bold hover:bg-red-700 disabled:opacity-50"
                                >
                                    <RefreshCw size={12} className={retryingFailureId === failure.id ? 'animate-spin' : ''} />
                                    {retryingFailureId === failure.id ? 'Retrying...' : 'Retry Sync'}
                                </button>
                            </div>
                        ))}
                    </div>
                </div>
            )}
            <div className={`px-4 py-3 rounded-2xl border flex flex-wrap items-center justify-between gap-2 text-xs ${
                recipeInventoryEnabled
                    ? 'bg-green-50 border-green-200 text-green-900'
                    : 'bg-amber-50 border-amber-200 text-amber-950'
            }`}>
                <span>
                    Automatic recipe deduction on paid/completed orders is{' '}
                    <strong>{recipeInventoryEnabled ? 'ENABLED' : 'OFF (Optional)'}</strong>.
                </span>
                <Link href={`/${cafeSlug}/settings`} className="font-bold underline">
                    Toggle in Settings
                </Link>
            </div>

            {error && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">
                    {error}
                </div>
            )}
            {statusMsg && (
                <div role="status" className="bg-green-50 border border-green-200 text-green-800 px-4 py-3 rounded-xl text-sm">
                    {statusMsg}
                </div>
            )}

            <div className="flex flex-wrap gap-2">
                <button
                    type="button"
                    onClick={() => setSubTab('stock')}
                    className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold border ${
                        subTab === 'stock' ? 'bg-wood text-cream border-wood' : 'bg-white text-dark/75 border-wood/20'
                    }`}
                >
                    <Boxes size={14} /> Raw Materials &amp; Purchase/Audit
                </button>
                <button
                    type="button"
                    onClick={() => setSubTab('recipes')}
                    className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold border ${
                        subTab === 'recipes' ? 'bg-wood text-cream border-wood' : 'bg-white text-dark/75 border-wood/20'
                    }`}
                >
                    <BookOpen size={14} /> Menu SOP Recipes
                </button>
                <button
                    type="button"
                    onClick={() => setSubTab('ledger')}
                    className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold border ${
                        subTab === 'ledger' ? 'bg-wood text-cream border-wood' : 'bg-white text-dark/75 border-wood/20'
                    }`}
                >
                    <Scale size={14} /> Stock Ledger ({ledger.length})
                </button>
            </div>

            {loading ? (
                <div className="bg-white rounded-2xl p-8 text-center text-sm text-dark/55 border border-wood/10">
                    Loading raw materials &amp; recipes...
                </div>
            ) : subTab === 'stock' ? (
                <div className="space-y-6">
                    <form onSubmit={handleCreateIngredient} className="bg-white rounded-2xl border border-wood/15 p-5 shadow-sm space-y-3">
                        <h3 className="text-sm font-bold text-dark">Add Raw Material Ingredient</h3>
                        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                            <input
                                type="text"
                                required
                                placeholder="e.g. Milk, Coffee Beans, Burger Buns"
                                value={newIngName}
                                onChange={(e) => setNewIngName(e.target.value)}
                                className="px-3 py-2 rounded-xl border border-wood/20 text-sm bg-cream/20"
                            />
                            <select
                                value={newIngUnit}
                                onChange={(e) => setNewIngUnit(e.target.value)}
                                className="px-3 py-2 rounded-xl border border-wood/20 text-sm bg-white"
                            >
                                {RECIPE_BASE_UNITS.map((u) => (
                                    <option key={u} value={u}>Base unit: {u}</option>
                                ))}
                            </select>
                            <input
                                type="number"
                                step="any"
                                min="0"
                                placeholder="Opening stock (base unit)"
                                value={newIngOpening}
                                onChange={(e) => setNewIngOpening(e.target.value)}
                                className="px-3 py-2 rounded-xl border border-wood/20 text-sm bg-cream/20"
                            />
                            <div className="flex gap-2">
                                <input
                                    type="number"
                                    step="any"
                                    min="0"
                                    placeholder="Low alert"
                                    value={newIngThreshold}
                                    onChange={(e) => setNewIngThreshold(e.target.value)}
                                    className="w-24 px-2.5 py-2 rounded-xl border border-wood/20 text-sm bg-cream/20"
                                />
                                <button
                                    type="submit"
                                    disabled={busy}
                                    className="flex-1 px-4 py-2 rounded-xl bg-wood text-cream text-xs font-bold hover:opacity-90 disabled:opacity-50"
                                >
                                    Add
                                </button>
                            </div>
                        </div>
                    </form>

                    {ingredients.length > 0 && (
                        <form onSubmit={handleStockAction} className="bg-white rounded-2xl border border-wood/15 p-5 shadow-sm space-y-3">
                            <h3 className="text-sm font-bold text-dark flex items-center gap-2">
                                <ShoppingBag size={15} className="text-wood" /> Purchase Entry, Wastage &amp; Physical Audit
                            </h3>
                            <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
                                <select
                                    value={selectedIngId}
                                    onChange={(e) => {
                                        const id = e.target.value;
                                        setSelectedIngId(id);
                                        const found = ingredients.find((i) => i.id === id);
                                        if (found) setActionUnit(found.baseUnit === 'g' ? 'kg' : found.baseUnit === 'ml' ? 'l' : 'pcs');
                                    }}
                                    className="px-3 py-2 rounded-xl border border-wood/20 text-sm bg-white"
                                >
                                    {ingredients.map((i) => (
                                        <option key={i.id} value={i.id}>
                                            {i.name} ({i.currentStock} {i.baseUnit})
                                        </option>
                                    ))}
                                </select>
                                <select
                                    value={stockAction}
                                    onChange={(e) => setStockAction(e.target.value)}
                                    className="px-3 py-2 rounded-xl border border-wood/20 text-sm bg-white"
                                >
                                    <option value="purchase">Purchase Bill (+)</option>
                                    <option value="wastage">Wastage (-)</option>
                                    <option value="physical_count">Physical Count (Variance)</option>
                                </select>
                                <input
                                    type="number"
                                    step="any"
                                    min={stockAction === 'physical_count' ? '0' : '0.001'}
                                    required
                                    placeholder={stockAction === 'physical_count' ? 'Actual count' : 'Quantity'}
                                    value={actionQty}
                                    onChange={(e) => setActionQty(e.target.value)}
                                    className="px-3 py-2 rounded-xl border border-wood/20 text-sm bg-cream/20"
                                />
                                <select
                                    value={actionUnit}
                                    onChange={(e) => setActionUnit(e.target.value)}
                                    className="px-3 py-2 rounded-xl border border-wood/20 text-sm bg-white"
                                >
                                    {compatibleUnits.map((u) => (
                                        <option key={u} value={u}>{u}</option>
                                    ))}
                                </select>
                                <input
                                    type="text"
                                    placeholder="Invoice # / note"
                                    value={stockAction === 'purchase' ? actionRef : actionNotes}
                                    onChange={(e) => (stockAction === 'purchase' ? setActionRef(e.target.value) : setActionNotes(e.target.value))}
                                    className="px-3 py-2 rounded-xl border border-wood/20 text-sm bg-cream/20"
                                />
                            </div>
                            <div className="flex justify-end">
                                <button
                                    type="submit"
                                    disabled={busy}
                                    className="px-5 py-2 rounded-xl bg-dark text-white text-xs font-bold hover:bg-wood disabled:opacity-50"
                                >
                                    {busy ? 'Saving...' : 'Record Ledger Entry'}
                                </button>
                            </div>
                        </form>
                    )}

                    <div className="bg-white rounded-2xl border border-wood/15 shadow-sm overflow-x-auto">
                        <table className="w-full text-left text-sm">
                            <thead className="bg-cream/50 text-xs uppercase text-dark/60 border-b border-wood/10">
                                <tr>
                                    <th className="px-4 py-2.5">Ingredient</th>
                                    <th className="px-4 py-2.5">Unit</th>
                                    <th className="px-4 py-2.5 text-right">Current Stock</th>
                                    <th className="px-4 py-2.5 text-right">Low Alert</th>
                                    <th className="px-4 py-2.5">Status</th>
                                    <th className="px-4 py-2.5 text-right">Delete</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-wood/10">
                                {ingredients.length === 0 ? (
                                    <tr>
                                        <td colSpan={6} className="px-4 py-6 text-center text-dark/50">No ingredients added yet.</td>
                                    </tr>
                                ) : (
                                    ingredients.map((ing) => (
                                        <tr key={ing.id}>
                                            <td className="px-4 py-2.5 font-semibold text-dark">{ing.name}</td>
                                            <td className="px-4 py-2.5 font-mono text-xs">{ing.baseUnit}</td>
                                            <td className="px-4 py-2.5 text-right font-mono font-bold">{ing.currentStock}</td>
                                            <td className="px-4 py-2.5 text-right font-mono text-xs">{ing.lowStockThreshold}</td>
                                            <td className="px-4 py-2.5">
                                                {ing.isLowStock ? (
                                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900">
                                                        <AlertTriangle size={11} /> Low Stock
                                                    </span>
                                                ) : (
                                                    <span className="inline-block px-2 py-0.5 rounded-full text-[11px] font-bold bg-green-100 text-green-800">OK</span>
                                                )}
                                            </td>
                                            <td className="px-4 py-2.5 text-right">
                                                <button
                                                    type="button"
                                                    disabled={busy}
                                                    onClick={() => handleDeleteIngredient(ing)}
                                                    className="p-1 text-red-600 hover:bg-red-50 rounded"
                                                    aria-label={`Delete ${ing.name}`}
                                                >
                                                    <Trash2 size={14} />
                                                </button>
                                            </td>
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            ) : subTab === 'recipes' ? (
                <form onSubmit={handleSaveRecipe} className="bg-white rounded-2xl border border-wood/15 p-6 shadow-sm space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <h3 className="text-base font-bold text-dark">Menu SOP Mapper</h3>
                            <p className="text-xs text-dark/60">Attach raw ingredients (in base units) consumed per 1 plate/cup.</p>
                        </div>
                        <select
                            value={selectedMenuId}
                            onChange={(e) => handleSelectMenu(e.target.value)}
                            className="px-3.5 py-2 rounded-xl border border-wood/20 bg-white text-sm font-medium"
                        >
                            {menuItems.map((m) => (
                                <option key={m.id} value={m.id}>{m.name} (₹{m.price})</option>
                            ))}
                        </select>
                    </div>

                    <div className="space-y-2.5">
                        {recipeDraftLines.map((line, idx) => {
                            const matched = ingredients.find((i) => i.id === line.ingredientId);
                            return (
                                <div key={`${line.ingredientId}-${idx}`} className="flex flex-wrap gap-2 items-center">
                                    <select
                                        value={line.ingredientId}
                                        onChange={(e) => {
                                            const val = e.target.value;
                                            setRecipeDraftLines((prev) => prev.map((r, i) => (i === idx ? { ...r, ingredientId: val } : r)));
                                        }}
                                        className="flex-1 min-w-[180px] px-3 py-2 rounded-xl border border-wood/20 bg-white text-sm"
                                    >
                                        {ingredients.map((i) => (
                                            <option key={i.id} value={i.id}>{i.name} ({i.baseUnit})</option>
                                        ))}
                                    </select>
                                    <input
                                        type="number"
                                        step="any"
                                        min="0.001"
                                        required
                                        value={line.quantityPerUnit}
                                        onChange={(e) => {
                                            const val = e.target.value;
                                            setRecipeDraftLines((prev) => prev.map((r, i) => (i === idx ? { ...r, quantityPerUnit: val } : r)));
                                        }}
                                        placeholder="Qty per plate"
                                        className="w-36 px-3 py-2 rounded-xl border border-wood/20 bg-cream/20 text-sm"
                                    />
                                    <span className="text-xs font-mono text-dark/65 w-10">{matched?.baseUnit || ''}</span>
                                    <button
                                        type="button"
                                        onClick={() => setRecipeDraftLines((prev) => prev.filter((_, i) => i !== idx))}
                                        className="p-2 text-red-600 hover:bg-red-50 rounded-lg"
                                        aria-label="Remove recipe line"
                                    >
                                        <Trash2 size={14} />
                                    </button>
                                </div>
                            );
                        })}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                        <button
                            type="button"
                            disabled={ingredients.length === 0}
                            onClick={() =>
                                setRecipeDraftLines((prev) => [
                                    ...prev,
                                    { ingredientId: ingredients[0]?.id || '', quantityPerUnit: '1' },
                                ])
                            }
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-wood/25 text-wood text-xs font-bold hover:bg-cream disabled:opacity-40"
                        >
                            <Plus size={14} /> Add Ingredient Line
                        </button>
                        <button
                            type="submit"
                            disabled={busy || !selectedMenuId}
                            className="px-5 py-2 rounded-xl bg-wood text-cream text-xs font-bold hover:opacity-90 disabled:opacity-50"
                        >
                            {busy ? 'Saving Recipe...' : 'Save SOP Recipe'}
                        </button>
                    </div>
                </form>
            ) : (
                <div className="bg-white rounded-2xl border border-wood/15 shadow-sm overflow-x-auto">
                    <table className="w-full text-left text-xs">
                        <thead className="bg-cream/50 uppercase text-dark/60 border-b border-wood/10">
                            <tr>
                                <th className="px-4 py-2.5">Ingredient</th>
                                <th className="px-4 py-2.5">Reason</th>
                                <th className="px-4 py-2.5 text-right">Change</th>
                                <th className="px-4 py-2.5 text-right">Balance</th>
                                <th className="px-4 py-2.5">Ref / Notes</th>
                                <th className="px-4 py-2.5">Actor</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-wood/10">
                            {ledger.length === 0 ? (
                                <tr>
                                    <td colSpan={6} className="px-4 py-6 text-center text-dark/50">No stock ledger entries yet.</td>
                                </tr>
                            ) : (
                                ledger.map((l) => (
                                    <tr key={l.id}>
                                        <td className="px-4 py-2 font-semibold text-dark">{l.ingredientName || l.ingredientId}</td>
                                        <td className="px-4 py-2 font-mono">{l.reason}</td>
                                        <td className={`px-4 py-2 text-right font-mono font-bold ${l.changeQty >= 0 ? 'text-green-700' : 'text-red-700'}`}>
                                            {l.changeQty >= 0 ? '+' : ''}{l.changeQty} {l.baseUnit}
                                        </td>
                                        <td className="px-4 py-2 text-right font-mono">{l.balanceAfter ?? '—'} {l.baseUnit}</td>
                                        <td className="px-4 py-2 text-dark/70">{[l.refId, l.notes].filter(Boolean).join(' • ') || '—'}</td>
                                        <td className="px-4 py-2 text-dark/60">{l.createdBy || '—'}</td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
