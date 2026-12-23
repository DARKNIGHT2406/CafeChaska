'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import {
    AlertCircle,
    FileText,
    Image as ImageIcon,
    Loader2,
    Plus,
    Sparkles,
    Trash2,
    Upload,
    X,
} from 'lucide-react';
import { API_URL } from '@/config';
import { getAuthHeaders } from '@/lib/cafeAuth';

const MAX_IMAGES = 5;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_BATCH_ITEMS = 150;
const ALLOWED_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

function clientCategoryPlaceholder(categoryName) {
    const cat = String(categoryName || '').toLowerCase();
    if (/(drink|beverage|tea|chai|coffee|shake|juice|mocktail|latte|soda|cooler)/.test(cat)) {
        return '/images/menu-placeholders/beverages.svg';
    }
    if (/(burger|sandwich|wrap|roll|sub|hotdog|slider)/.test(cat)) {
        return '/images/menu-placeholders/burgers.svg';
    }
    if (/(pizza|pasta|italian|garlic bread)/.test(cat)) {
        return '/images/menu-placeholders/pizza.svg';
    }
    if (/(dessert|cake|sweet|pastry|brownie|waffle|ice\s*cream|bakery|cookie)/.test(cat)) {
        return '/images/menu-placeholders/desserts.svg';
    }
    return '/images/menu-placeholders/default.svg';
}

function formatFileSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function makeTempId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `${Date.now()}-${Math.random()}`;
}

