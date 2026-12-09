import React, { useRef, useState } from 'react';
import { ClipboardPaste, ImagePlus, Maximize2, Trash2, X } from 'lucide-react';
import { api } from '../lib/api';

interface ChartDropzoneProps {
  label: string;
  value: string | null;
  onChange: (path: string | null) => void;
  onPreview?: (path: string) => void;
}

export function ChartDropzone({ label, value, onChange, onPreview }: ChartDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const processFile = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      setError('Please provide an image file (PNG, JPG, WEBP).');
      return;
    }
    setError(null);
    setUploading(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Failed to read image file'));
        reader.readAsDataURL(file);
      });
      const res = await api.uploadImage(dataUrl, file.name || 'tradingview-chart.png');
      onChange(res.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLDivElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        e.preventDefault();
        const file = item.getAsFile();
        if (file) await processFile(file);
        return;
      }
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) await processFile(file);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-[#D4D4D8]">{label}</span>
        {value && (
          <div className="flex items-center gap-2.5">
            {onPreview && (
              <button
                type="button"
                onClick={() => onPreview(value)}
                className="inline-flex items-center gap-1 text-[#A1A1AA] hover:text-[#F5F5F7]"
              >
                <Maximize2 className="h-3 w-3" /> Zoom
              </button>
            )}
            <button
              type="button"
              onClick={() => onChange(null)}
              className="inline-flex items-center gap-1 text-[#FF453A] hover:text-[#FF6961]"
            >
              <Trash2 className="h-3 w-3" /> Remove
            </button>
          </div>
        )}
      </div>

      <div
        tabIndex={0}
        onPaste={handlePaste}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        className={`relative rounded-lg border border-dashed transition-colors outline-none focus:border-white/35 ${
          dragOver
            ? 'border-[#30D158] bg-[#30D158]/10'
            : 'border-white/12 bg-black/35 hover:border-white/25'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) processFile(file);
          }}
        />

        {value ? (
          <div className="group relative overflow-hidden rounded-lg">
            <img
              src={value}
              alt={label}
              className="h-36 w-full cursor-pointer object-cover"
              onClick={() => (onPreview ? onPreview(value) : inputRef.current?.click())}
            />
            <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-black/75 px-3 py-1.5 text-[11px] text-[#D4D4D8] backdrop-blur-md">
              <span className="truncate">Click box &amp; press Ctrl+V to replace</span>
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="rounded-md border border-white/15 bg-white/10 px-2 py-0.5 text-[11px] font-medium hover:bg-white/20"
              >
                Replace
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-5 text-center">
            <div className="flex items-center gap-2 text-[#8E8E93]">
              <ImagePlus className="h-5 w-5" />
              <ClipboardPaste className="h-4 w-4" />
            </div>
            <p className="text-xs text-[#D4D4D8]">
              {uploading ? 'Saving screenshot...' : 'Click here & press Ctrl+V to paste TradingView chart'}
            </p>
            <p className="text-[11px] text-[#8E8E93]">
              or drag &amp; drop PNG/JPG, or{' '}
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="font-medium text-[#F5F5F7] underline hover:text-white"
              >
                browse file
              </button>
            </p>
          </div>
        )}
      </div>
      {error && <p className="text-[11px] text-[#FF453A]">{error}</p>}
    </div>
  );
}

export function ChartLightbox({ src, onClose }: { src: string | null; onClose: () => void }) {
  if (!src) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
      onClick={onClose}
    >
      <div
        className="glass-modal relative max-h-[92vh] max-w-[92vw] overflow-hidden rounded-xl p-2"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute right-3.5 top-3.5 rounded-lg border border-white/12 bg-black/70 p-1.5 text-[#D4D4D8] backdrop-blur-md transition-colors hover:bg-white/15 hover:text-white"
          aria-label="Close preview"
        >
          <X className="h-4 w-4" />
        </button>
        <img src={src} alt="Chart Preview" className="max-h-[86vh] max-w-full rounded-lg object-contain" />
      </div>
    </div>
  );
}
