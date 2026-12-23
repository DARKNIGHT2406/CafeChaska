'use client';

import { useState, useEffect, useCallback } from 'react';
import Image from 'next/image';
import { AlertCircle, CheckCircle2, FileText, Sparkles, Trash2, UtensilsCrossed } from 'lucide-react';
import AiMenuUploadModal from '@/components/AiMenuUploadModal';
import ItemModal from '@/components/ItemModal';
import ScanMenuOcrModal from '@/components/ScanMenuOcrModal';
import { API_URL } from '@/config';
import { useCafe } from '@/context/CafeContext';
import { getAuthHeaders } from '@/lib/cafeAuth';
import { PERMISSIONS } from '@/lib/permissions';

export default function MenuManager({ cafeSlug }) {
    const { cafe, can, isAuthenticated, loading: cafeLoading } = useCafe();
    const canManageMenu = can(PERMISSIONS.MENU_MANAGE);
    const canManageCategories = can(PERMISSIONS.CATEGORIES_MANAGE);
    const [categories, setCategories] = useState([]);
    const [items, setItems] = useState([]);
    const [selectedCategory, setSelectedCategory] = useState(null);
    const [loading, setLoading] = useState(true);
    const [errorMessage, setErrorMessage] = useState('');
    const [successMessage, setSuccessMessage] = useState('');
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [isAiModalOpen, setIsAiModalOpen] = useState(false);
    const [isOcrModalOpen, setIsOcrModalOpen] = useState(false);
    const [editingItem, setEditingItem] = useState(null);
    const [togglingId, setTogglingId] = useState(null);

    // Edit Category State
    const [editingCategoryId, setEditingCategoryId] = useState(null);
    const [tempName, setTempName] = useState('');

    // Add Category State
    const [isAddingCategory, setIsAddingCategory] = useState(false);
    const [newCategoryName, setNewCategoryName] = useState('');
    const [categoryBusy, setCategoryBusy] = useState(false);

    const reloadMenuData = useCallback(async (preferredCategoryId = null) => {
        try {
            const catRes = await fetch(`${API_URL}/api/categories/${cafeSlug}?fresh=1`, {
                cache: 'no-store',
                headers: { ...getAuthHeaders(), 'x-cafe-fresh': '1' },
                credentials: 'include',
            });
            const catData = await catRes.json().catch(() => []);
            if (!catRes.ok) {
                throw new Error(catData.message || 'Failed to load categories');
            }
            const list = Array.isArray(catData) ? catData : [];
            setCategories(list);

            const nextCat =
                list.find((c) => c.id === preferredCategoryId)?.id ||
                list.find((c) => c.id === selectedCategory)?.id ||
                list[0]?.id ||
                null;
            setSelectedCategory(nextCat);

            if (nextCat) {
                const itemRes = await fetch(`${API_URL}/api/menu-items/${cafeSlug}?categoryId=${nextCat}&fresh=1`, {
                    cache: 'no-store',
                    headers: { ...getAuthHeaders(), 'x-cafe-fresh': '1' },
                    credentials: 'include',
                });
                const itemData = await itemRes.json().catch(() => []);
                if (itemRes.ok) {
                    setItems(Array.isArray(itemData) ? itemData : []);
                }
            } else {
                setItems([]);
                setLoading(false);
            }
            setErrorMessage('');
        } catch (err) {
            console.error(err);
            setErrorMessage(err.message || 'Failed to load categories');
            setLoading(false);
        }
    }, [cafeSlug, selectedCategory]);

    const handleAiImported = async (result) => {
        setIsAiModalOpen(false);
        setIsOcrModalOpen(false);
        const preferredId = result?.items?.[0]?.categoryId || result?.categories?.[0]?.id || null;
        await reloadMenuData(preferredId);
        const count = result?.importedCount || 0;
        const catsCount = result?.categoriesCount || 0;
        setSuccessMessage(`Imported ${count} item${count === 1 ? '' : 's'} across ${catsCount} categor${catsCount === 1 ? 'y' : 'ies'}`);
    };

    // Fetch Categories on Mount
    useEffect(() => {
        let active = true;
        const loadCategories = async () => {
            try {
                const res = await fetch(`${API_URL}/api/categories/${cafeSlug}?fresh=1`, {
                    cache: 'no-store',
                    headers: { ...getAuthHeaders(), 'x-cafe-fresh': '1' },
                    credentials: 'include',
                });
                const data = await res.json().catch(() => []);
                if (!res.ok) {
                    throw new Error(data.message || 'Failed to load categories');
                }
                if (active) {
                    const list = Array.isArray(data) ? data : [];
                    setCategories(list);
                    if (list.length > 0) {
                        setSelectedCategory(list[0].id);
                    } else {
                        setLoading(false);
                    }
                    setErrorMessage('');
                }
            } catch (err) {
                console.error(err);
                if (active) {
                    setErrorMessage(err.message || 'Failed to load categories');
                    setLoading(false);
                }
            }
        };
        loadCategories();
        return () => { active = false; };
    }, [cafeSlug]);

    // Fetch Items when Category changes
    useEffect(() => {
        if (!selectedCategory) return;
        let active = true;
        const loadItems = async () => {
            setLoading(true);
            try {
                const res = await fetch(`${API_URL}/api/menu-items/${cafeSlug}?categoryId=${selectedCategory}&fresh=1`, {
                    cache: 'no-store',
                    headers: { ...getAuthHeaders(), 'x-cafe-fresh': '1' },
                    credentials: 'include',
                });
                const data = await res.json().catch(() => []);
                if (!res.ok) {
                    throw new Error(data.message || 'Failed to load menu items');
                }
                if (active) {
                    setItems(Array.isArray(data) ? data : []);
                    setErrorMessage('');
                }
            } catch (err) {
                console.error(err);
                if (active) {
                    setErrorMessage(err.message || 'Failed to load menu items');
                }
            } finally {
                if (active) setLoading(false);
            }
        };
        loadItems();
        return () => { active = false; };
    }, [selectedCategory, cafeSlug]);

    // Item CRUD
    const handleSaveItem = async (payload, id) => {
        const url = id
            ? `${API_URL}/api/menu-items/${id}`
            : `${API_URL}/api/menu-items`;
        const method = id ? 'PUT' : 'POST';

        try {
            const res = await fetch(url, {
                method,
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify(payload),
            });
            const savedItem = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(savedItem.message || 'Failed to save item');
            }

            if (id) {
                if (savedItem.categoryId !== selectedCategory) {
                    setItems((prev) => prev.filter((i) => i.id !== id));
                } else {
                    setItems((prev) => prev.map((i) => (i.id === id ? savedItem : i)));
                }
            } else if (savedItem.categoryId === selectedCategory) {
                setItems((prev) => [...prev, savedItem]);
            }
            setErrorMessage('');
            setIsModalOpen(false);
        } catch (err) {
            console.error('Save failed', err);
            setErrorMessage(err.message || 'Failed to save item');
            throw err;
        }
    };

    const handleDeleteItem = async (item) => {
        if (!confirm(`Delete "${item.name}" from the menu?`)) return;
        try {
            const res = await fetch(`${API_URL}/api/menu-items/${item.id}`, {
                method: 'DELETE',
                headers: getAuthHeaders(),
                credentials: 'include',
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to delete item');
            }
            setItems((prev) => prev.filter((i) => i.id !== item.id));
            setErrorMessage('');
        } catch (err) {
            console.error(err);
            setErrorMessage(err.message || 'Failed to delete item');
        }
    };

    const handleToggleAvailability = async (item) => {
        if (togglingId === item.id) return;
        const nextAvailable = item.isAvailable === false;
        setTogglingId(item.id);
        try {
            const res = await fetch(`${API_URL}/api/menu-items/${item.id}`, {
                method: 'PUT',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ isAvailable: nextAvailable }),
            });
            const savedItem = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(savedItem.message || 'Failed to update availability');
            }
            setItems((prev) => prev.map((i) => (i.id === item.id ? savedItem : i)));
            setErrorMessage('');
        } catch (err) {
            console.error(err);
            setErrorMessage(err.message || 'Failed to update item availability');
        } finally {
            setTogglingId(null);
        }
    };

    const openAddModal = () => {
        if (!selectedCategory) {
            setErrorMessage('Create or select a category before adding a menu item.');
            return;
        }
        setEditingItem(null);
        setIsModalOpen(true);
    };

    const openEditModal = (item) => {
        setEditingItem(item);
        setIsModalOpen(true);
    };

    // Category Create / Edit / Delete
    const handleCreateCategory = async (e) => {
        e.preventDefault();
        const trimmed = newCategoryName.trim();
        if (!trimmed || categoryBusy) return;

        setCategoryBusy(true);
        try {
            const res = await fetch(`${API_URL}/api/categories`, {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ name: trimmed }),
            });
            const created = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(created.message || 'Failed to create category');
            }
            setCategories((prev) => [...prev, created]);
            setSelectedCategory(created.id);
            setNewCategoryName('');
            setIsAddingCategory(false);
            setErrorMessage('');
        } catch (err) {
            console.error(err);
            setErrorMessage(err.message || 'Failed to create category');
        } finally {
            setCategoryBusy(false);
        }
    };

    const handleStartEdit = (e, cat) => {
        e.stopPropagation();
        setEditingCategoryId(cat.id);
        setTempName(cat.name);
    };

    const handleSaveCategory = async (id) => {
        const trimmed = tempName.trim();
        if (!trimmed) {
            setEditingCategoryId(null);
            return;
        }

        const originalCategories = [...categories];
        const updatedCategories = categories.map(c => (c.id === id ? { ...c, name: trimmed } : c));
        setCategories(updatedCategories);
        setEditingCategoryId(null);

        try {
            const res = await fetch(`${API_URL}/api/categories/${id}`, {
                method: 'PUT',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ name: trimmed }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to update category name');
            }
            setErrorMessage('');
        } catch (err) {
            console.error(err);
            setErrorMessage(err.message || 'Failed to update category name');
            setCategories(originalCategories);
        }
    };

    const handleDeleteCategory = async (e, cat) => {
        e.stopPropagation();
        if (categoryBusy) return;
        if (!confirm(`Delete category "${cat.name}"? (Categories with items cannot be deleted.)`)) return;

        setCategoryBusy(true);
        try {
            const res = await fetch(`${API_URL}/api/categories/${cat.id}`, {
                method: 'DELETE',
                headers: getAuthHeaders(),
                credentials: 'include',
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.message || 'Failed to delete category');
            }
            const remaining = categories.filter((c) => c.id !== cat.id);
            setCategories(remaining);
            if (selectedCategory === cat.id) {
                setSelectedCategory(remaining[0]?.id || null);
                if (remaining.length === 0) setItems([]);
            }
            setErrorMessage('');
        } catch (err) {
            console.error(err);
            setErrorMessage(err.message || 'Failed to delete category');
        } finally {
            setCategoryBusy(false);
        }
    };

    if (!cafeLoading && isAuthenticated && cafe?.slug && cafe.slug !== cafeSlug) {
        return (
            <div role="alert" className="p-6 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-sm">
                Forbidden (403): You do not have permission to manage the menu for {cafeSlug}.
            </div>
        );
    }

    return (
        <div className="w-full max-w-full">
            {canManageMenu && (
                <div className="flex flex-wrap items-center justify-end gap-3 mb-4">
                    <button
                        type="button"
                        onClick={() => setIsOcrModalOpen(true)}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white text-wood border border-wood/30 font-bold text-sm hover:bg-cream transition-colors shadow-sm"
                    >
                        <FileText size={16} />
                        📄 Scan Menu (Image/PDF)
                    </button>
                    <button
                        type="button"
                        onClick={() => setIsAiModalOpen(true)}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-cream text-wood border border-wood/25 font-bold text-sm hover:bg-wood hover:text-cream transition-colors shadow-sm"
                    >
                        <Sparkles size={16} />
                        ✨ AI Menu Upload
                    </button>
                    <button
                        type="button"
                        onClick={openAddModal}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-wood text-cream font-bold text-sm hover:opacity-90 transition-opacity shadow-sm"
                    >
                        + Add Item
                    </button>
                </div>
            )}

            {successMessage && (
                <div
                    role="status"
                    className="mb-4 px-4 py-3 rounded-xl bg-green-50 border border-green-200 text-green-800 text-sm flex items-center justify-between gap-3"
                >
                    <div className="flex items-center gap-2">
                        <CheckCircle2 size={16} className="shrink-0 text-green-600" />
                        <span>{successMessage}</span>
                    </div>
                    <button
                        type="button"
                        onClick={() => setSuccessMessage('')}
                        className="text-xs underline shrink-0"
                    >
                        Dismiss
                    </button>
                </div>
            )}

            {errorMessage && (
                <div
                    role="alert"
                    className="mb-4 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-center justify-between gap-3"
                >
                    <div className="flex items-center gap-2">
                        <AlertCircle size={16} className="shrink-0" />
                        <span>{errorMessage}</span>
                    </div>
                    <button
                        type="button"
                        onClick={() => setErrorMessage('')}
                        className="text-xs underline shrink-0"
                    >
                        Dismiss
                    </button>
                </div>
            )}

            {/* Category Navigation */}
            <div className="flex flex-wrap gap-3 py-4 mb-4 md:mb-6 border-b border-wood/10 items-center">
                {categories.map(cat => {
                    const isSelected = selectedCategory === cat.id;
                    const isEditing = editingCategoryId === cat.id;

                    if (isEditing) {
                        return (
                            <input
                                key={cat.id}
                                autoFocus
                                value={tempName}
                                onChange={(e) => setTempName(e.target.value)}
                                onBlur={() => handleSaveCategory(cat.id)}
                                onKeyDown={(e) => e.key === 'Enter' && handleSaveCategory(cat.id)}
                                className="px-6 py-2 rounded-full font-medium bg-white border border-wood/30 text-wood outline-none shadow-inner min-w-[120px]"
                            />
                        );
                    }

                    return (
                        <div key={cat.id} className="relative group shrink-0">
                            <button
                                onClick={() => setSelectedCategory(cat.id)}
                                onDoubleClick={(e) => canManageCategories && handleStartEdit(e, cat)}
                                className={`whitespace-nowrap px-6 py-2 rounded-full font-medium transition-all ${isSelected
                                    ? 'bg-wood text-cream shadow-md'
                                    : 'bg-white text-dark/60 hover:bg-wood/10'
                                    }`}
                            >
                                {cat.name}
                            </button>
                            {canManageCategories && (
                                <>
                                    <button
                                        type="button"
                                        onClick={(e) => handleStartEdit(e, cat)}
                                        className="absolute -top-1.5 right-4 bg-white border border-wood/20 text-wood text-[10px] w-5 h-5 rounded-full flex items-center justify-center opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity hover:scale-110 shadow-sm z-10"
                                        title="Edit Name"
                                        aria-label={`Rename category ${cat.name}`}
                                    >
                                        ✎
                                    </button>
                                    <button
                                        type="button"
                                        onClick={(e) => handleDeleteCategory(e, cat)}
                                        className="absolute -top-1.5 -right-1 bg-white border border-red-200 text-red-600 text-[11px] w-5 h-5 rounded-full flex items-center justify-center opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity hover:scale-110 shadow-sm z-10"
                                        title="Delete Category"
                                        aria-label={`Delete category ${cat.name}`}
                                    >
                                        ×
                                    </button>
                                </>
                            )}
                        </div>
                    );
                })}

                {canManageCategories && (isAddingCategory ? (
                    <form onSubmit={handleCreateCategory} className="flex items-center gap-2 shrink-0">
                        <input
                            autoFocus
                            value={newCategoryName}
                            onChange={(e) => setNewCategoryName(e.target.value)}
                            placeholder="Category name"
                            maxLength={60}
                            disabled={categoryBusy}
                            className="px-4 py-2 rounded-full text-sm bg-white border border-wood/30 text-dark outline-none min-w-[140px]"
                        />
                        <button
                            type="submit"
                            disabled={categoryBusy || !newCategoryName.trim()}
                            className="px-4 py-2 rounded-full text-sm font-semibold bg-wood text-cream disabled:opacity-50"
                        >
                            Add
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setIsAddingCategory(false);
                                setNewCategoryName('');
                            }}
                            className="px-3 py-2 rounded-full text-sm text-dark/60 hover:bg-wood/10"
                        >
                            Cancel
                        </button>
                    </form>
                ) : (
                    <button
                        type="button"
                        onClick={() => setIsAddingCategory(true)}
                        className="whitespace-nowrap px-6 py-2 rounded-full border border-dashed border-wood/30 text-wood hover:bg-wood/5 flex items-center gap-2 shrink-0"
                    >
                        <span>+</span> Add Category
                    </button>
                ))}
            </div>

            {/* Items Grid */}
            {loading ? (
                <div className="flex justify-center py-20 text-wood/50">Loading delicious items...</div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6">
                    {items.map(item => (
                        <ManagerItemCard
                            key={item.id}
                            item={item}
                            canManageMenu={canManageMenu}
                            toggling={togglingId === item.id}
                            onToggleAvailability={() => handleToggleAvailability(item)}
                            onEdit={() => openEditModal(item)}
                            onDelete={() => handleDeleteItem(item)}
                        />
                    ))}

                    {/* Add Item Card */}
                    {canManageMenu && (
                        <button
                            onClick={openAddModal}
                            className="bg-cream/50 rounded-2xl border-2 border-dashed border-wood/20 flex flex-col items-center justify-center min-h-[112px] md:min-h-[300px] hover:bg-cream hover:border-wood/40 transition-all text-wood/60 hover:text-wood mb-4"
                        >
                            <span className="text-4xl mb-2">+</span>
                            <span className="font-medium">Add New Item</span>
                        </button>
                    )}
                </div>
            )}

            <ItemModal
                key={`${editingItem?.id || 'new'}-${isModalOpen ? 'open' : 'closed'}`}
                isOpen={isModalOpen}
                onClose={() => setIsModalOpen(false)}
                item={editingItem}
                categoryId={selectedCategory}
                categories={categories}
                cafeSlug={cafeSlug}
                onSave={handleSaveItem}
            />

            <AiMenuUploadModal
                key={isAiModalOpen ? 'ai-open' : 'ai-closed'}
                isOpen={isAiModalOpen}
                onClose={() => setIsAiModalOpen(false)}
                existingCategories={categories}
                onImported={handleAiImported}
            />

            <ScanMenuOcrModal
                key={isOcrModalOpen ? 'ocr-open' : 'ocr-closed'}
                isOpen={isOcrModalOpen}
                onClose={() => setIsOcrModalOpen(false)}
                existingCategories={categories}
                onImported={handleAiImported}
            />
        </div>
    );
}

