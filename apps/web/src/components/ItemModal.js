'use client';

import { useState } from 'react';
import Image from 'next/image';
import { upload } from '@vercel/blob/client';
import { API_URL } from '@/config';
import { getAuthHeaders } from '@/lib/cafeAuth';

const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const ALLOWED_VIDEO_TYPES = new Set(['video/mp4', 'video/webm']);
const ALLOWED_IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);
const ALLOWED_VIDEO_EXTS = new Set(['mp4', 'webm']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_BYTES = 15 * 1024 * 1024;

function getFileExt(name) {
    const clean = String(name || '').trim().toLowerCase();
    const idx = clean.lastIndexOf('.');
    return idx >= 0 ? clean.slice(idx + 1) : '';
}

const EXT_BY_MIME = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'video/mp4': '.mp4',
    'video/webm': '.webm',
};

function sanitizeUploadFilename(name, mimeType) {
    const clean = (String(name || 'upload')
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .slice(0, 64)) || 'upload';
    const ext = EXT_BY_MIME[mimeType];
    if (ext && !/\.[a-z0-9]+$/i.test(clean)) {
        return `${clean}${ext}`;
    }
    return clean;
}

function buildInitialFormData(item, fallbackCategoryId) {
    if (item) {
        return {
            name: item.name || '',
            price: item.price ?? '',
            description: item.description || '',
            ingredients: item.ingredients?.join(', ') || '',
            imageUrl: item.imageUrl || '',
            images: Array.isArray(item.images) ? item.images : [],
            videoUrl: item.videoUrl || '',
            categoryId: item.categoryId || fallbackCategoryId || '',
            isVeg: typeof item.isVeg === 'boolean' ? item.isVeg : null,
        };
    }
    return {
        name: '',
        price: '',
        description: '',
        ingredients: '',
        imageUrl: '',
        images: [],
        videoUrl: '',
        categoryId: fallbackCategoryId || '',
        isVeg: true,
    };
}

