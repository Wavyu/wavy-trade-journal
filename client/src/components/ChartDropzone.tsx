import React, { useEffect, useRef, useState } from 'react';
import { ClipboardPaste, ImagePlus, Maximize2, Trash2, X } from 'lucide-react';
import { api } from '../lib/api';

const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);
const MAX_UPLOAD_BYTES = 18 * 1024 * 1024; // ~24 MB base64 safely inside 25 MB server JSON limit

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
    if (uploading) return;
    if (!ALLOWED_IMAGE_MIME.has(file.type.toLowerCase())) {
      setError('Unsupported image format. Please use PNG, JPG, WEBP, or GIF.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError('Image is too large (max 18 MB).');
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
    if (uploading) return;
    const items = e.clipboardData?.items;
    if (!items || items.length === 0) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        e.preventDefault();
        const file = item.getAsFile();
        if (file) await processFile(file);
        return;
      }
    }
    setError('Clipboard does not contain an image. Copy a screenshot first.');
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    if (uploading) return;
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
          if (!uploading) setDragOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setDragOver(false);
          }
        }}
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
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          disabled={uploading}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void processFile(file);
          }}
        />

        {value ? (
          <div className="group relative overflow-hidden rounded-lg">
            <img
              src={value}
              alt={label}
              className="h-36 w-full cursor-pointer object-cover"
              title="Click to focus for Ctrl+V paste (use Zoom above to enlarge)"
            />
            {uploading && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/65 text-xs font-medium text-[#F5F5F7] backdrop-blur-sm">
                Saving screenshot...
              </div>
            )}
            <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-black/75 px-3 py-1.5 text-[11px] text-[#D4D4D8] backdrop-blur-md">
              <span className="truncate">Click box &amp; press Ctrl+V to replace</span>
              <div className="flex items-center gap-1.5">
                {onPreview && (
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={(e) => {
                      e.stopPropagation();
                      onPreview(value);
                    }}
                    className="rounded-md border border-white/15 bg-white/10 px-2 py-0.5 text-[11px] font-medium hover:bg-white/20 disabled:opacity-50"
                  >
                    Preview
                  </button>
                )}
                <button
                  type="button"
                  disabled={uploading}
                  onClick={(e) => {
                    e.stopPropagation();
                    inputRef.current?.click();
                  }}
                  className="rounded-md border border-white/15 bg-white/10 px-2 py-0.5 text-[11px] font-medium hover:bg-white/20 disabled:opacity-50"
                >
                  Replace
                </button>
              </div>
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
  useEffect(() => {
    if (!src) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [src, onClose]);

  if (!src) return null;
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 px-4 pb-4 pt-[calc(1rem+var(--titlebar-height,0px))] backdrop-blur-md"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Chart preview"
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
