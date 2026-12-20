import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  RefreshCw,
  SlidersHorizontal,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatDateEu, formatMoney, formatPrice } from '../lib/strategy';
import type {
  CsvBrokerHint,
  CsvImportCandidateTrade,
  CsvImportPreviewResponse,
} from '../types/trading';

interface CsvImportModalProps {
  onClose: () => void;
  onImported: () => Promise<void>;
}

const BROKER_OPTIONS: Array<{ id: CsvBrokerHint; label: string }> = [
  { id: 'auto', label: 'Auto-Detect' },
  { id: 'ibkr', label: 'IBKR' },
  { id: 'swissquote', label: 'Swissquote' },
  { id: 'traderepublic', label: 'Trade Republic' },
  { id: 'generic', label: 'Any Broker / Custom' },
  { id: 'wtj', label: 'WTJ CSV' },
];

const MAPPABLE_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'date', label: 'Date / Time' },
  { key: 'side', label: 'Side / Type (Buy/Sell)' },
  { key: 'symbol', label: 'Ticker / Symbol' },
  { key: 'isin', label: 'ISIN' },
  { key: 'companyName', label: 'Company / Name' },
  { key: 'shares', label: 'Quantity / Shares' },
  { key: 'price', label: 'Price' },
  { key: 'total', label: 'Amount / Total' },
  { key: 'fees', label: 'Fees / Commission' },
  { key: 'currency', label: 'Currency' },
  { key: 'entryDate', label: 'Entry Date (Summary)' },
  { key: 'exitDate', label: 'Exit Date (Summary)' },
  { key: 'exitPrice', label: 'Exit Price (Summary)' },
  { key: 'realizedPnl', label: 'Realized P&L' },
];