export default function ItemModal({ isOpen, onClose, item, categoryId, categories = [], cafeSlug, onSave }) {
    const [formData, setFormData] = useState(() => buildInitialFormData(item, categoryId));
    const [uploading, setUploading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [uploadError, setUploadError] = useState('');
    const [saveError, setSaveError] = useState('');

    if (!isOpen) return null;

    const handleChange = (e) => {
        setFormData({ ...formData, [e.target.name]: e.target.value });
    };

    const handleFileUpload = async (file, type) => {
        if (!file) return;

        const isVideo = type === 'video';
        const allowed = isVideo ? ALLOWED_VIDEO_TYPES : ALLOWED_IMAGE_TYPES;
        const allowedExts = isVideo ? ALLOWED_VIDEO_EXTS : ALLOWED_IMAGE_EXTS;
        const maxBytes = isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
        const mimeType = String(file.type || '').toLowerCase();
        const ext = getFileExt(file.name);

        if (!allowed.has(mimeType) || (ext && !allowedExts.has(ext))) {
            setUploadError(
                isVideo
                    ? 'Unsupported video format. Allowed: .mp4, .webm.'
                    : 'Unsupported image format. Allowed: .jpg, .jpeg, .png, .webp, .gif.'
            );
            return;
        }
        if (file.size <= 0) {
            setUploadError('Selected file is empty.');
            return;
        }
        if (file.size > maxBytes) {
            const maxMb = Math.round(maxBytes / (1024 * 1024));
            setUploadError(`File exceeds ${maxMb} MB limit.`);
            return;
        }

        setUploading(true);
        setUploadError('');

        try {
            const pathname = `menu/${cafeSlug}/${sanitizeUploadFilename(file.name, mimeType)}`;
            const result = await upload(pathname, file, {
                access: 'public',
                handleUploadUrl: `${API_URL}/api/upload`,
                headers: getAuthHeaders(),
                clientPayload: JSON.stringify({ kind: isVideo ? 'video' : 'image' }),
                multipart: isVideo && file.size > 4 * 1024 * 1024,
            });

            if (result?.url) {
                if (type === 'cover') {
                    setFormData(prev => ({ ...prev, imageUrl: result.url }));
                } else if (type === 'gallery') {
                    setFormData(prev => ({ ...prev, images: [...prev.images, result.url] }));
                } else if (type === 'video') {
                    setFormData(prev => ({ ...prev, videoUrl: result.url }));
                }
            }
        } catch (err) {
            console.error('Upload failed', err);
            setUploadError(`Upload failed: ${err.message}`);
        } finally {
            setUploading(false);
        }
    };

    const removeImage = (index) => {
        setFormData(prev => ({
            ...prev,
            images: prev.images.filter((_, i) => i !== index)
        }));
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (saving || uploading) return;
        setSaveError('');
        setSaving(true);
        const payload = {
            ...formData,
            price: Number(formData.price),
            ingredients: formData.ingredients.split(',').map(i => i.trim()).filter(i => i),
            categoryId: formData.categoryId || categoryId,
            cafeId: cafeSlug,
            ...(typeof formData.isVeg === 'boolean' ? { isVeg: formData.isVeg } : {}),
        };
        try {
            await onSave(payload, item?.id);
        } catch (err) {
            setSaveError(err?.message || 'Failed to save item');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div role="dialog" aria-modal="true" aria-label={item ? 'Edit Item' : 'Add New Item'} className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 animate-in fade-in duration-200">
            <div className="bg-white rounded-2xl w-full max-w-2xl p-6 shadow-2xl m-4 max-h-[90vh] overflow-y-auto">
                <div className="flex justify-between items-center mb-6">
                    <h2 className="text-2xl font-bold text-wood">{item ? 'Edit Item' : 'Add New Item'}</h2>
                    <button type="button" onClick={onClose} aria-label="Close item modal" className="text-dark/40 hover:text-dark text-xl">&times;</button>
                </div>

                <form onSubmit={handleSubmit} className="space-y-4">
                    {/* Basic Info */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label htmlFor="item-name" className="block text-sm font-medium text-dark/70 mb-1">Item Name</label>
                            <input
                                id="item-name"
                                name="name"
                                value={formData.name}
                                onChange={handleChange}
                                className="w-full px-4 py-2 border border-wood/20 rounded-lg focus:ring-wood focus:border-wood outline-none"
                                required
                            />
                        </div>
                        <div>
                            <label htmlFor="item-price" className="block text-sm font-medium text-dark/70 mb-1">Price (₹)</label>
                            <input
                                id="item-price"
                                name="price"
                                type="number"
                                min="0"
                                step="0.01"
                                value={formData.price}
                                onChange={handleChange}
                                className="w-full px-4 py-2 border border-wood/20 rounded-lg focus:ring-wood focus:border-wood outline-none"
                                required
                            />
                        </div>
                    </div>

                    {categories.length > 0 && (
                        <div>
                            <label htmlFor="item-category" className="block text-sm font-medium text-dark/70 mb-1">Category</label>
                            <select
                                id="item-category"
                                name="categoryId"
                                value={formData.categoryId}
                                onChange={handleChange}
                                className="w-full px-4 py-2 border border-wood/20 rounded-lg focus:ring-wood focus:border-wood outline-none bg-white"
                            >
                                {categories.map((cat) => (
                                    <option key={cat.id} value={cat.id}>{cat.name}</option>
                                ))}
                            </select>
                        </div>
                    )}

                    {/* Ingredients & Desc */}
                    <div>
                        <label htmlFor="item-ingredients" className="block text-sm font-medium text-dark/70 mb-1">Ingredients</label>
                        <input
                            id="item-ingredients"
                            name="ingredients"
                            placeholder="Comma separated"
                            value={formData.ingredients}
                            onChange={handleChange}
                            className="w-full px-4 py-2 border border-wood/20 rounded-lg focus:ring-wood focus:border-wood outline-none"
                        />
                    </div>
                    <div>
                        <label htmlFor="item-description" className="block text-sm font-medium text-dark/70 mb-1">Description</label>
                        <textarea
                            id="item-description"
                            name="description"
                            value={formData.description}
                            onChange={handleChange}
                            rows="2"
                            className="w-full px-4 py-2 border border-wood/20 rounded-lg focus:ring-wood focus:border-wood outline-none"
                        />
                    </div>

                    {/* Media Section */}
                    <div className="border-t border-wood/10 pt-4 mt-4">
                        <h3 className="text-lg font-bold text-wood mb-4">Media</h3>
                        {uploadError && (
                            <div role="alert" className="mb-4 px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs">
                                {uploadError}
                            </div>
                        )}

                        {/* 1. Cover Image */}
                        <div className="mb-4">
                            <label className="block text-sm font-medium text-dark/70 mb-2">Cover Image</label>
                            <div className="flex items-center gap-4">
                                {formData.imageUrl && (
                                    <Image src={formData.imageUrl} alt="Cover" width={80} height={80} unoptimized className="w-20 h-20 rounded-lg object-cover border border-wood/10" />
                                )}
                                <label className="cursor-pointer bg-cream border border-wood/30 text-wood px-4 py-2 rounded-lg hover:bg-wood hover:text-cream transition-colors text-sm">
                                    {uploading ? 'Processing...' : 'Change Cover'}
                                    <input
                                        type="file"
                                        className="hidden"
                                        accept=".jpg,.jpeg,.png,.webp,.gif,image/jpeg,image/png,image/webp,image/gif"
                                        onChange={(e) => {
                                            const picked = e.target.files?.[0];
                                            e.target.value = '';
                                            handleFileUpload(picked, 'cover');
                                        }}
                                    />
                                </label>
                            </div>
                        </div>

                        {/* 2. Gallery Images (Multi) */}
                        <div className="mb-4">
                            <label className="block text-sm font-medium text-dark/70 mb-2">Gallery Images (Min 3 Recommended)</label>
                            <div className="flex flex-wrap gap-3 mb-2">
                                {formData.images.map((url, idx) => (
                                    <div key={idx} className="relative w-20 h-20 group">
                                        <Image src={url} alt={`${formData.name || 'Menu item'} gallery ${idx + 1}`} fill sizes="80px" unoptimized className="w-full h-full rounded-lg object-cover border border-wood/10" />
                                        <button
                                            type="button"
                                            aria-label={`Remove gallery image ${idx + 1}`}
                                            onClick={() => removeImage(idx)}
                                            className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full w-5 h-5 flex items-center justify-center text-xs opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity"
                                        >
                                            &times;
                                        </button>
                                    </div>
                                ))}

                                <label className="cursor-pointer w-20 h-20 flex items-center justify-center bg-cream border border-dashed border-wood/30 text-wood rounded-lg hover:bg-wood/5 transition-colors">
                                    <span className="text-2xl">+</span>
                                    <input
                                        type="file"
                                        className="hidden"
                                        accept=".jpg,.jpeg,.png,.webp,.gif,image/jpeg,image/png,image/webp,image/gif"
                                        onChange={(e) => {
                                            const picked = e.target.files?.[0];
                                            e.target.value = '';
                                            handleFileUpload(picked, 'gallery');
                                        }}
                                    />
                                </label>
                            </div>
                        </div>

                        {/* 3. Video */}
                        <div className="mb-4">
                            <label className="block text-sm font-medium text-dark/70 mb-2">Promotional Video</label>
                            {formData.videoUrl ? (
                                <div className="relative w-full max-w-xs rounded-lg overflow-hidden border border-wood/10 bg-black">
                                    <video src={formData.videoUrl} controls className="w-full h-32 object-cover" />
                                    <button
                                        type="button"
                                        onClick={() => setFormData(prev => ({ ...prev, videoUrl: '' }))}
                                        className="absolute top-2 right-2 bg-red-500 text-white p-1 rounded-md text-xs"
                                    >
                                        Remove Video
                                    </button>
                                </div>
                            ) : (
                                <label className="cursor-pointer bg-cream border border-wood/30 text-wood px-4 py-2 rounded-lg hover:bg-wood hover:text-cream transition-colors text-sm inline-block">
                                    {uploading ? 'Uploading Video...' : 'Upload Video (MP4)'}
                                    <input
                                        type="file"
                                        className="hidden"
                                        accept=".mp4,.webm,video/mp4,video/webm"
                                        onChange={(e) => {
                                            const picked = e.target.files?.[0];
                                            e.target.value = '';
                                            handleFileUpload(picked, 'video');
                                        }}
                                    />
                                </label>
                            )}
                        </div>
                    </div>

                    <div className="border-t border-wood/10 pt-4 mt-4">
                        <label className="block text-sm font-medium text-dark/70 mb-2">Dietary Tag</label>
                        <div className="flex flex-wrap gap-2 mb-4">
                            {[
                                { label: 'Veg', val: true },
                                { label: 'Non-Veg', val: false },
                                { label: 'Unspecified', val: null },
                            ].map((opt) => (
                                <button
                                    key={opt.label}
                                    type="button"
                                    aria-pressed={formData.isVeg === opt.val}
                                    onClick={() => setFormData((prev) => ({ ...prev, isVeg: opt.val }))}
                                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                                        formData.isVeg === opt.val
                                            ? 'bg-wood text-cream border-wood'
                                            : 'bg-cream/40 text-dark/70 border-wood/20 hover:bg-cream'
                                    }`}
                                >
                                    {opt.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    {saveError && (
                        <div role="alert" className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs">
                            {saveError}
                        </div>
                    )}

                    <div className="flex gap-3 mt-8 pt-4 border-t border-wood/10">
                        <button type="button" onClick={onClose} disabled={saving} className="flex-1 py-3 text-dark/60 hover:bg-gray-100 rounded-lg font-medium disabled:opacity-50">Cancel</button>
                        <button type="submit" disabled={uploading || saving} className="flex-1 py-3 bg-wood text-cream rounded-lg hover:opacity-90 disabled:opacity-50 font-medium shadow-md">
                            {saving ? 'Saving...' : item ? 'Save Item' : 'Create Item'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
