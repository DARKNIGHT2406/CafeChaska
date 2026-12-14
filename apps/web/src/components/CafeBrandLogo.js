'use client';

import { useState } from 'react';
import Image from 'next/image';

export default function CafeBrandLogo({
    logoUrl,
    cafeName = 'Cafe',
    sizeClass = 'w-10 h-10',
    textClass = 'text-sm',
    shapeClass = 'rounded-full',
    className = '',
}) {
    const [failedSrc, setFailedSrc] = useState(null);
    const displayName = String(cafeName || 'Cafe').trim() || 'Cafe';
    const initial = displayName.charAt(0).toUpperCase();
    const showImage = Boolean(logoUrl) && failedSrc !== logoUrl;

    if (showImage) {
        return (
            <Image
                src={logoUrl}
                alt={`${displayName} logo`}
                width={80}
                height={80}
                unoptimized
                onError={() => setFailedSrc(logoUrl)}
                className={`${sizeClass} ${shapeClass} object-cover border border-wood/15 bg-white shrink-0 ${className}`}
            />
        );
    }

    return (
        <div
            aria-label={`${displayName} monogram`}
            className={`${sizeClass} ${shapeClass} bg-wood text-cream flex items-center justify-center font-bold ${textClass} shrink-0 select-none ${className}`}
        >
            {initial}
        </div>
    );
}
