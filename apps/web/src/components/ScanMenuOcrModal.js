'use client';

import { useRef, useState } from 'react';
import {
    AlertCircle,
    FileText,
    Image as ImageIcon,
    Loader2,
    ScanText,
    Upload,
    X,
} from 'lucide-react';
import MenuImportReviewTable from '@/components/MenuImportReviewTable';
import { API_URL } from '@/config';
import { getAuthHeaders } from '@/lib/cafeAuth';
import {
    clientCategoryPlaceholder,
    MAX_OCR_IMAGES,
    MAX_OCR_ITEMS,
    MAX_OCR_PDF_PAGES,
    parseMenuOcrText,
} from '@/lib/menuOcrParser';

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_PDF_BYTES = 25 * 1024 * 1024;

function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function ScanMenuOcrModal({
    isOpen,
    onClose,
    existingCategories = [],
    onImported,
}) {
    const [stage, setStage] = useState('upload'); // 'upload' | 'scanning' | 'review'
    const [files, setFiles] = useState([]);
    const [isDragging, setIsDragging] = useState(false);
    const [progressPct, setProgressPct] = useState(0);
    const [progressLabel, setProgressLabel] = useState('');
    const [errorMsg, setErrorMsg] = useState('');
    const [rawOcrText, setRawOcrText] = useState('');
    const [showRawText, setShowRawText] = useState(false);
    const [draftItems, setDraftItems] = useState([]);
    const [importing, setImporting] = useState(false);
    const fileInputRef = useRef(null);

    if (!isOpen) return null;

    const busy = stage === 'scanning' || importing;

    const addFiles = (incomingList) => {
        setErrorMsg('');
        const incoming = Array.from(incomingList || []);
        if (incoming.length === 0) return;

        const pdfIncoming = incoming.filter(
            (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name)
        );
        const imageIncoming = incoming.filter(
            (f) => ALLOWED_IMAGE_TYPES.includes(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name)
        );
        if (pdfIncoming.length + imageIncoming.length < incoming.length) {
            setErrorMsg('Unsupported file format. Upload JPG, PNG, WEBP images or 1 PDF menu.');
            return;
        }

        if (pdfIncoming.length > 0) {
            if (pdfIncoming.length > 1 || imageIncoming.length > 0 || files.length > 0) {
                setErrorMsg('Upload either 1 PDF file OR up to 5 images (not both together).');
                return;
            }
            const pdf = pdfIncoming[0];
            if (pdf.size <= 0 || pdf.size > MAX_PDF_BYTES) {
                setErrorMsg('PDF must be 25MB or smaller.');
                return;
            }
            setFiles([pdf]);
            return;
        }

        if (files.some((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name))) {
            setErrorMsg('Remove the PDF file before adding images.');
            return;
        }

        const badImg = imageIncoming.find((f) => f.size <= 0 || f.size > MAX_IMAGE_BYTES);
        if (badImg) {
            setErrorMsg(`"${badImg.name}" exceeds the 10MB image limit or is empty.`);
            return;
        }

        const next = [...files, ...imageIncoming];
        if (next.length > MAX_OCR_IMAGES) {
            setErrorMsg(`You can scan up to ${MAX_OCR_IMAGES} images at once.`);
            return;
        }
        setFiles(next);
    };

    const removeFile = (idx) => {
        setFiles((prev) => prev.filter((_, i) => i !== idx));
        setErrorMsg('');
    };

    const runClientOcr = async () => {
        if (files.length === 0 || busy) return;
        setErrorMsg('');
        setProgressPct(5);
        setProgressLabel('Initializing browser OCR engine...');
        setStage('scanning');

        let worker = null;
        try {
            const { createWorker } = await import('tesseract.js');

            const isPdf = files[0].type === 'application/pdf' || /\.pdf$/i.test(files[0].name);
            const sources = [];

            if (isPdf) {
                setProgressLabel('Loading PDF renderer...');
                const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
                pdfjsLib.GlobalWorkerOptions.workerSrc = '/workers/pdf.worker.min.mjs';

                const buf = await files[0].arrayBuffer();
                const pdfDoc = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
                const pagesToScan = Math.min(pdfDoc.numPages, MAX_OCR_PDF_PAGES);

                for (let p = 1; p <= pagesToScan; p++) {
                    setProgressLabel(`Rendering PDF page ${p} of ${pagesToScan}...`);
                    setProgressPct(Math.round(5 + (p / pagesToScan) * 20));
                    const page = await pdfDoc.getPage(p);
                    const viewport = page.getViewport({ scale: 2.0 });
                    const canvas = document.createElement('canvas');
                    canvas.width = Math.round(viewport.width);
                    canvas.height = Math.round(viewport.height);
                    const ctx = canvas.getContext('2d');
                    if (!ctx) throw new Error('Canvas 2D context unavailable');
                    await page.render({ canvasContext: ctx, viewport }).promise;
                    sources.push({ label: `Page ${p}/${pagesToScan}`, target: canvas });
                }
            } else {
                for (let i = 0; i < files.length; i++) {
                    sources.push({ label: `Image ${i + 1}/${files.length}`, target: files[i] });
                }
            }

            let currentSourceIndex = 0;
            worker = await createWorker('eng', 1, {
                workerBlobURL: false,
                workerPath: '/workers/tesseract-worker.min.js',
                corePath: '/workers/tesseract-core-lstm.wasm.js',
                logger: (m) => {
                    if (m?.status === 'recognizing text' && typeof m.progress === 'number') {
                        const basePct = isPdf ? 25 : 10;
                        const span = 100 - basePct;
                        const perSource = span / Math.max(1, sources.length);
                        const pct = Math.min(
                            99,
                            Math.round(basePct + currentSourceIndex * perSource + m.progress * perSource)
                        );
                        setProgressPct(pct);
                    }
                },
            });

            const textBlocks = [];
            for (let idx = 0; idx < sources.length; idx++) {
                currentSourceIndex = idx;
                setProgressLabel(`Running OCR on ${sources[idx].label}...`);
                const result = await worker.recognize(sources[idx].target);
                if (result?.data?.text) {
                    textBlocks.push(result.data.text);
                }
            }

            setProgressPct(100);
            const combinedText = textBlocks.join('\n').trim();
            setRawOcrText(combinedText);

            const parsed = parseMenuOcrText(combinedText);
            if (parsed.items.length === 0) {
                setDraftItems([
                    {
                        tempId: `${Date.now()}-1`,
                        category: 'Menu Items',
                        name: '',
                        price: 0,
                        isVeg: true,
                        description: '',
                        imageUrl: clientCategoryPlaceholder('Menu Items'),
                    },
                ]);
                setShowRawText(true);
                setErrorMsg('No itemized prices were auto-detected cleanly. Inspect the raw OCR text or add rows manually below.');
            } else {
                setDraftItems(parsed.items);
                setShowRawText(false);
            }
            setStage('review');
        } catch (err) {
            console.error('Client OCR failed:', err);
            setErrorMsg(err?.message || 'OCR failed in browser. Please try a clearer image or PDF.');
            setStage('upload');
        } finally {
            if (worker) {
                await worker.terminate().catch(() => {});
            }
        }
    };

    const handleReparseRawText = () => {
        setErrorMsg('');
        const parsed = parseMenuOcrText(rawOcrText);
        if (parsed.items.length === 0) {
            setErrorMsg('No items with prices detected in the edited text.');
            return;
        }
        setDraftItems(parsed.items);
    };

    const handleBulkImport = async () => {
        if (importing || draftItems.length === 0) return;
        setErrorMsg('');

        if (draftItems.length > MAX_OCR_ITEMS) {
            setErrorMsg(`Cannot import more than ${MAX_OCR_ITEMS} items per batch.`);
            return;
        }

        const payloadItems = [];
        for (let i = 0; i < draftItems.length; i++) {
            const row = draftItems[i];
            const cleanName = String(row.name || '').trim();
            const cleanCat = String(row.category || '').trim();
            const numPrice = Math.round(Number(row.price) * 100) / 100;

            if (!cleanCat) {
                setErrorMsg(`Row ${i + 1}: Category cannot be empty.`);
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
                throw new Error(data.message || 'Failed to import scanned items');
            }
            await onImported?.(data);
        } catch (err) {
            setErrorMsg(err.message || 'Failed to import scanned items');
        } finally {
            setImporting(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-3 md:p-6">
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="scan-ocr-modal-title"
                className="bg-white rounded-3xl shadow-2xl border border-wood/15 w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden"
            >
                {/* Header */}
                <div className="px-6 py-4 border-b border-wood/10 flex items-center justify-between bg-cream/40">
                    <div className="flex items-center gap-2.5">
                        <div className="p-2 rounded-xl bg-wood text-cream">
                            <ScanText size={18} />
                        </div>
                        <div>
                            <h2 id="scan-ocr-modal-title" className="text-lg md:text-xl font-bold text-dark">
                                Scan Menu (Image / PDF)
                            </h2>
                            <p className="text-xs text-dark/55">
                                {stage === 'upload' && '100% Free Browser OCR • Runs locally on your device, zero API keys'}
                                {stage === 'scanning' && 'Reading menu text cleanly in your browser...'}
                                {stage === 'review' && `Review & edit ${draftItems.length} parsed items before saving`}
                            </p>
                        </div>
                    </div>

                    <button
                        type="button"
                        disabled={busy}
                        onClick={onClose}
                        aria-label="Close Scan Menu modal"
                        className="p-2 rounded-full text-dark/60 hover:bg-wood/10 hover:text-dark disabled:opacity-40"
                    >
                        <X size={20} />
                    </button>
                </div>

                {errorMsg && (
                    <div className="px-6 pt-4">
                        <div
                            role="alert"
                            className="px-4 py-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs md:text-sm flex items-center gap-2"
                        >
                            <AlertCircle size={16} className="shrink-0" />
                            <span>{errorMsg}</span>
                        </div>
                    </div>
                )}

                <div className="p-6 overflow-y-auto flex-1 space-y-4">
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
                                    addFiles(e.dataTransfer.files);
                                }}
                                className={`border-2 border-dashed rounded-2xl p-8 text-center transition-colors ${isDragging
                                    ? 'border-wood bg-cream/70'
                                    : 'border-wood/25 bg-cream/25 hover:border-wood/50'
                                    }`}
                            >
                                <input
                                    ref={fileInputRef}
                                    id="ocr-menu-file-input"
                                    type="file"
                                    multiple
                                    accept=".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf"
                                    onChange={(e) => {
                                        addFiles(e.target.files);
                                        if (e.target) e.target.value = '';
                                    }}
                                    className="sr-only"
                                />
                                <Upload size={32} className="mx-auto text-wood mb-3" />
                                <p className="font-bold text-dark text-base mb-1">
                                    Drop menu photos or PDF to scan locally
                                </p>
                                <p className="text-xs text-dark/60 mb-4">
                                    Up to 5 images (JPG, PNG, WEBP) OR 1 PDF (up to 10 pages rendered in browser)
                                </p>
                                <label
                                    htmlFor="ocr-menu-file-input"
                                    className="inline-flex items-center gap-2 bg-wood text-cream px-5 py-2.5 rounded-xl font-semibold text-sm cursor-pointer hover:opacity-90 transition-opacity"
                                >
                                    <Upload size={15} />
                                    Select Menu Image / PDF
                                </label>
                            </div>

                            {files.length > 0 && (
                                <div className="flex flex-wrap gap-2">
                                    {files.map((file, idx) => {
                                        const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
                                        return (
                                            <div
                                                key={`${file.name}-${idx}`}
                                                className="inline-flex items-center gap-2 bg-cream/70 border border-wood/20 px-3 py-1.5 rounded-xl text-xs text-dark"
                                            >
                                                {isPdf ? <FileText size={14} className="text-wood" /> : <ImageIcon size={14} className="text-wood" />}
                                                <span className="font-medium truncate max-w-[180px]">{file.name}</span>
                                                <span className="text-dark/50">({formatBytes(file.size)})</span>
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
                            )}
                        </div>
                    )}

                    {stage === 'scanning' && (
                        <div className="py-12 max-w-md mx-auto text-center space-y-4">
                            <Loader2 size={42} className="mx-auto text-wood animate-spin" />
                            <div className="space-y-2">
                                <p className="text-base font-bold text-dark">{progressLabel}</p>
                                <div className="w-full h-3 bg-cream rounded-full overflow-hidden border border-wood/15">
                                    <div
                                        role="progressbar"
                                        aria-valuenow={progressPct}
                                        aria-valuemin={0}
                                        aria-valuemax={100}
                                        className="h-full bg-wood transition-all duration-200"
                                        style={{ width: `${progressPct}%` }}
                                    />
                                </div>
                                <p className="text-xs font-mono font-semibold text-wood">{progressPct}% complete</p>
                            </div>
                        </div>
                    )}

                    {stage === 'review' && (
                        <div className="space-y-4">
                            <div className="flex justify-end">
                                <button
                                    type="button"
                                    onClick={() => setShowRawText((v) => !v)}
                                    className="text-xs font-semibold text-wood hover:underline"
                                >
                                    {showRawText ? 'Hide Raw OCR Text' : 'Inspect / Re-parse Raw OCR Text'}
                                </button>
                            </div>

                            {showRawText && (
                                <div className="p-3.5 rounded-2xl bg-cream/40 border border-wood/15 space-y-2">
                                    <textarea
                                        rows={5}
                                        value={rawOcrText}
                                        onChange={(e) => setRawOcrText(e.target.value)}
                                        placeholder="Paste or fix OCR lines (e.g. BEVERAGES / Cold Coffee 120 / Veg Momos 70 / 130)"
                                        className="w-full p-3 rounded-xl border border-wood/20 bg-white font-mono text-xs text-dark focus:border-wood focus:outline-none"
                                    />
                                    <div className="flex justify-end">
                                        <button
                                            type="button"
                                            onClick={handleReparseRawText}
                                            className="px-4 py-1.5 rounded-lg bg-dark text-white text-xs font-semibold hover:bg-wood transition-colors"
                                        >
                                            Re-parse Text into Table
                                        </button>
                                    </div>
                                </div>
                            )}

                            <MenuImportReviewTable
                                draftItems={draftItems}
                                setDraftItems={setDraftItems}
                                existingCategories={existingCategories}
                                importing={importing}
                                onError={setErrorMsg}
                                onImport={handleBulkImport}
                                datalistId="ocr-menu-category-list"
                            />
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
                            ← Scan Different Files
                        </button>
                    ) : (
                        <span className="text-xs text-dark/50">
                            No files leave your device during OCR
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
                                onClick={runClientOcr}
                                className="inline-flex items-center gap-2 bg-wood text-cream px-5 py-2.5 rounded-xl font-bold text-xs md:text-sm hover:opacity-90 disabled:opacity-50"
                            >
                                <ScanText size={15} />
                                Scan Menu Now
                            </button>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
