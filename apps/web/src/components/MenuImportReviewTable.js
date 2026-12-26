'use client';

import { useMemo, useState } from 'react';
import Image from 'next/image';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { clientCategoryPlaceholder, MAX_OCR_ITEMS } from '@/lib/menuOcrParser';

function makeTempId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `${Date.now()}-${Math.random()}`;
}

export default function MenuImportReviewTable({
    draftItems,
    setDraftItems,
    existingCategories = [],
    importing = false,
    onError,
    onImport,
    datalistId = 'menu-import-category-list',
}) {
    const [activeCategoryFilter, setActiveCategoryFilter] = useState('all');

    const categoryOptions = useMemo(() => {
        const set = new Set(existingCategories.map((c) => c.name).filter(Boolean));
        for (const item of draftItems) {
            if (item.category?.trim()) set.add(item.category.trim());
        }
        return Array.from(set);
    }, [existingCategories, draftItems]);

    const draftCategories = useMemo(
        () => Array.from(new Set(draftItems.map((i) => i.category).filter(Boolean))),
        [draftItems]
    );

    const visibleItems = useMemo(() => {
        if (activeCategoryFilter === 'all') return draftItems;
        return draftItems.filter((item) => item.category === activeCategoryFilter);
    }, [draftItems, activeCategoryFilter]);

    const updateDraftRow = (tempId, patch) => {
        setDraftItems((prev) =>
            prev.map((row) => {
                if (row.tempId !== tempId) return row;
                const next = { ...row, ...patch };
                if (
                    patch.category !== undefined &&
                    row.imageUrl?.startsWith('/images/menu-placeholders/')
                ) {
                    next.imageUrl = clientCategoryPlaceholder(patch.category);
                }
                return next;
            })
        );
    };

    const deleteDraftRow = (tempId) => {
        setDraftItems((prev) => prev.filter((row) => row.tempId !== tempId));
    };

    const addDraftRow = () => {
        if (draftItems.length >= MAX_OCR_ITEMS) {
            onError?.(`Maximum ${MAX_OCR_ITEMS} items allowed per import batch.`);
            return;
        }
        const defaultCat =
            activeCategoryFilter !== 'all'
                ? activeCategoryFilter
                : categoryOptions[0] || 'Specials';
        setDraftItems((prev) => [
            ...prev,
            {
                tempId: makeTempId(),
                category: defaultCat,
                name: '',
                price: 0,
                isVeg: true,
                description: '',
                imageUrl: clientCategoryPlaceholder(defaultCat),
            },
        ]);
    };

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-1.5">
                    <button
                        type="button"
                        onClick={() => setActiveCategoryFilter('all')}
                        className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${activeCategoryFilter === 'all'
                            ? 'bg-wood text-cream'
                            : 'bg-cream text-dark/70 hover:bg-wood/10'
                            }`}
                    >
                        All ({draftItems.length})
                    </button>
                    {draftCategories.map((catName) => (
                        <button
                            key={catName}
                            type="button"
                            onClick={() => setActiveCategoryFilter(catName)}
                            className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${activeCategoryFilter === catName
                                ? 'bg-wood text-cream'
                                : 'bg-cream text-dark/70 hover:bg-wood/10'
                                }`}
                        >
                            {catName}
                        </button>
                    ))}
                </div>

                <button
                    type="button"
                    onClick={addDraftRow}
                    disabled={draftItems.length >= MAX_OCR_ITEMS || importing}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-cream text-wood border border-wood/25 text-xs font-bold hover:bg-wood hover:text-cream transition-colors disabled:opacity-50"
                >
                    <Plus size={14} />
                    Add Row
                </button>
            </div>

            <datalist id={datalistId}>
                {categoryOptions.map((c) => (
                    <option key={c} value={c} />
                ))}
            </datalist>

            {visibleItems.length === 0 ? (
                <p className="text-center py-8 text-sm text-dark/50">
                    No rows in this filter. Click &quot;+ Add Row&quot; or select &quot;All&quot;.
                </p>
            ) : (
                <div className="space-y-3">
                    {visibleItems.map((row) => (
                        <div
                            key={row.tempId}
                            className="p-3.5 rounded-2xl border border-wood/15 bg-cream/20 grid grid-cols-1 md:grid-cols-12 gap-3 items-start"
                        >
                            {/* Image + Veg Toggle */}
                            <div className="md:col-span-2 flex md:flex-col items-center gap-2.5">
                                <Image
                                    src={row.imageUrl || clientCategoryPlaceholder(row.category)}
                                    alt={row.category || 'Dish'}
                                    width={64}
                                    height={48}
                                    unoptimized
                                    className="w-16 h-12 rounded-xl object-cover border border-wood/15 bg-white shrink-0"
                                />
                                <button
                                    type="button"
                                    onClick={() => updateDraftRow(row.tempId, { isVeg: !row.isVeg })}
                                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-bold transition-colors ${row.isVeg
                                        ? 'bg-green-50 border-green-300 text-green-800'
                                        : 'bg-red-50 border-red-300 text-red-700'
                                        }`}
                                >
                                    <span
                                        className={`w-2.5 h-2.5 rounded-sm border flex items-center justify-center ${row.isVeg ? 'border-green-700' : 'border-red-700'}`}
                                    >
                                        <span
                                            className={`w-1.5 h-1.5 rounded-full ${row.isVeg ? 'bg-green-600' : 'bg-red-600'}`}
                                        />
                                    </span>
                                    {row.isVeg ? 'Veg' : 'Non-Veg'}
                                </button>
                            </div>

                            {/* Category, Name, Price */}
                            <div className="md:col-span-5 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                <div>
                                    <label htmlFor={`ocr-cat-${row.tempId}`} className="block text-[10px] font-bold uppercase text-dark/50 mb-1">
                                        Category
                                    </label>
                                    <input
                                        id={`ocr-cat-${row.tempId}`}
                                        type="text"
                                        list={datalistId}
                                        maxLength={60}
                                        value={row.category}
                                        onChange={(e) => updateDraftRow(row.tempId, { category: e.target.value })}
                                        className="w-full px-3 py-1.5 rounded-lg border border-wood/20 bg-white text-xs text-dark focus:border-wood focus:outline-none"
                                    />
                                </div>
                                <div>
                                    <label htmlFor={`ocr-price-${row.tempId}`} className="block text-[10px] font-bold uppercase text-dark/50 mb-1">
                                        Price (₹)
                                    </label>
                                    <input
                                        id={`ocr-price-${row.tempId}`}
                                        type="number"
                                        min={0}
                                        max={99999}
                                        step="0.01"
                                        value={row.price}
                                        onChange={(e) => updateDraftRow(row.tempId, { price: e.target.value })}
                                        className="w-full px-3 py-1.5 rounded-lg border border-wood/20 bg-white text-xs font-semibold text-dark focus:border-wood focus:outline-none"
                                    />
                                </div>
                                <div className="sm:col-span-2">
                                    <label htmlFor={`ocr-name-${row.tempId}`} className="block text-[10px] font-bold uppercase text-dark/50 mb-1">
                                        Item Name
                                    </label>
                                    <input
                                        id={`ocr-name-${row.tempId}`}
                                        type="text"
                                        maxLength={100}
                                        value={row.name}
                                        onChange={(e) => updateDraftRow(row.tempId, { name: e.target.value })}
                                        placeholder="Dish name"
                                        className="w-full px-3 py-1.5 rounded-lg border border-wood/20 bg-white text-xs font-semibold text-dark focus:border-wood focus:outline-none"
                                    />
                                </div>
                            </div>

                            {/* Description + Delete */}
                            <div className="md:col-span-5 flex items-end gap-2">
                                <div className="flex-1">
                                    <label htmlFor={`ocr-desc-${row.tempId}`} className="block text-[10px] font-bold uppercase text-dark/50 mb-1">
                                        Description (optional)
                                    </label>
                                    <textarea
                                        id={`ocr-desc-${row.tempId}`}
                                        rows={2}
                                        maxLength={250}
                                        value={row.description}
                                        onChange={(e) => updateDraftRow(row.tempId, { description: e.target.value })}
                                        placeholder="Brief 1-line description"
                                        className="w-full px-3 py-1.5 rounded-lg border border-wood/20 bg-white text-xs text-dark focus:border-wood focus:outline-none resize-none"
                                    />
                                </div>
                                <button
                                    type="button"
                                    disabled={importing}
                                    onClick={() => deleteDraftRow(row.tempId)}
                                    title="Delete row"
                                    aria-label={`Delete ${row.name || 'row'}`}
                                    className="p-2 rounded-lg text-red-600 bg-white border border-red-200 hover:bg-red-50 shrink-0 disabled:opacity-40"
                                >
                                    <Trash2 size={15} />
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            <div className="flex justify-end pt-2">
                <button
                    type="button"
                    disabled={importing || draftItems.length === 0}
                    onClick={onImport}
                    className="inline-flex items-center gap-2 bg-wood text-cream px-5 py-2.5 rounded-xl font-bold text-xs md:text-sm hover:opacity-90 disabled:opacity-50"
                >
                    {importing ? (
                        <>
                            <Loader2 size={15} className="animate-spin" />
                            Importing...
                        </>
                    ) : (
                        <>Import {draftItems.length} Items to Menu</>
                    )}
                </button>
            </div>
        </div>
    );
}