export default function AiMenuUploadModal({
    isOpen,
    onClose,
    existingCategories = [],
    onImported,
}) {
    const [stage, setStage] = useState('upload'); // 'upload' | 'processing' | 'review'
    const [files, setFiles] = useState([]);
    const [isDragging, setIsDragging] = useState(false);
    const [processingStep, setProcessingStep] = useState(0);
    const [errorMsg, setErrorMsg] = useState('');
    const [warningMsg, setWarningMsg] = useState('');
    const [draftItems, setDraftItems] = useState([]);
    const [activeCategoryFilter, setActiveCategoryFilter] = useState('all');
    const [importing, setImporting] = useState(false);
    const fileInputRef = useRef(null);

    useEffect(() => {
        if (stage !== 'processing') return;
        const t = setTimeout(() => {
            setProcessingStep(1);
        }, 2200);
        return () => clearTimeout(t);
    }, [stage]);

    const categoryOptions = useMemo(() => {
        const set = new Set(existingCategories.map((c) => c.name).filter(Boolean));
        for (const item of draftItems) {
            if (item.category?.trim()) set.add(item.category.trim());
        }
        return Array.from(set);
    }, [existingCategories, draftItems]);

    const visibleItems = useMemo(() => {
        if (activeCategoryFilter === 'all') return draftItems;
        return draftItems.filter((item) => item.category === activeCategoryFilter);
    }, [draftItems, activeCategoryFilter]);

    if (!isOpen) return null;

    const busy = stage === 'processing' || importing;

    const addSelectedFiles = (incomingList) => {
        setErrorMsg('');
        const incoming = Array.from(incomingList || []);
        if (incoming.length === 0) return;

        const pdfIncoming = incoming.filter(
            (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name)
        );
        const imageIncoming = incoming.filter(
            (f) =>
                ALLOWED_IMAGE_MIME_TYPES.includes(f.type) ||
                /\.(jpe?g|png|webp)$/i.test(f.name)
        );
        const unknownCount = incoming.length - pdfIncoming.length - imageIncoming.length;
        if (unknownCount > 0) {
            setErrorMsg('Unsupported file type. Upload JPG, PNG, WEBP images or a PDF menu.');
            return;
        }

        if (pdfIncoming.length > 0) {
            if (pdfIncoming.length > 1 || imageIncoming.length > 0 || files.length > 0) {
                setErrorMsg('Upload either 1 PDF file OR up to 5 menu images (not both together).');
                return;
            }
            const pdf = pdfIncoming[0];
            if (pdf.size <= 0 || pdf.size > MAX_PDF_BYTES) {
                setErrorMsg('PDF menu must be between 1 byte and 10MB.');
                return;
            }
            setFiles([pdf]);
            return;
        }

        const existingHasPdf = files.some((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
        if (existingHasPdf) {
            setErrorMsg('Remove the PDF file before uploading menu images.');
            return;
        }

        const oversized = imageIncoming.find((f) => f.size <= 0 || f.size > MAX_IMAGE_BYTES);
        if (oversized) {
            setErrorMsg(`Image "${oversized.name}" exceeds the 4MB limit or is empty.`);
            return;
        }

        const next = [...files, ...imageIncoming];
        if (next.length > MAX_IMAGES) {
            setErrorMsg(`You can scan at most ${MAX_IMAGES} menu images per batch.`);
            return;
        }
        setFiles(next);
    };

    const removeFile = (index) => {
        setFiles((prev) => prev.filter((_, idx) => idx !== index));
        setErrorMsg('');
    };

    const handleExtract = async () => {
        if (files.length === 0 || busy) return;
        setErrorMsg('');
        setWarningMsg('');
        setProcessingStep(0);
        setStage('processing');

        try {
            const formData = new FormData();
            for (const f of files) {
                formData.append('files', f);
            }

            const res = await fetch(`${API_URL}/api/menu/ai-extract`, {
                method: 'POST',
                headers: getAuthHeaders(),
                credentials: 'include',
                body: formData,
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to extract menu items');
            }

            const extracted = Array.isArray(data.items) ? data.items : [];
            if (extracted.length === 0) {
                throw new Error('No menu items were detected. Try clearer menu photos.');
            }

            setDraftItems(
                extracted.map((item) => ({
                    tempId: item.tempId || makeTempId(),
                    category: String(item.category || 'Specials'),
                    name: String(item.name || ''),
                    price: Number(item.price) || 0,
                    isVeg: item.isVeg !== false,
                    description: String(item.description || ''),
                    imageUrl: String(item.imageUrl || clientCategoryPlaceholder(item.category)),
                }))
            );
            if (data.truncated) {
                setWarningMsg(`Notice: Extraction was capped at ${MAX_BATCH_ITEMS} items for this batch.`);
            }
            setActiveCategoryFilter('all');
            setStage('review');
        } catch (err) {
            setErrorMsg(err.message || 'AI extraction failed');
            setStage('upload');
        }
    };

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
        if (draftItems.length >= MAX_BATCH_ITEMS) {
            setErrorMsg(`Maximum ${MAX_BATCH_ITEMS} items allowed per import batch.`);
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

    const handleBulkImport = async () => {
        if (importing || draftItems.length === 0) return;
        setErrorMsg('');

        if (draftItems.length > MAX_BATCH_ITEMS) {
            setErrorMsg(`Cannot import more than ${MAX_BATCH_ITEMS} items at once.`);
            return;
        }

        const payloadItems = [];
        for (let i = 0; i < draftItems.length; i++) {
            const row = draftItems[i];
            const cleanName = String(row.name || '').trim();
            const cleanCat = String(row.category || '').trim();
            const numPrice = Math.round(Number(row.price) * 100) / 100;

            if (!cleanCat) {
                setErrorMsg(`Row ${i + 1}: Category name cannot be empty.`);
                return;
            }
            if (!cleanName) {
                setErrorMsg(`Row ${i + 1}: Item name cannot be empty.`);
                return;
            }
            if (!Number.isFinite(numPrice) || numPrice < 0 || numPrice > 99999) {
                setErrorMsg(`"${cleanName}": Price must be between 0 and 99999.`);
                return;
            }

            payloadItems.push({
                category: cleanCat.slice(0, 60),
                name: cleanName.slice(0, 100),
                price: numPrice,
                isVeg: Boolean(row.isVeg),
                description: String(row.description || '').trim().slice(0, 250),
                imageUrl: row.imageUrl || clientCategoryPlaceholder(cleanCat),
            });
        }

        setImporting(true);
        try {
            const res = await fetch(`${API_URL}/api/menu/bulk-import`, {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ items: payloadItems }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to import menu items');
            }
            await onImported?.(data);
        } catch (err) {
            setErrorMsg(err.message || 'Failed to import menu items');
        } finally {
            setImporting(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-3 md:p-6">
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="ai-menu-modal-title"
                className="bg-white rounded-3xl shadow-2xl border border-wood/15 w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden"
            >
                {/* Header */}
                <div className="px-6 py-4 border-b border-wood/10 flex items-center justify-between bg-cream/40">
                    <div className="flex items-center gap-2.5">
                        <div className="p-2 rounded-xl bg-wood text-cream">
                            <Sparkles size={18} />
                        </div>
                        <div>
                            <h2 id="ai-menu-modal-title" className="text-lg md:text-xl font-bold text-dark">
                                Import Menu with AI
                            </h2>
                            <p className="text-xs text-dark/55">
                                {stage === 'upload' && 'Step 1 of 3 • Upload menu photos or PDF'}
                                {stage === 'processing' && 'Step 2 of 3 • Reading menu securely'}
                                {stage === 'review' && `Step 3 of 3 • Review & edit ${draftItems.length} extracted items before saving`}
                            </p>
                        </div>
                    </div>

                    <button
                        type="button"
                        disabled={busy}
                        onClick={onClose}
                        aria-label="Close AI Menu Upload modal"
                        className="p-2 rounded-full text-dark/60 hover:bg-wood/10 hover:text-dark disabled:opacity-40"
                    >
                        <X size={20} />
                    </button>
                </div>

                {/* Alerts */}
                {(errorMsg || warningMsg) && (
                    <div className="px-6 pt-4 space-y-2">
                        {errorMsg && (
                            <div
                                role="alert"
                                className="px-4 py-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs md:text-sm flex items-center gap-2"
                            >
                                <AlertCircle size={16} className="shrink-0" />
                                <span>{errorMsg}</span>
                            </div>
                        )}
                        {warningMsg && (
                            <div className="px-4 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                                {warningMsg}
                            </div>
                        )}
                    </div>
                )}

                {/* Stage Content */}
                <div className="p-6 overflow-y-auto flex-1">
                    {stage === 'upload' && (
                        <div className="space-y-5">
                            <div
                                onDragOver={(e) => {
                                    e.preventDefault();
                                    setIsDragging(true);
                                }}
                                onDragLeave={() => setIsDragging(false)}
                                onDrop={(e) => {
                                    e.preventDefault();
                                    setIsDragging(false);
                                    addSelectedFiles(e.dataTransfer.files);
                                }}
                                className={`border-2 border-dashed rounded-2xl p-8 text-center transition-colors ${isDragging
                                    ? 'border-wood bg-cream/70'
                                    : 'border-wood/25 bg-cream/25 hover:border-wood/50'
                                    }`}
                            >
                                <input
                                    ref={fileInputRef}
                                    id="ai-menu-file-input"
                                    type="file"
                                    multiple
                                    accept=".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf"
                                    onChange={(e) => {
                                        addSelectedFiles(e.target.files);
                                        if (e.target) e.target.value = '';
                                    }}
                                    className="sr-only"
                                />
                                <Upload size={32} className="mx-auto text-wood mb-3" />
                                <p className="font-bold text-dark text-base mb-1">
                                    Drop your menu photos or PDF here
                                </p>
                                <p className="text-xs text-dark/60 mb-4">
                                    Up to 5 images (JPG, PNG, WEBP • max 4MB each) OR 1 PDF (max 10MB, max 10 pages)
                                </p>
                                <label
                                    htmlFor="ai-menu-file-input"
                                    className="inline-flex items-center gap-2 bg-wood text-cream px-5 py-2.5 rounded-xl font-semibold text-sm cursor-pointer hover:opacity-90 transition-opacity"
                                >
                                    <Upload size={15} />
                                    Choose Menu Files
                                </label>
                            </div>

                            {files.length > 0 && (
                                <div className="space-y-2">
                                    <p className="text-xs font-bold uppercase tracking-wider text-dark/60">
                                        Selected Files ({files.length})
                                    </p>
                                    <div className="flex flex-wrap gap-2">
                                        {files.map((file, idx) => {
                                            const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
                                            return (
                                                <div
                                                    key={`${file.name}-${idx}`}
                                                    className="inline-flex items-center gap-2 bg-cream/70 border border-wood/20 px-3 py-1.5 rounded-xl text-xs text-dark"
                                                >
                                                    {isPdf ? (
                                                        <FileText size={14} className="text-wood shrink-0" />
                                                    ) : (
                                                        <ImageIcon size={14} className="text-wood shrink-0" />
                                                    )}
                                                    <span className="font-medium truncate max-w-[180px]">{file.name}</span>
                                                    <span className="text-dark/50">({formatFileSize(file.size)})</span>
                                                    <button
                                                        type="button"
                                                        onClick={() => removeFile(idx)}
                                                        aria-label={`Remove ${file.name}`}
                                                        className="text-dark/50 hover:text-red-600 ml-1"
                                                    >
                                                        <X size={14} />
                                                    </button>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {stage === 'processing' && (
                        <div className="py-16 text-center space-y-5">
                            <Loader2 size={44} className="mx-auto text-wood animate-spin" />
                            <div className="space-y-2">
                                <p className="text-lg font-bold text-dark">
                                    {processingStep === 0
                                        ? 'Securing & reading menu pages...'
                                        : 'Detecting categories, prices & Veg/Non-Veg tags...'}
                                </p>
                                <p className="text-xs text-dark/55">
                                    Files are processed strictly in memory and never stored unverified.
                                </p>
                            </div>
                        </div>
                    )}

                    {stage === 'review' && (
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
                                    {Array.from(new Set(draftItems.map((i) => i.category).filter(Boolean))).map((catName) => (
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
                                    disabled={draftItems.length >= MAX_BATCH_ITEMS}
                                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-cream text-wood border border-wood/25 text-xs font-bold hover:bg-wood hover:text-cream transition-colors disabled:opacity-50"
                                >
                                    <Plus size={14} />
                                    Add Row
                                </button>
                            </div>

                            <datalist id="ai-menu-category-list">
                                {categoryOptions.map((c) => (
                                    <option key={c} value={c} />
                                ))}
                            </datalist>

                            {visibleItems.length === 0 ? (
                                <p className="text-center py-10 text-sm text-dark/50">
                                    No rows left in this filter.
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
                                                    <label htmlFor={`ai-cat-${row.tempId}`} className="block text-[10px] font-bold uppercase text-dark/50 mb-1">
                                                        Category
                                                    </label>
                                                    <input
                                                        id={`ai-cat-${row.tempId}`}
                                                        type="text"
                                                        list="ai-menu-category-list"
                                                        maxLength={60}
                                                        value={row.category}
                                                        onChange={(e) => updateDraftRow(row.tempId, { category: e.target.value })}
                                                        className="w-full px-3 py-1.5 rounded-lg border border-wood/20 bg-white text-xs text-dark focus:border-wood focus:outline-none"
                                                    />
                                                </div>
                                                <div>
                                                    <label htmlFor={`ai-price-${row.tempId}`} className="block text-[10px] font-bold uppercase text-dark/50 mb-1">
                                                        Price (₹)
                                                    </label>
                                                    <input
                                                        id={`ai-price-${row.tempId}`}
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
                                                    <label htmlFor={`ai-name-${row.tempId}`} className="block text-[10px] font-bold uppercase text-dark/50 mb-1">
                                                        Item Name
                                                    </label>
                                                    <input
                                                        id={`ai-name-${row.tempId}`}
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
                                                    <label htmlFor={`ai-desc-${row.tempId}`} className="block text-[10px] font-bold uppercase text-dark/50 mb-1">
                                                        Short Description
                                                    </label>
                                                    <textarea
                                                        id={`ai-desc-${row.tempId}`}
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
                                                    onClick={() => deleteDraftRow(row.tempId)}
                                                    title="Delete row"
                                                    aria-label={`Delete ${row.name || 'row'}`}
                                                    className="p-2 rounded-lg text-red-600 bg-white border border-red-200 hover:bg-red-50 shrink-0"
                                                >
                                                    <Trash2 size={15} />
                                                </button>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {/* Footer */}
                <div className="px-6 py-4 border-t border-wood/10 bg-cream/30 flex flex-wrap items-center justify-between gap-3">
                    {stage === 'review' ? (
                        <button
                            type="button"
                            disabled={importing}
                            onClick={() => {
                                setErrorMsg('');
                                setStage('upload');
                            }}
                            className="px-4 py-2 rounded-xl border border-wood/20 text-xs md:text-sm font-semibold text-dark/70 hover:bg-cream disabled:opacity-50"
                        >
                            ← Re-upload Files
                        </button>
                    ) : (
                        <span className="text-xs text-dark/50">
                            Max 10 scans/hour • Max {MAX_BATCH_ITEMS} items per import
                        </span>
                    )}

                    <div className="flex items-center gap-2.5">
                        <button
                            type="button"
                            disabled={busy}
                            onClick={onClose}
                            className="px-4 py-2 rounded-xl border border-wood/20 text-xs md:text-sm font-medium text-dark/70 hover:bg-white disabled:opacity-40"
                        >
                            Cancel
                        </button>

                        {stage === 'upload' && (
                            <button
                                type="button"
                                disabled={files.length === 0 || busy}
                                onClick={handleExtract}
                                className="inline-flex items-center gap-2 bg-wood text-cream px-5 py-2.5 rounded-xl font-bold text-xs md:text-sm hover:opacity-90 disabled:opacity-50"
                            >
                                <Sparkles size={15} />
                                Scan Menu with AI
                            </button>
                        )}

                        {stage === 'review' && (
                            <button
                                type="button"
                                disabled={importing || draftItems.length === 0}
                                onClick={handleBulkImport}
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
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
