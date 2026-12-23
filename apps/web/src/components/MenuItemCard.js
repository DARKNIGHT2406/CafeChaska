'use client';

import { useState, useEffect } from 'react';
import Image from 'next/image';
import { Plus, Minus, X, UtensilsCrossed } from 'lucide-react';

export default function MenuItemCard({ item, quantity, onAdd, onRemove, onUpdate, onToggleAvailability }) {
    const [isExpanded, setIsExpanded] = useState(false);
    const [currentImageIndex, setCurrentImageIndex] = useState(0);
    const [showLightbox, setShowLightbox] = useState(false);
    const [brokenSrcs, setBrokenSrcs] = useState({});
    const isSoldOut = item.isAvailable === false;

    // Image Logic
    const rawImages = item.images && item.images.length > 0
        ? item.images
        : (item.imageUrl ? [item.imageUrl] : []);
    const images = rawImages.filter((src) => src && !brokenSrcs[src]);
    const activeSrc = images[currentImageIndex % Math.max(1, images.length)] || '';

    // Auto-Slider
    useEffect(() => {
        if (images.length <= 1) return;
        const interval = setInterval(() => {
            setCurrentImageIndex(prev => (prev + 1) % images.length);
        }, 3000);
        return () => clearInterval(interval);
    }, [images.length]);

    // Handlers
    const handleAdd = (e) => {
        e.stopPropagation();
        if (isSoldOut) return;
        onAdd(item);
    };

    return (
        <>
            <div
                onClick={() => setIsExpanded(!isExpanded)}
                className="bg-white rounded-2xl shadow-sm border border-wood/5 overflow-hidden relative mb-4 transition-all duration-200 cursor-pointer"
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
                            onClick={(e) => {
                                e.stopPropagation();
                                setShowLightbox(true);
                            }}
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

                    {/* Veg/Non-Veg Indicator (only when specified on item) */}
                    {typeof item.isVeg === 'boolean' && (
                        <div className="absolute top-3 right-3 bg-white/90 backdrop-blur rounded p-1 shadow-sm">
                            <div className={`w-3 h-3 border-2 ${item.isVeg ? 'border-green-600' : 'border-red-600'} flex items-center justify-center`}>
                                <div className={`w-1.5 h-1.5 rounded-full ${item.isVeg ? 'bg-green-600' : 'bg-red-600'}`}></div>
                            </div>
                        </div>
                    )}

                    {isSoldOut && (
                        <div className="absolute top-3 left-3 bg-red-600 text-white text-[11px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full shadow-sm">
                            Sold out
                        </div>
                    )}
                </div>

                {/* Content */}
                <div className="p-4">
                    <div className="flex justify-between items-start gap-2">
                        <div className="flex-1">
                            <h3 className="font-bold text-lg text-dark leading-tight mb-1">{item.name}</h3>
                            <div className="font-bold text-wood">₹{item.price}</div>
                        </div>

                        {/* Add / Availability Area */}
                        <div className="flex flex-col items-end gap-1.5">
                            {onToggleAvailability && (
                                <button
                                    type="button"
                                    aria-pressed={!isSoldOut}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onToggleAvailability(item);
                                    }}
                                    className={`px-3 py-1 rounded-lg text-xs font-bold uppercase border ${
                                        isSoldOut
                                            ? 'bg-red-50 text-red-700 border-red-200'
                                            : 'bg-green-50 text-green-700 border-green-200'
                                    }`}
                                >
                                    {isSoldOut ? 'Sold out' : 'Available'}
                                </button>
                            )}
                            {isSoldOut ? (
                                <button
                                    type="button"
                                    disabled
                                    className="bg-gray-100 text-gray-500 border border-gray-200 px-4 py-2 rounded-lg font-bold uppercase text-xs cursor-not-allowed"
                                >
                                    Sold out
                                </button>
                            ) : !quantity ? (
                                <button
                                    type="button"
                                    onClick={handleAdd}
                                    className="bg-cream text-wood border border-wood/20 px-6 py-2 rounded-lg font-bold shadow-sm uppercase text-sm active:scale-95 transition-transform"
                                >
                                    Add
                                </button>
                            ) : (
                                <div className="flex items-center bg-wood text-cream rounded-lg px-2 py-1.5 gap-3 shadow-md">
                                    <button
                                        type="button"
                                        aria-label={`Decrease quantity of ${item.name}`}
                                        onClick={(e) => { e.stopPropagation(); onUpdate(item.id, -1); }}
                                    >
                                        <Minus size={16} />
                                    </button>
                                    <span className="font-bold w-4 text-center">{quantity}</span>
                                    <button
                                        type="button"
                                        aria-label={`Increase quantity of ${item.name}`}
                                        onClick={(e) => { e.stopPropagation(); onUpdate(item.id, 1); }}
                                    >
                                        <Plus size={16} />
                                    </button>
                                </div>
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
                            <div className="text-xs text-dark/40 italic mt-2">
                                Tap image to view full screen.
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Lightbox */}
            {showLightbox && activeSrc && (
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-label={`${item.name} image preview`}
                    tabIndex={-1}
                    onClick={() => setShowLightbox(false)}
                    onKeyDown={(e) => {
                        if (e.key === 'Escape') setShowLightbox(false);
                    }}
                    className="fixed inset-0 z-[60] bg-black/90 flex items-center justify-center p-4 backdrop-blur-sm animate-in fade-in duration-200"
                >
                    <button
                        type="button"
                        onClick={() => setShowLightbox(false)}
                        aria-label="Close image preview"
                        className="absolute top-4 right-4 text-white/70 hover:text-white"
                    >
                        <X size={32} />
                    </button>
                    <Image
                        src={activeSrc}
                        alt={item.name}
                        width={800}
                        height={800}
                        unoptimized
                        className="w-full max-h-[80vh] object-contain rounded-lg shadow-2xl"
                        onClick={(e) => e.stopPropagation()}
                    />
                </div>
            )}
        </>
    );
}