function ManagerItemCard({ item, canManageMenu, toggling, onToggleAvailability, onEdit, onDelete }) {
    const [isExpanded, setIsExpanded] = useState(false);
    const [currentImageIndex, setCurrentImageIndex] = useState(0);
    const [brokenSrcs, setBrokenSrcs] = useState({});
    const isSoldOut = item.isAvailable === false;

    const rawImages = item.images && item.images.length > 0
        ? item.images
        : (item.imageUrl ? [item.imageUrl] : []);
    const images = rawImages.filter((src) => src && !brokenSrcs[src]);
    const activeSrc = images[currentImageIndex % Math.max(1, images.length)] || '';

    useEffect(() => {
        if (images.length <= 1) return;
        const interval = setInterval(() => {
            setCurrentImageIndex(prev => (prev + 1) % images.length);
        }, 3000);
        return () => clearInterval(interval);
    }, [images.length]);

    return (
        <div
            onClick={() => setIsExpanded(!isExpanded)}
            className="bg-white rounded-2xl shadow-sm border border-wood/5 overflow-hidden relative mb-4 transition-all duration-200"
        >
            {/* Image Carousel */}
            <div className="relative h-48 bg-cream/60 overflow-hidden flex items-center justify-center">
                {activeSrc ? (
                    <Image
                        key={activeSrc}
                        src={activeSrc}
                        alt={item.name}
                        fill
                        sizes="(max-width: 768px) 100vw, 50vw"
                        unoptimized
                        className="w-full h-full object-cover animate-in fade-in duration-300"
                        onError={() => setBrokenSrcs((prev) => ({ ...prev, [activeSrc]: true }))}
                    />
                ) : (
                    <div className="flex flex-col items-center justify-center text-wood/40 gap-1.5">
                        <UtensilsCrossed size={28} />
                        <span className="text-xs font-medium">{item.name}</span>
                    </div>
                )}

                {/* Dots */}
                {images.length > 1 && (
                    <div className="absolute bottom-2 left-1/2 -translate-x-1/2 flex gap-1">
                        {images.map((_, i) => (
                            <div
                                key={i}
                                className={`w-1.5 h-1.5 rounded-full transition-colors ${i === currentImageIndex % images.length ? 'bg-white' : 'bg-white/50'}`}
                            />
                        ))}
                    </div>
                )}

                {typeof item.isVeg === 'boolean' && (
                    <div className="absolute top-3 right-3 bg-white/90 backdrop-blur rounded p-1 shadow-sm">
                        <div className={`w-3 h-3 border-2 ${item.isVeg ? 'border-green-600' : 'border-red-600'} flex items-center justify-center`}>
                            <div className={`w-1.5 h-1.5 rounded-full ${item.isVeg ? 'bg-green-600' : 'bg-red-600'}`}></div>
                        </div>
                    </div>
                )}
            </div>

            {/* Content */}
            <div className="p-4">
                <div className="flex justify-between items-start gap-2 mb-1">
                    <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                            <h3 className="font-bold text-lg text-dark leading-tight">{item.name}</h3>
                            {isSoldOut && (
                                <span className="text-[11px] font-bold uppercase px-2 py-0.5 rounded-full bg-red-100 text-red-700 border border-red-200">
                                    Sold out
                                </span>
                            )}
                        </div>
                        <div className="font-bold text-wood">₹{item.price}</div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
                        <button
                            type="button"
                            disabled={toggling}
                            aria-pressed={!isSoldOut}
                            onClick={(e) => {
                                e.stopPropagation();
                                onToggleAvailability();
                            }}
                            className={`px-3 py-2 rounded-lg font-bold uppercase text-xs border transition-all active:scale-95 disabled:opacity-50 ${
                                isSoldOut
                                    ? 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'
                                    : 'bg-green-50 text-green-700 border-green-200 hover:bg-green-100'
                            }`}
                        >
                            {toggling ? '...' : isSoldOut ? 'Sold out' : 'Available'}
                        </button>
                        {canManageMenu && (
                            <>
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onEdit();
                                    }}
                                    className="bg-cream text-wood border border-wood/20 px-4 py-2 rounded-lg font-bold shadow-sm uppercase text-xs hover:bg-wood hover:text-cream active:scale-95 transition-all"
                                >
                                    EDIT
                                </button>
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onDelete();
                                    }}
                                    title="Delete Item"
                                    aria-label={`Delete ${item.name}`}
                                    className="p-2 rounded-lg text-red-600 border border-red-200 hover:bg-red-50 active:scale-95 transition-all"
                                >
                                    <Trash2 size={16} />
                                </button>
                            </>
                        )}
                    </div>
                </div>

                <p className="text-sm text-dark/60 mt-2 line-clamp-2">
                    {item.description}
                </p>

                {/* Expanded Content */}
                {isExpanded && (
                    <div className="mt-4 border-t border-wood/10 pt-3 animate-in fade-in duration-200">
                        {item.ingredients && item.ingredients.length > 0 && (
                            <div className="mb-2">
                                <h4 className="text-xs font-bold text-dark/70 uppercase tracking-wider mb-1">Ingredients</h4>
                                <div className="flex flex-wrap gap-1">
                                    {item.ingredients.map((ing, i) => (
                                        <span key={i} className="text-xs bg-cream px-2 py-1 rounded text-wood/80">{ing}</span>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