export function CsvImportModal({ onClose, onImported }: CsvImportModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [brokerHint, setBrokerHint] = useState<CsvBrokerHint>('auto');
  const [fileName, setFileName] = useState<string>('');
  const [csvText, setCsvText] = useState<string>('');
  const [draggingOver, setDraggingOver] = useState(false);

  const [loadingPreview, setLoadingPreview] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [preview, setPreview] = useState<CsvImportPreviewResponse | null>(null);
  const [editableTrades, setEditableTrades] = useState<CsvImportCandidateTrade[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [columnMap, setColumnMap] = useState<Record<string, string>>({});
  const [showMapper, setShowMapper] = useState(false);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !loadingPreview && !committing) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose, loadingPreview, committing]);

  const runPreview = async (
    nextText: string,
    nextHint: CsvBrokerHint,
    nextMap?: Record<string, string>
  ) => {
    if (!nextText.trim()) return;
    setLoadingPreview(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await api.previewCsvImport({
        csvText: nextText,
        brokerHint: nextHint,
        columnMap: nextMap,
        resolveOnline: true,
      });
      setPreview(res);
      setEditableTrades(res.trades);
      setColumnMap(res.suggestedColumnMap || {});
      setSelectedIds(new Set(res.trades.filter((t) => !t.isDuplicate).map((t) => t.tempId)));
      if (res.trades.length === 0 && res.headers.length > 0) {
        setShowMapper(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse CSV file');
      setPreview(null);
      setEditableTrades([]);
      setSelectedIds(new Set());
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleFile = async (file: File | undefined | null) => {
    if (!file) return;
    setFileName(file.name);
    const text = await file.text();
    setCsvText(text);
    setColumnMap({});
    setShowMapper(false);
    await runPreview(text, brokerHint);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFile(file);
  };

  const handleBrokerChange = (nextHint: CsvBrokerHint) => {
    setBrokerHint(nextHint);
    if (csvText.trim()) {
      setColumnMap({});
      void runPreview(csvText, nextHint);
    }
  };

  const selectedTrades = useMemo(
    () => editableTrades.filter((t) => selectedIds.has(t.tempId)),
    [editableTrades, selectedIds]
  );

  const toggleTrade = (tempId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(tempId)) next.delete(tempId);
      else next.add(tempId);
      return next;
    });
  };

  const toggleAllNonDuplicates = () => {
    const nonDupIds = editableTrades.filter((t) => !t.isDuplicate).map((t) => t.tempId);
    const allSelected = nonDupIds.length > 0 && nonDupIds.every((id) => selectedIds.has(id));
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(nonDupIds));
    }
  };

  const updateTicker = (tempId: string, nextTicker: string) => {
    const clean = nextTicker.toUpperCase();
    setEditableTrades((prev) =>
      prev.map((t) => (t.tempId === tempId ? { ...t, ticker: clean } : t))
    );
  };

  const handleCommit = async () => {
    if (selectedTrades.length === 0) return;
    setCommitting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await api.commitCsvImport(selectedTrades);
      await onImported();
      setSuccessMsg(
        `Imported ${res.importedCount} trade(s) (${res.closedCount} closed, ${res.openCount} open, ${res.partialCount} partial)${
          res.skippedCount > 0 ? ` · ${res.skippedCount} skipped` : ''
        }.`
      );
      setPreview(null);
      setEditableTrades([]);
      setSelectedIds(new Set());
      setCsvText('');
      setFileName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import selected trades');
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4 pb-4 pt-[calc(1rem+var(--titlebar-height,0px))] backdrop-blur-md"
      onClick={() => {
        if (!loadingPreview && !committing) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Import Trade History CSV"
    >
      <div
        className="glass-modal flex max-h-[calc(100vh-2rem-var(--titlebar-height,0px))] w-full max-w-5xl flex-col overflow-hidden rounded-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="glass-modal-header flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <FileSpreadsheet className="h-4 w-4 text-[#30D158]" />
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
                Import Broker Trade History (CSV)
              </h2>
              <p className="text-[11px] text-[#8E8E93]">
                Supports Interactive Brokers (Activity Statement &amp; Flex CSV), Swissquote (EN / FR / DE), Trade Republic, WTJ CSV, and any custom broker CSV.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={loadingPreview || committing}
            className="rounded-lg p-1.5 text-[#8E8E93] transition-colors hover:bg-white/[0.08] hover:text-[#F5F5F7]"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Broker preset pills */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {BROKER_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleBrokerChange(opt.id)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                    brokerHint === opt.id
                      ? 'border-white/25 bg-white/[0.12] text-[#F5F5F7]'
                      : 'border-white/[0.08] bg-white/[0.03] text-[#8E8E93] hover:text-[#F5F5F7]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {fileName && (
              <span className="truncate text-[11px] text-[#A1A1AA]">
                File: <strong className="text-[#F5F5F7]">{fileName}</strong>
              </span>
            )}
          </div>

          {/* Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDraggingOver(true);
            }}
            onDragLeave={() => setDraggingOver(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`cursor-pointer rounded-xl border border-dashed p-5 text-center transition-colors ${
              draggingOver
                ? 'border-[#30D158]/60 bg-[#30D158]/10'
                : 'border-white/[0.14] bg-white/[0.025] hover:border-white/30 hover:bg-white/[0.04]'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.tsv,.txt,text/csv,text/plain"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                void handleFile(file);
                e.target.value = '';
              }}
            />
            <div className="flex flex-col items-center gap-2">
              {loadingPreview ? (
                <RefreshCw className="h-5 w-5 animate-spin text-[#30D158]" />
              ) : (
                <Upload className="h-5 w-5 text-[#A1A1AA]" />
              )}
              <div className="text-xs font-medium text-[#F5F5F7]">
                {loadingPreview
                  ? 'Parsing CSV & resolving tickers / FX...'
                  : 'Drop your broker CSV here, or click to browse'}
              </div>
              <p className="max-w-xl text-[11px] text-[#8E8E93]">
                <strong>IBKR:</strong> Reports → Statements → Activity (CSV) or Flex Queries (CSV).{' '}
                <strong>Swissquote:</strong> Transactions → Export CSV (EN / FR / DE).{' '}
                <strong>Trade Republic:</strong> Statement / <span className="font-mono">pytr</span> CSV export.{' '}
                <strong>Other brokers:</strong> Auto-mapped or adjustable below.
              </p>
            </div>
          </div>

          {error && (
            <div className="flex items-center gap-2 rounded-lg border border-[#FF453A]/35 bg-[#FF453A]/10 px-3 py-2 text-xs text-[#FF6961]">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="flex items-center gap-2 rounded-lg border border-[#30D158]/35 bg-[#30D158]/10 px-3 py-2 text-xs text-[#30D158]">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Preview Results */}
          {preview && (
            <div className="space-y-3">
              {/* Stats Bar */}
              <div className="glass-subcard flex flex-wrap items-center justify-between gap-2 rounded-lg px-3.5 py-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded border border-[#30D158]/35 bg-[#30D158]/10 px-2 py-0.5 text-[11px] font-medium text-[#30D158]">
                    {preview.detectedBrokerLabel}
                  </span>
                  <span className="text-[#A1A1AA]">
                    {preview.stats.rawRows} rows · {preview.stats.parsedFills || editableTrades.length} fills/entries
                  </span>
                  {preview.stats.duplicateCount > 0 && (
                    <span className="text-[#E5B84B]">
                      · {preview.stats.duplicateCount} already in journal
                    </span>
                  )}
                </div>

                {preview.headers.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowMapper((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-white/[0.04] px-2.5 py-1 text-[11px] text-[#D4D4D8] hover:border-white/25 hover:text-white"
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                    <span>Column Mapping</span>
                    {showMapper ? (
                      <ChevronDown className="h-3 w-3" />
                    ) : (
                      <ChevronRight className="h-3 w-3" />
                    )}
                  </button>
                )}
              </div>

              {preview.warnings.length > 0 && (
                <div className="space-y-1 rounded-lg border border-[#E5B84B]/30 bg-[#E5B84B]/10 px-3.5 py-2 text-[11px] text-[#E5B84B]">
                  {preview.warnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-1.5">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Optional Column Mapper for Any Broker CSV */}
              {showMapper && preview.headers.length > 0 && (
                <div className="glass-subcard space-y-3 rounded-lg p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-semibold text-[#F5F5F7]">
                        Custom Column Mapping
                      </h3>
                      <p className="text-[11px] text-[#8E8E93]">
                        Match your broker CSV headers to Wavy Trade Journal fields, then click Re-parse.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void runPreview(csvText, brokerHint, columnMap)}
                      disabled={loadingPreview}
                      className="btn-pro-primary px-3 py-1 text-xs"
                    >
                      Re-parse CSV
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                    {MAPPABLE_FIELDS.map((field) => (
                      <label key={field.key} className="space-y-1 text-[11px]">
                        <span className="block text-[#8E8E93]">{field.label}</span>
                        <select
                          value={columnMap[field.key] || ''}
                          onChange={(e) =>
                            setColumnMap((prev) => ({ ...prev, [field.key]: e.target.value }))
                          }
                          className="glass-input w-full rounded-md px-2 py-1 text-[11px]"
                        >
                          <option value="">— Not Mapped —</option>
                          {preview.headers.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                        </select>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {/* Reconstructed Trades Preview Table */}
              {editableTrades.length > 0 && (
                <div className="glass-subcard overflow-hidden rounded-lg">
                  <div className="flex items-center justify-between border-b border-white/[0.08] px-3.5 py-2 text-xs">
                    <label className="flex cursor-pointer items-center gap-2 text-[#D4D4D8]">
                      <input
                        type="checkbox"
                        checked={
                          editableTrades.some((t) => !t.isDuplicate) &&
                          editableTrades
                            .filter((t) => !t.isDuplicate)
                            .every((t) => selectedIds.has(t.tempId))
                        }
                        onChange={toggleAllNonDuplicates}
                        className="accent-white"
                      />
                      <span>
                        Select all new trades ({selectedTrades.length} selected)
                      </span>
                    </label>
                    <span className="text-[11px] text-[#8E8E93]">
                      Tip: You can edit any ticker inline before importing
                    </span>
                  </div>

                  <div className="max-h-72 overflow-auto">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead className="glass-modal-header sticky top-0 z-10 border-b border-white/[0.08] text-[11px] text-[#8E8E93]">
                        <tr>
                          <th className="w-8 px-3 py-2" />
                          <th className="px-2 py-2">Ticker</th>
                          <th className="px-2 py-2">Status</th>
                          <th className="px-2 py-2">Entry → Exit</th>
                          <th className="px-2 py-2 text-right">Shares</th>
                          <th className="px-2 py-2 text-right">Entry → Exit Price</th>
                          <th className="px-2 py-2 text-right">Fees</th>
                          <th className="px-3 py-2 text-right">Realized P&amp;L</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.06]">
                        {editableTrades.map((t) => {
                          const checked = selectedIds.has(t.tempId);
                          return (
                            <tr
                              key={t.tempId}
                              className={`transition-colors ${
                                t.isDuplicate
                                  ? 'opacity-55'
                                  : checked
                                  ? 'bg-white/[0.03]'
                                  : 'hover:bg-white/[0.02]'
                              }`}
                            >
                              <td className="px-3 py-2">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleTrade(t.tempId)}
                                  className="accent-white"
                                />
                              </td>
                              <td className="px-2 py-2">
                                <div className="flex items-center gap-1.5">
                                  <input
                                    type="text"
                                    value={t.ticker}
                                    onChange={(e) => updateTicker(t.tempId, e.target.value)}
                                    className="glass-input w-24 rounded px-1.5 py-0.5 text-xs font-semibold uppercase"
                                  />
                                  {t.isDuplicate && (
                                    <span className="rounded border border-[#E5B84B]/35 bg-[#E5B84B]/10 px-1.5 py-0.5 text-[10px] text-[#E5B84B]">
                                      Duplicate
                                    </span>
                                  )}
                                </div>
                                <div className="max-w-[180px] truncate text-[10px] text-[#8E8E93]">
                                  {t.companyName}
                                  {t.isin ? ` · ${t.isin}` : ''}
                                </div>
                              </td>
                              <td className="px-2 py-2">
                                <span
                                  className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                                    t.status === 'CLOSED'
                                      ? 'border-white/15 bg-white/[0.06] text-[#D4D4D8]'
                                      : t.status === 'PARTIAL'
                                      ? 'border-[#E5B84B]/35 bg-[#E5B84B]/10 text-[#E5B84B]'
                                      : 'border-[#30D158]/35 bg-[#30D158]/10 text-[#30D158]'
                                  }`}
                                >
                                  {t.status}
                                </span>
                              </td>
                              <td className="px-2 py-2 text-[11px] text-[#D4D4D8] tabular-nums">
                                {formatDateEu(t.entryDate)}
                                {t.exitDate ? ` → ${formatDateEu(t.exitDate)}` : ' → Open'}
                              </td>
                              <td className="px-2 py-2 text-right text-[#D4D4D8] tabular-nums">
                                {Number(t.shares.toFixed(4))}
                              </td>
                              <td className="px-2 py-2 text-right text-[11px] text-[#D4D4D8] tabular-nums">
                                {formatPrice(t.entryPrice, t.currency)}
                                {t.exitPrice ? ` → ${formatPrice(t.exitPrice, t.currency)}` : ''}
                              </td>
                              <td className="px-2 py-2 text-right text-[11px] text-[#A1A1AA] tabular-nums">
                                {formatMoney(t.feesUsd, t.currency)}
                              </td>
                              <td
                                className={`px-3 py-2 text-right font-medium tabular-nums ${
                                  t.status === 'OPEN'
                                    ? 'text-[#8E8E93]'
                                    : t.realizedPnlUsd >= 0
                                    ? 'text-[#30D158]'
                                    : 'text-[#FF453A]'
                                }`}
                              >
                                {t.status === 'OPEN'
                                  ? '—'
                                  : formatMoney(t.realizedPnlUsd, t.currency, true)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-white/[0.08] px-5 py-3">
          <span className="text-[11px] text-[#8E8E93]">
            Existing trades are preserved; duplicate fills/trades are unchecked automatically.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={committing}
              className="btn-pro-ghost px-3 py-1.5 text-xs"
            >
              Close
            </button>
            {editableTrades.length > 0 && (
              <button
                type="button"
                onClick={handleCommit}
                disabled={committing || selectedTrades.length === 0}
                className="btn-pro-primary px-4 py-1.5 text-xs"
              >
                {committing
                  ? 'Importing...'
                  : `Import ${selectedTrades.length} Trade${selectedTrades.length === 1 ? '' : 's'}`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
