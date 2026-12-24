import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  GitCompareArrows,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Trophy,
  X,
} from 'lucide-react';
import {
  CORRELATION_WINDOW_DEFS,
  MAX_COMPARE_CANDIDATES,
  type RankPortfolioResult,
} from '../../../shared/stockComparison.js';
import { api } from '../lib/api';
import { formatMoney, formatPrice } from '../lib/strategy';
import type {
  CompareCandidateData,
  CompareManualChecklist,
  ComparePreferences,
  CompareRiskProfile,
  ComparisonBundleResponse,
  CorrelationWindowId,
  MarketSearchResult,
  MarketStructure,
  PortfolioSummary,
  Trade,
} from '../types/trading';

export const DEFAULT_MANUAL_CHECKLIST: CompareManualChecklist = {
  below_vrvp_poc: true,
  bounce_5pct_confirmed: true,
  market_structure: 'BULLISH_ACCUM',
  dd_score: 7,
  entry_line_type: 'HTF_LTF_CONFLUENCE',
  historical_respects_count: 3,
};

interface StockCompareViewProps {
  portfolio: PortfolioSummary | null;
  activeTrades: Trade[];
  tickers: string[];
  bundle: ComparisonBundleResponse | null;
  loading: boolean;
  error: string | null;
  manualChecklists: Record<string, CompareManualChecklist>;
  preferences: ComparePreferences;
  ranking: RankPortfolioResult;
  onAddTicker: (ticker: string) => void;
  onRemoveTicker: (ticker: string) => void;
  onClearAll: () => void;
  onRefresh: () => void;
  onUpdateManual: (ticker: string, patch: Partial<CompareManualChecklist>) => void;
  onUpdatePreferences: (patch: Partial<ComparePreferences>) => void;
  onPickToLog: (
    candidate: CompareCandidateData,
    manual: CompareManualChecklist,
    options: { isPaper: boolean; recommendedNativeUsd?: number | null; betaStopPct?: number }
  ) => void;
}

function formatMcap(mcapM: number | null): string {
  if (mcapM === null || !Number.isFinite(mcapM) || mcapM <= 0) return '—';
  if (mcapM >= 1_000_000) return `$${(mcapM / 1_000_000).toFixed(2)}T`;
  if (mcapM >= 1_000) return `$${(mcapM / 1_000).toFixed(1)}B`;
  return `$${Math.round(mcapM)}M`;
}

function getCorrelationCellStyle(
  r: number | null,
  isDiagonal: boolean
): { bg: string; border: string; textClass: string; desc: string } {
  if (isDiagonal) {
    return {
      bg: 'rgba(142, 142, 147, 0.12)',
      border: 'rgba(142, 142, 147, 0.2)',
      textClass: 'text-[#8E8E93]',
      desc: 'Same stock',
    };
  }
  if (r === null || !Number.isFinite(r)) {
    return {
      bg: 'rgba(142, 142, 147, 0.05)',
      border: 'rgba(142, 142, 147, 0.12)',
      textClass: 'text-[#636366]',
      desc: 'Insufficient overlapping trading days',
    };
  }
  if (r >= 0.65) {
    const intensity = Math.min(1, (r - 0.55) / 0.45);
    return {
      bg: `rgba(255, 69, 58, ${(0.14 + intensity * 0.22).toFixed(3)})`,
      border: `rgba(255, 69, 58, ${(0.28 + intensity * 0.32).toFixed(3)})`,
      textClass: 'text-[#FF6961]',
      desc: 'Moves closely together',
    };
  }
  if (r >= 0.35) {
    return {
      bg: 'rgba(229, 184, 75, 0.14)',
      border: 'rgba(229, 184, 75, 0.3)',
      textClass: 'text-[#E5B84B]',
      desc: 'Moderate co-movement',
    };
  }
  if (r >= -0.25) {
    return {
      bg: 'rgba(48, 209, 88, 0.13)',
      border: 'rgba(48, 209, 88, 0.28)',
      textClass: 'text-[#30D158]',
      desc: 'Independent / low correlation',
    };
  }
  return {
    bg: 'rgba(100, 210, 255, 0.16)',
    border: 'rgba(100, 210, 255, 0.34)',
    textClass: 'text-[#64D2FF]',
    desc: 'Inverse / hedging movement',
  };
}

function getCorrelationPrefLabel(val: number): string {
  if (val <= -0.35) return 'Uncorrelated';
  if (val >= 0.35) return 'More Correlated';
  return 'Neutral';
}

function cycleMarketStructure(current: MarketStructure): MarketStructure {
  if (current === 'BULLISH_ACCUM') return 'NEUTRAL';
  if (current === 'NEUTRAL') return 'BEARISH_ACCUM';
  return 'BULLISH_ACCUM';
}

export function StockCompareView({
  portfolio,
  activeTrades,
  tickers,
  bundle,
  loading,
  error,
  manualChecklists,
  preferences,
  ranking,
  onAddTicker,
  onRemoveTicker,
  onClearAll,
  onRefresh,
  onUpdateManual,
  onUpdatePreferences,
  onPickToLog,
}: StockCompareViewProps) {
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState<MarketSearchResult[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const searchBoxRef = useRef<HTMLDivElement>(null);

  const baseCurrency = portfolio?.metrics.baseCurrency || portfolio?.config.base_currency || 'USD';
  const realActiveTrades = useMemo(
    () => activeTrades.filter((t) => !t.is_demo && !t.is_paper),
    [activeTrades]
  );
  const activeTickerSet = useMemo(
    () => new Set(realActiveTrades.map((t) => t.ticker.toUpperCase())),
    [realActiveTrades]
  );

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (!searchOpen) return;
    const clean = query.trim();
    if (clean.length < 1) {
      setSearchResults([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.searchTickers(clean);
        if (!cancelled) {
          setSearchResults(res.results || []);
          setHighlightedIdx(0);
        }
      } catch {
        if (!cancelled) setSearchResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, searchOpen]);

  const submitAddTicker = (raw: string) => {
    const clean = raw.trim().toUpperCase();
    if (!clean) return;
    onAddTicker(clean);
    setQuery('');
    setSearchOpen(false);
    setSearchResults([]);
  };

  const candidates = bundle?.candidates || [];
  const bestCombo = ranking.bestCombo;
  const winningRankByTicker = useMemo(() => {
    const map = new Map<string, number>();
    if (bestCombo) {
      bestCombo.tickers.forEach((t, idx) => map.set(t, idx + 1));
    }
    return map;
  }, [bestCombo]);

  const allocationByTicker = useMemo(() => {
    const map = new Map<string, { nativeUsd: number; baseUsd: number; stopPct: number }>();
    if (bestCombo) {
      for (const a of bestCombo.allocations) {
        map.set(a.ticker, {
          nativeUsd: a.recommendedNativeUsd,
          baseUsd: a.recommendedBaseUsd,
          stopPct: a.betaStopPct,
        });
      }
    }
    return map;
  }, [bestCombo]);

  const activeMatrix =
    bundle?.correlationMatrices?.[preferences.correlationWindow] ||
    bundle?.correlationMatrices?.['6m'] ||
    null;

  const matrixTickers = activeMatrix?.tickers || [];
  const effectiveSlots = ranking.slotsToFill || preferences.slotsToFill || Math.max(1, ranking.remainingSlots || 1);
  const maxSelectableSlots = Math.max(1, Math.min(Math.max(1, candidates.length), ranking.targetSimultaneousStocks));

  return (
    <div className="space-y-4 p-6">
      {/* Top Bar: Candidate Picker + Optimizer Controls */}
      <section className="glass-subcard space-y-3.5 rounded-xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div ref={searchBoxRef} className="relative">
              <div className="flex items-center gap-1.5">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8E8E93]" />
                  <input
                    type="text"
                    value={query}
                    disabled={tickers.length >= MAX_COMPARE_CANDIDATES}
                    placeholder={
                      tickers.length >= MAX_COMPARE_CANDIDATES
                        ? `Max ${MAX_COMPARE_CANDIDATES} stocks`
                        : 'Add ticker (e.g. META, AMD, JNJ, IONQ)...'
                    }
                    onFocus={() => {
                      if (query.trim().length >= 1) setSearchOpen(true);
                    }}
                    onChange={(e) => {
                      const v = e.target.value.toUpperCase();
                      setQuery(v);
                      setSearchOpen(v.trim().length >= 1);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown' && searchOpen && searchResults.length > 0) {
                        e.preventDefault();
                        setHighlightedIdx((idx) => (idx + 1) % searchResults.length);
                      } else if (e.key === 'ArrowUp' && searchOpen && searchResults.length > 0) {
                        e.preventDefault();
                        setHighlightedIdx((idx) => (idx - 1 + searchResults.length) % searchResults.length);
                      } else if (e.key === 'Enter') {
                        e.preventDefault();
                        if (searchOpen && searchResults[highlightedIdx]) {
                          submitAddTicker(searchResults[highlightedIdx].symbol);
                        } else if (query.trim()) {
                          submitAddTicker(query);
                        }
                      } else if (e.key === 'Escape') {
                        setSearchOpen(false);
                      }
                    }}
                    className="glass-input w-64 rounded-lg py-1.5 pl-8 pr-2.5 text-xs font-medium uppercase sm:w-72"
                  />
                </div>
                <button
                  type="button"
                  disabled={!query.trim() || tickers.length >= MAX_COMPARE_CANDIDATES}
                  onClick={() => submitAddTicker(query)}
                  className="btn-pro-primary px-3 py-1.5 text-xs disabled:opacity-45"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              </div>

              {searchOpen && (searching || searchResults.length > 0) && (
                <div className="absolute left-0 top-full z-50 mt-1 max-h-60 w-80 overflow-y-auto rounded-lg border border-white/15 bg-[#121216]/95 p-1 shadow-2xl backdrop-blur-xl">
                  {searching && searchResults.length === 0 ? (
                    <div className="flex items-center gap-2 px-2.5 py-2 text-[11px] text-[#8E8E93]">
                      <RefreshCw className="h-3 w-3 animate-spin" />
                      <span>Searching Yahoo Finance...</span>
                    </div>
                  ) : (
                    searchResults.map((item, idx) => (
                      <button
                        key={item.symbol}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          submitAddTicker(item.symbol);
                        }}
                        onMouseEnter={() => setHighlightedIdx(idx)}
                        className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                          idx === highlightedIdx
                            ? 'bg-white/12 text-[#F5F5F7]'
                            : 'text-[#D4D4D8] hover:bg-white/[0.07]'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-[#F5F5F7]">{item.symbol}</span>
                            <span className="rounded bg-white/[0.07] px-1 text-[9px] uppercase text-[#A1A1AA]">
                              {item.type}
                            </span>
                          </div>
                          <div className="truncate text-[10px] text-[#8E8E93]">{item.name}</div>
                        </div>
                        {item.exchange && (
                          <span className="shrink-0 text-[10px] text-[#636366]">{item.exchange}</span>
                        )}
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Candidate Chips */}
            <div className="flex flex-wrap items-center gap-1.5">
              {tickers.map((t) => {
                const rank = winningRankByTicker.get(t);
                return (
                  <span
                    key={t}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold tabular-nums ${
                      rank
                        ? 'border-[#30D158]/40 bg-[#30D158]/15 text-[#30D158]'
                        : 'border-white/12 bg-white/[0.05] text-[#F5F5F7]'
                    }`}
                  >
                    {rank && <span className="text-[9px] opacity-85">#{rank}</span>}
                    <span>{t}</span>
                    <button
                      type="button"
                      onClick={() => onRemoveTicker(t)}
                      className="rounded p-0.5 opacity-70 hover:bg-white/10 hover:opacity-100"
                      aria-label={`Remove ${t}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {tickers.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={loading}
                  className="btn-pro-ghost px-2.5 py-1.5 text-[11px]"
                  title="Refresh live quotes, GEX, and correlations"
                >
                  <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
                <button
                  type="button"
                  onClick={onClearAll}
                  className="btn-pro-ghost px-2.5 py-1.5 text-[11px] text-[#FF6961] hover:border-[#FF453A]/40"
                  title="Clear all compared stocks and reset shortlist"
                >
                  <Trash2 className="h-3 w-3" />
                  Clear
                </button>
              </>
            )}
          </div>
        </div>

        {/* Optimizer Goal Controls */}
        <div className="grid grid-cols-1 gap-3 border-t border-white/[0.07] pt-3 lg:grid-cols-12">
          {/* Slots & Toggles */}
          <div className="flex flex-wrap items-center gap-2 lg:col-span-7">
            {/* Slots Stepper */}
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-black/30 px-2.5 py-1 text-[11px] tabular-nums">
              <span className="text-[#8E8E93]">Pick</span>
              <button
                type="button"
                disabled={effectiveSlots <= 1}
                onClick={() =>
                  onUpdatePreferences({ slotsToFill: Math.max(1, effectiveSlots - 1) })
                }
                className="rounded p-0.5 text-[#A1A1AA] hover:bg-white/10 hover:text-white disabled:opacity-35"
                aria-label="Decrease slots to pick"
              >
                <Minus className="h-3 w-3" />
              </button>
              <strong className="min-w-[16px] text-center text-[#F5F5F7]">{effectiveSlots}</strong>
              <button
                type="button"
                disabled={effectiveSlots >= maxSelectableSlots}
                onClick={() =>
                  onUpdatePreferences({
                    slotsToFill: Math.min(maxSelectableSlots, effectiveSlots + 1),
                  })
                }
                className="rounded p-0.5 text-[#A1A1AA] hover:bg-white/10 hover:text-white disabled:opacity-35"
                aria-label="Increase slots to pick"
              >
                <Plus className="h-3 w-3" />
              </button>
              <span className="text-[10px] text-[#636366]">
                ({ranking.remainingSlots} open / {ranking.targetSimultaneousStocks} max)
              </span>
            </div>

            {/* Diversify Sectors Toggle */}
            <button
              type="button"
              onClick={() =>
                onUpdatePreferences({ diversifySectors: !preferences.diversifySectors })
              }
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                preferences.diversifySectors
                  ? 'border-[#30D158]/45 bg-[#30D158]/15 text-[#30D158]'
                  : 'border-white/10 bg-black/30 text-[#8E8E93] hover:text-[#D4D4D8]'
              }`}
            >
              Diversify Sectors
            </button>

            {/* Max Out Swing Pool Toggle */}
            <button
              type="button"
              onClick={() => onUpdatePreferences({ maxSwingPool: !preferences.maxSwingPool })}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                preferences.maxSwingPool
                  ? 'border-[#64D2FF]/45 bg-[#64D2FF]/15 text-[#64D2FF]'
                  : 'border-white/10 bg-black/30 text-[#8E8E93] hover:text-[#D4D4D8]'
              }`}
              title="Prioritize combinations whose Beta-capped sizes deploy more of your available swing pool"
            >
              Max Swing Pool
            </button>

            {/* Risk Profile Switch */}
            <div
              className="inline-flex rounded-lg border border-white/10 bg-black/30 p-0.5 text-[11px]"
              role="group"
              aria-label="Risk profile"
            >
              {(
                [
                  { id: 'risk_off', label: 'Risk-Off' },
                  { id: 'balanced', label: 'Balanced' },
                  { id: 'growth', label: 'Growth' },
                ] as Array<{ id: CompareRiskProfile; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onUpdatePreferences({ riskProfile: opt.id })}
                  className={`rounded-md px-2 py-0.5 font-medium transition-colors ${
                    preferences.riskProfile === opt.id
                      ? 'bg-white/[0.14] text-[#F5F5F7]'
                      : 'text-[#8E8E93] hover:text-[#D4D4D8]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Correlation Preference Slider: Uncorrelated <-> Neutral <-> More Correlated */}
          <div className="flex flex-col justify-center rounded-lg border border-white/[0.08] bg-black/30 px-3 py-1.5 lg:col-span-5">
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="font-medium text-[#8E8E93]">Price Co-Movement Target</span>
              <span
                className={`font-semibold ${
                  preferences.correlationPreference <= -0.35
                    ? 'text-[#30D158]'
                    : preferences.correlationPreference >= 0.35
                    ? 'text-[#E5B84B]'
                    : 'text-[#A1A1AA]'
                }`}
              >
                {getCorrelationPrefLabel(preferences.correlationPreference)} (
                {preferences.correlationWindow.toUpperCase()})
              </span>
            </div>
            <input
              type="range"
              min={-1}
              max={1}
              step={0.25}
              value={preferences.correlationPreference}
              onChange={(e) =>
                onUpdatePreferences({ correlationPreference: Number(e.target.value) })
              }
              aria-label="Correlation preference from uncorrelated to more correlated"
              className="mt-1 w-full accent-white"
            />
            <div className="mt-0.5 flex items-center justify-between text-[9.5px] text-[#8E8E93]">
              <button
                type="button"
                onClick={() => onUpdatePreferences({ correlationPreference: -1 })}
                className={`hover:text-[#F5F5F7] ${
                  preferences.correlationPreference <= -0.5 ? 'font-semibold text-[#30D158]' : ''
                }`}
              >
                Not Correlated
              </button>
              <button
                type="button"
                onClick={() => onUpdatePreferences({ correlationPreference: 0 })}
                className={`hover:text-[#F5F5F7] ${
                  Math.abs(preferences.correlationPreference) < 0.25
                    ? 'font-semibold text-[#F5F5F7]'
                    : ''
                }`}
              >
                Neutral
              </button>
              <button
                type="button"
                onClick={() => onUpdatePreferences({ correlationPreference: 1 })}
                className={`hover:text-[#F5F5F7] ${
                  preferences.correlationPreference >= 0.5 ? 'font-semibold text-[#E5B84B]' : ''
                }`}
              >
                More Correlated
              </button>
            </div>
          </div>
        </div>

        {/* Active open trades context banner */}
        {realActiveTrades.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-[#8E8E93]">
            <span>Factoring in active open real trades:</span>
            {realActiveTrades.map((t) => (
              <span
                key={t.id}
                className="rounded border border-[#64D2FF]/30 bg-[#64D2FF]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#64D2FF]"
              >
                {t.ticker}
                {t.sector ? ` · ${t.sector}` : ''}
              </span>
            ))}
          </div>
        )}
      </section>

      {error && (
        <div className="rounded-lg border border-[#FF453A]/35 bg-[#FF453A]/10 px-3.5 py-2.5 text-xs text-[#FF6961]">
          {error}
        </div>
      )}

      {bundle?.failed && bundle.failed.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#E5B84B]/30 bg-[#E5B84B]/[0.07] px-3.5 py-2 text-[11px] text-[#E5B84B]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>
            Could not load:{' '}
            {bundle.failed.map((f) => `${f.ticker} (${f.error})`).join(', ')}
          </span>
        </div>
      )}

      {/* Empty State */}
      {tickers.length === 0 && (
        <div className="glass-subcard flex flex-col items-center justify-center rounded-xl px-6 py-12 text-center">
          <GitCompareArrows className="h-8 w-8 text-[#636366]" />
          <h3 className="mt-3 text-sm font-semibold text-[#F5F5F7]">
            Compare Candidate Stocks &amp; Find Your Best Portfolio Fit
          </h3>
          <p className="mt-1 max-w-lg text-xs text-[#8E8E93]">
            Add 2 to {MAX_COMPARE_CANDIDATES} stocks you are considering (e.g., META, AMD, JNJ, IONQ).
            We will compare their checklist readiness, Gamma Exposure, Beta sizing, and real return
            correlations — then highlight your best picks right inside the main Trade Logger search box.
          </p>
        </div>
      )}

      {/* Loading Skeleton */}
      {tickers.length > 0 && loading && candidates.length === 0 && (
        <div className="space-y-3">
          <div className="h-36 animate-pulse rounded-xl bg-white/[0.04]" />
          <div className="h-64 animate-pulse rounded-xl bg-white/[0.04]" />
        </div>
      )}

      {/* Main Comparison Content */}
      {candidates.length > 0 && (
        <>
          {/* 1. Best Portfolio Fit Hero Card */}
          {bestCombo && (
            <section className="glass-subcard space-y-3 rounded-xl border-[#30D158]/25 bg-[#30D158]/[0.03] p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-md bg-[#30D158]/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#30D158]">
                    <Trophy className="h-3 w-3" />
                    Best Fit ({bestCombo.tickers.length}{' '}
                    {bestCombo.tickers.length === 1 ? 'Slot' : 'Slots'})
                  </span>
                  <h3 className="text-base font-bold tracking-tight text-[#F5F5F7]">
                    {bestCombo.tickers.join(' + ')}
                  </h3>
                  <span className="rounded-md border border-white/10 bg-black/30 px-2 py-0.5 text-xs font-semibold tabular-nums text-[#30D158]">
                    Fit {bestCombo.fitScore}/100
                  </span>
                </div>

                {/* Projected Portfolio Stats */}
                <div className="flex flex-wrap items-center gap-3 text-[11px] tabular-nums">
                  <div>
                    <span className="text-[#8E8E93]">Pool Util: </span>
                    <strong className="text-[#F5F5F7]">{bestCombo.utilizationPct}%</strong>
                  </div>
                  <div>
                    <span className="text-[#8E8E93]">Proj. Beta: </span>
                    <strong className="text-[#F5F5F7]">
                      {bestCombo.projectedSwingBeta.toFixed(2)}x
                    </strong>
                  </div>
                  <div>
                    <span className="text-[#8E8E93]">Open Risk: </span>
                    <strong
                      className={
                        bestCombo.openRiskExceeded ? 'text-[#FF6961]' : 'text-[#30D158]'
                      }
                    >
                      {bestCombo.projectedOpenRiskPct}% / {bestCombo.maxOpenRiskPct}%
                    </strong>
                  </div>
                  {bestCombo.avgPairwiseCorr !== null && (
                    <div>
                      <span className="text-[#8E8E93]">Avg Corr: </span>
                      <strong
                        className={
                          bestCombo.avgPairwiseCorr >= 0.65
                            ? 'text-[#FF6961]'
                            : bestCombo.avgPairwiseCorr >= 0.35
                            ? 'text-[#E5B84B]'
                            : 'text-[#30D158]'
                        }
                      >
                        r = {bestCombo.avgPairwiseCorr.toFixed(2)}
                      </strong>
                    </div>
                  )}
                </div>
              </div>

              {/* Winning Pick Cards */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {bestCombo.allocations.map((alloc, idx) => {
                  const cand = candidates.find((c) => c.ticker === alloc.ticker);
                  if (!cand) return null;
                  const ev = ranking.evaluations[alloc.ticker];
                  const manual = manualChecklists[alloc.ticker] || DEFAULT_MANUAL_CHECKLIST;
                  return (
                    <div
                      key={alloc.ticker}
                      className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.09] bg-black/35 px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded bg-[#30D158]/20 px-1.5 py-0.5 text-[9px] font-bold text-[#30D158]">
                            #{idx + 1} PICK
                          </span>
                          <span className="text-sm font-bold text-[#F5F5F7]">{cand.ticker}</span>
                          <span className="text-[11px] tabular-nums text-[#A1A1AA]">
                            {formatPrice(cand.currentPrice, cand.currency)}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-[10px] text-[#8E8E93]">
                          {cand.sector || cand.companyName}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] tabular-nums">
                          <span className="text-[#30D158]">
                            Score <strong>{alloc.readinessScore}</strong>
                          </span>
                          <span className="text-[#D4D4D8]">
                            Size{' '}
                            <strong>
                              {formatMoney(alloc.recommendedBaseUsd, baseCurrency, false, 0)}
                            </strong>{' '}
                            ({alloc.pctOfSwingPool}%)
                          </span>
                          <span className="text-[#8E8E93]">Stop -{alloc.betaStopPct}%</span>
                          {ev && cand.gex?.available && (
                            <span
                              className={
                                cand.gex.regime === 'POSITIVE'
                                  ? 'text-[#30D158]'
                                  : 'text-[#FF6961]'
                              }
                            >
                              {cand.gex.regime === 'POSITIVE' ? '+GEX' : '−GEX'}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-col gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            onPickToLog(cand, manual, {
                              isPaper: false,
                              recommendedNativeUsd: alloc.recommendedNativeUsd,
                              betaStopPct: alloc.betaStopPct,
                            })
                          }
                          className="btn-pro-primary px-2.5 py-1 text-[10.5px]"
                        >
                          Log Real
                          <ArrowRight className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onPickToLog(cand, manual, {
                              isPaper: true,
                              recommendedNativeUsd: alloc.recommendedNativeUsd,
                              betaStopPct: alloc.betaStopPct,
                            })
                          }
                          className="btn-pro-ghost px-2 py-0.5 text-[10px]"
                        >
                          Paper
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Rationale & Warnings */}
              <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                {bestCombo.reasons.map((r) => (
                  <span
                    key={r}
                    className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[#D4D4D8]"
                  >
                    <Sparkles className="h-2.5 w-2.5 text-[#30D158]" />
                    {r}
                  </span>
                ))}
                {bestCombo.warnings.map((w) => (
                  <span
                    key={w}
                    className="inline-flex items-center gap-1 rounded-md border border-[#E5B84B]/30 bg-[#E5B84B]/10 px-2 py-0.5 text-[#E5B84B]"
                  >
                    <AlertTriangle className="h-2.5 w-2.5" />
                    {w}
                  </span>
                ))}
              </div>

              {/* Runner-up combinations */}
              {ranking.rankedCombos.length > 1 && (
                <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.07] pt-2 text-[10.5px] tabular-nums">
                  <span className="font-medium text-[#8E8E93]">Runner-ups:</span>
                  {ranking.rankedCombos.slice(1, 5).map((alt, idx) => (
                    <span
                      key={alt.id}
                      className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-black/30 px-2 py-0.5 text-[#A1A1AA]"
                      title={alt.reasons.join(' · ')}
                    >
                      <span className="text-[#636366]">#{idx + 2}</span>
                      <strong className="text-[#F5F5F7]">{alt.tickers.join(' + ')}</strong>
                      <span>Fit {alt.fitScore}</span>
                      <span>· Util {alt.utilizationPct}%</span>
                      {alt.avgPairwiseCorr !== null && (
                        <span>· r={alt.avgPairwiseCorr.toFixed(2)}</span>
                      )}
                    </span>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* 2. Side-by-Side Strategy Checklist Comparison Table */}
          <section className="glass-subcard overflow-hidden rounded-xl">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] px-4 py-2.5">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  Strategy Checklist &amp; Indicator Comparison
                </h3>
                <p className="text-[10.5px] text-[#8E8E93]">
                  Auto-fetched market metrics + click interactive chart rows (VRVP POC, +5% Bounce,
                  Structure, DD) to update scores live
                </p>
              </div>
              <span className="text-[10px] text-[#8E8E93]">
                Winning picks also appear as Suggested in the main Ticker box
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-left text-[11px] tabular-nums">
                <thead>
                  <tr className="border-b border-white/[0.08] bg-black/25">
                    <th className="w-44 px-3.5 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-[#8E8E93]">
                      Metric / Checklist
                    </th>
                    {candidates.map((c) => {
                      const rank = winningRankByTicker.get(c.ticker);
                      return (
                        <th
                          key={c.ticker}
                          className={`min-w-[130px] px-3 py-2.5 align-top ${
                            rank ? 'bg-[#30D158]/[0.06]' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-bold text-[#F5F5F7]">{c.ticker}</span>
                              {rank && (
                                <span className="rounded bg-[#30D158]/20 px-1.5 py-0.2 text-[9px] font-bold text-[#30D158]">
                                  #{rank}
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => onRemoveTicker(c.ticker)}
                              className="rounded p-0.5 text-[#636366] hover:bg-white/10 hover:text-[#F5F5F7]"
                              aria-label={`Remove ${c.ticker}`}
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                          <div className="mt-0.5 truncate text-[10px] font-normal text-[#8E8E93]">
                            {c.companyName}
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {/* Setup Readiness Score */}
                  <tr>
                    <td className="px-3.5 py-2 font-medium text-[#D4D4D8]">Setup Readiness Score</td>
                    {candidates.map((c) => {
                      const ev = ranking.evaluations[c.ticker];
                      const score = ev?.readinessScore ?? 0;
                      const color =
                        ev?.errorCount > 0
                          ? 'text-[#FF6961]'
                          : score >= 75
                          ? 'text-[#30D158]'
                          : 'text-[#E5B84B]';
                      return (
                        <td
                          key={c.ticker}
                          className={`px-3 py-2 ${
                            winningRankByTicker.has(c.ticker) ? 'bg-[#30D158]/[0.04]' : ''
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <strong className={`text-xs ${color}`}>{score}/100</strong>
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.08]">
                              <div
                                className={`h-full rounded-full ${
                                  ev?.errorCount > 0
                                    ? 'bg-[#FF453A]'
                                    : score >= 75
                                    ? 'bg-[#30D158]'
                                    : 'bg-[#E5B84B]'
                                }`}
                                style={{ width: `${score}%` }}
                              />
                            </div>
                          </div>
                        </td>
                      );
                    })}
                  </tr>

                  {/* Price & Beta Cap */}
                  <tr>
                    <td className="px-3.5 py-2 text-[#A1A1AA]">Price · Beta Cap / Stop</td>
                    {candidates.map((c) => {
                      const ev = ranking.evaluations[c.ticker];
                      return (
                        <td key={c.ticker} className="px-3 py-2">
                          <div className="font-semibold text-[#F5F5F7]">
                            {formatPrice(c.currentPrice, c.currency)}
                          </div>
                          {ev && (
                            <div className="text-[10px] text-[#8E8E93]">
                              Max {ev.betaMaxPct}% · Stop -{ev.betaStopPct}%
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>

                  {/* Sector */}
                  <tr>
                    <td className="px-3.5 py-2 text-[#A1A1AA]">Sector</td>
                    {candidates.map((c) => {
                      const ev = ranking.evaluations[c.ticker];
                      const hasConflict = Boolean(ev?.conflictingOpenTickers?.length);
                      return (
                        <td key={c.ticker} className="px-3 py-2">
                          <div className="truncate text-[#D4D4D8]">{c.sector || '—'}</div>
                          {hasConflict && (
                            <div className="text-[9.5px] text-[#E5B84B]">
                              Matches open: {ev.conflictingOpenTickers.join(', ')}
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>

                  {/* Market Cap */}
                  <tr>
                    <td className="px-3.5 py-2 text-[#A1A1AA]">Market Cap (≥ $600M)</td>
                    {candidates.map((c) => {
                      const pass = (c.marketCapM ?? 0) >= 600;
                      return (
                        <td key={c.ticker} className="px-3 py-2">
                          <span className={pass ? 'text-[#30D158]' : 'text-[#E5B84B]'}>
                            {formatMcap(c.marketCapM)}
                          </span>
                        </td>
                      );
                    })}
                  </tr>

                  {/* 1Y Beta */}
                  <tr>
                    <td className="px-3.5 py-2 text-[#A1A1AA]">1Y Beta (&gt; 1.1)</td>
                    {candidates.map((c) => {
                      const b = c.beta1y;
                      const pass = b !== null && b > 1.1;
                      return (
                        <td key={c.ticker} className="px-3 py-2">
                          <span className={pass ? 'text-[#30D158]' : 'text-[#E5B84B]'}>
                            {b !== null ? b.toFixed(2) : '—'}
                          </span>
                        </td>
                      );
                    })}
                  </tr>

                  {/* Analyst Rating */}
                  <tr>
                    <td className="px-3.5 py-2 text-[#A1A1AA]">Analyst Rating</td>
                    {candidates.map((c) => {
                      const strong = c.analystRating === 'Strong Buy';
                      return (
                        <td key={c.ticker} className="px-3 py-2">
                          <span className={strong ? 'text-[#30D158]' : 'text-[#E5B84B]'}>
                            {c.analystRating || '—'}
                          </span>
                        </td>
                      );
                    })}
                  </tr>

                  {/* RSI 14 */}
                  <tr>
                    <td className="px-3.5 py-2 text-[#A1A1AA]">RSI(14) (≤ 45)</td>
                    {candidates.map((c) => {
                      const rsi = c.rsi14;
                      const pass = rsi !== null && rsi <= 45;
                      return (
                        <td key={c.ticker} className="px-3 py-2">
                          <span className={pass ? 'text-[#30D158]' : 'text-[#E5B84B]'}>
                            {rsi !== null ? rsi.toFixed(1) : '—'}
                          </span>
                        </td>
                      );
                    })}
                  </tr>

                  {/* Below 3-EMAs */}
                  <tr>
                    <td className="px-3.5 py-2 text-[#A1A1AA]">Below {'{10}/{21}/{50}'} EMAs</td>
                    {candidates.map((c) => (
                      <td
                        key={c.ticker}
                        className="px-3 py-2"
                        title={
                          c.ema10 && c.ema21 && c.ema50
                            ? `EMA10: ${c.ema10.toFixed(2)} · EMA21: ${c.ema21.toFixed(2)} · EMA50: ${c.ema50.toFixed(2)}`
                            : undefined
                        }
                      >
                        {c.ema10 === null ? (
                          <span className="text-[#636366]">—</span>
                        ) : c.below3Ema ? (
                          <span className="inline-flex items-center gap-1 text-[#30D158]">
                            <CheckCircle2 className="h-3 w-3" />
                            Below All 3
                          </span>
                        ) : (
                          <span className="text-[#E5B84B]">Above EMA</span>
                        )}
                      </td>
                    ))}
                  </tr>

                  {/* Gamma Exposure */}
                  <tr>
                    <td className="px-3.5 py-2 text-[#A1A1AA]">Gamma Exposure (GEX)</td>
                    {candidates.map((c) => {
                      const gex = c.gex;
                      if (!gex || !gex.available) {
                        return (
                          <td key={c.ticker} className="px-3 py-2 text-[#636366]">
                            No US options
                          </td>
                        );
                      }
                      const aboveFlip =
                        gex.gammaFlip !== null ? c.currentPrice >= gex.gammaFlip : null;
                      return (
                        <td key={c.ticker} className="px-3 py-2">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-0.2 text-[9.5px] font-semibold ${
                                gex.regime === 'POSITIVE'
                                  ? 'bg-[#30D158]/15 text-[#30D158]'
                                  : 'bg-[#FF453A]/15 text-[#FF6961]'
                              }`}
                            >
                              {gex.regime === 'POSITIVE' ? '+GEX' : '−GEX'}
                            </span>
                            {aboveFlip !== null && (
                              <span className="text-[10px] text-[#A1A1AA]">
                                {aboveFlip ? 'Above Flip' : 'Below Flip'}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-[9.5px] text-[#8E8E93]">
                            PW {gex.putWall !== null ? `$${gex.putWall}` : '—'} · CW{' '}
                            {gex.callWall !== null ? `$${gex.callWall}` : '—'}
                          </div>
                        </td>
                      );
                    })}
                  </tr>

                  {/* Interactive Row: Below VRVP POC */}
                  <tr className="bg-white/[0.015]">
                    <td className="px-3.5 py-2 text-[#D4D4D8]">
                      Below VRVP POC <span className="text-[9.5px] text-[#636366]">(click)</span>
                    </td>
                    {candidates.map((c) => {
                      const manual = manualChecklists[c.ticker] || DEFAULT_MANUAL_CHECKLIST;
                      return (
                        <td key={c.ticker} className="px-3 py-2">
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateManual(c.ticker, {
                                below_vrvp_poc: !manual.below_vrvp_poc,
                              })
                            }
                            className={`rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                              manual.below_vrvp_poc
                                ? 'border-[#30D158]/40 bg-[#30D158]/15 text-[#30D158]'
                                : 'border-[#E5B84B]/35 bg-[#E5B84B]/10 text-[#E5B84B]'
                            }`}
                          >
                            {manual.below_vrvp_poc ? 'Below POC ✓' : 'Above POC'}
                          </button>
                        </td>
                      );
                    })}
                  </tr>

                  {/* Interactive Row: +5% Bounce */}
                  <tr className="bg-white/[0.015]">
                    <td className="px-3.5 py-2 text-[#D4D4D8]">
                      +5% Reversal Bounce <span className="text-[9.5px] text-[#636366]">(click)</span>
                    </td>
                    {candidates.map((c) => {
                      const manual = manualChecklists[c.ticker] || DEFAULT_MANUAL_CHECKLIST;
                      return (
                        <td key={c.ticker} className="px-3 py-2">
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateManual(c.ticker, {
                                bounce_5pct_confirmed: !manual.bounce_5pct_confirmed,
                              })
                            }
                            className={`rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                              manual.bounce_5pct_confirmed
                                ? 'border-[#30D158]/40 bg-[#30D158]/15 text-[#30D158]'
                                : 'border-[#FF453A]/40 bg-[#FF453A]/15 text-[#FF6961]'
                            }`}
                          >
                            {manual.bounce_5pct_confirmed ? 'Confirmed ✓' : 'Not Yet ✕'}
                          </button>
                        </td>
                      );
                    })}
                  </tr>

                  {/* Interactive Row: Market Structure */}
                  <tr className="bg-white/[0.015]">
                    <td className="px-3.5 py-2 text-[#D4D4D8]">
                      Market Structure <span className="text-[9.5px] text-[#636366]">(click)</span>
                    </td>
                    {candidates.map((c) => {
                      const manual = manualChecklists[c.ticker] || DEFAULT_MANUAL_CHECKLIST;
                      const st = manual.market_structure;
                      const cls =
                        st === 'BULLISH_ACCUM'
                          ? 'border-[#30D158]/40 bg-[#30D158]/15 text-[#30D158]'
                          : st === 'NEUTRAL'
                          ? 'border-[#E5B84B]/35 bg-[#E5B84B]/10 text-[#E5B84B]'
                          : 'border-[#FF453A]/45 bg-[#FF453A]/15 text-[#FF6961]';
                      const label =
                        st === 'BULLISH_ACCUM'
                          ? 'Bullish Accum'
                          : st === 'NEUTRAL'
                          ? 'Neutral'
                          : 'Bearish (Avoid)';
                      return (
                        <td key={c.ticker} className="px-3 py-2">
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateManual(c.ticker, {
                                market_structure: cycleMarketStructure(st),
                              })
                            }
                            className={`rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${cls}`}
                          >
                            {label}
                          </button>
                        </td>
                      );
                    })}
                  </tr>

                  {/* Interactive Row: DD Score */}
                  <tr className="bg-white/[0.015]">
                    <td className="px-3.5 py-2 text-[#D4D4D8]">DD Score (1–10)</td>
                    {candidates.map((c) => {
                      const manual = manualChecklists[c.ticker] || DEFAULT_MANUAL_CHECKLIST;
                      return (
                        <td key={c.ticker} className="px-3 py-2">
                          <div className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-black/35 px-1.5 py-0.5">
                            <button
                              type="button"
                              disabled={manual.dd_score <= 1}
                              onClick={() =>
                                onUpdateManual(c.ticker, {
                                  dd_score: Math.max(1, manual.dd_score - 1),
                                })
                              }
                              className="rounded p-0.5 text-[#A1A1AA] hover:bg-white/10 hover:text-white disabled:opacity-35"
                              aria-label={`Decrease DD score for ${c.ticker}`}
                            >
                              <Minus className="h-2.5 w-2.5" />
                            </button>
                            <strong
                              className={`min-w-[20px] text-center text-[11px] ${
                                manual.dd_score >= 6 ? 'text-[#30D158]' : 'text-[#E5B84B]'
                              }`}
                            >
                              {manual.dd_score}
                            </strong>
                            <button
                              type="button"
                              disabled={manual.dd_score >= 10}
                              onClick={() =>
                                onUpdateManual(c.ticker, {
                                  dd_score: Math.min(10, manual.dd_score + 1),
                                })
                              }
                              className="rounded p-0.5 text-[#A1A1AA] hover:bg-white/10 hover:text-white disabled:opacity-35"
                              aria-label={`Increase DD score for ${c.ticker}`}
                            >
                              <Plus className="h-2.5 w-2.5" />
                            </button>
                          </div>
                        </td>
                      );
                    })}
                  </tr>

                  {/* Quick Log Row */}
                  <tr>
                    <td className="px-3.5 py-2.5 text-[#8E8E93]">Action</td>
                    {candidates.map((c) => {
                      const manual = manualChecklists[c.ticker] || DEFAULT_MANUAL_CHECKLIST;
                      const alloc = allocationByTicker.get(c.ticker);
                      const ev = ranking.evaluations[c.ticker];
                      return (
                        <td key={c.ticker} className="px-3 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                onPickToLog(c, manual, {
                                  isPaper: false,
                                  recommendedNativeUsd: alloc?.nativeUsd ?? null,
                                  betaStopPct: alloc?.stopPct ?? ev?.betaStopPct,
                                })
                              }
                              className="btn-pro-ghost px-2 py-1 text-[10.5px]"
                            >
                              Log Real
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onPickToLog(c, manual, {
                                  isPaper: true,
                                  recommendedNativeUsd: alloc?.nativeUsd ?? null,
                                  betaStopPct: alloc?.stopPct ?? ev?.betaStopPct,
                                })
                              }
                              className="rounded-md border border-white/10 px-2 py-1 text-[10px] text-[#A1A1AA] hover:border-white/25 hover:text-[#F5F5F7]"
                            >
                              Paper
                            </button>
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* 3. Pairwise Return Correlation Matrix (Candidates + Open Real Trades) */}
          {matrixTickers.length >= 2 && activeMatrix && (
            <section className="glass-subcard overflow-hidden rounded-xl">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] px-4 py-2.5">
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
                    Return Correlation Matrix — How Closely They Move Together
                  </h3>
                  <p className="text-[10.5px] text-[#8E8E93]">
                    Daily return Pearson correlation (r from −1.00 to +1.00) · Includes active open
                    real trades
                  </p>
                </div>

                {/* Instant 5D | 1M | 3M | 6M | 1Y Lookback Switch */}
                <div
                  className="inline-flex rounded-lg border border-white/10 bg-black/30 p-0.5 text-[10.5px]"
                  role="group"
                  aria-label="Correlation lookback window"
                >
                  {CORRELATION_WINDOW_DEFS.map((win) => (
                    <button
                      key={win.id}
                      type="button"
                      onClick={() =>
                        onUpdatePreferences({
                          correlationWindow: win.id as CorrelationWindowId,
                        })
                      }
                      className={`rounded-md px-2 py-0.5 font-medium transition-colors ${
                        preferences.correlationWindow === win.id
                          ? 'bg-white/[0.14] text-[#F5F5F7]'
                          : 'text-[#8E8E93] hover:text-[#D4D4D8]'
                      }`}
                    >
                      {win.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="overflow-x-auto p-3.5">
                <table className="w-full border-separate border-spacing-1 text-center text-[11px] tabular-nums">
                  <thead>
                    <tr>
                      <th className="w-28 px-2 py-1 text-left text-[10px] font-medium text-[#8E8E93]">
                        Ticker
                      </th>
                      {matrixTickers.map((t) => (
                        <th
                          key={t}
                          className="min-w-[66px] px-1.5 py-1 text-[10.5px] font-semibold text-[#F5F5F7]"
                        >
                          <div>{t}</div>
                          {activeTickerSet.has(t) && (
                            <span className="text-[8.5px] font-medium text-[#64D2FF]">Open</span>
                          )}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {matrixTickers.map((rowT) => (
                      <tr key={rowT}>
                        <td className="px-2 py-1 text-left font-semibold text-[#F5F5F7]">
                          <span>{rowT}</span>
                          {activeTickerSet.has(rowT) && (
                            <span className="ml-1.5 rounded bg-[#64D2FF]/15 px-1 py-0.2 text-[8.5px] font-medium text-[#64D2FF]">
                              Open
                            </span>
                          )}
                        </td>
                        {matrixTickers.map((colT) => {
                          const cell = activeMatrix.cells?.[rowT]?.[colT];
                          const isDiag = rowT === colT;
                          const r = cell?.r ?? null;
                          const style = getCorrelationCellStyle(r, isDiag);
                          return (
                            <td
                              key={`${rowT}-${colT}`}
                              style={{
                                backgroundColor: style.bg,
                                borderColor: style.border,
                              }}
                              title={
                                isDiag
                                  ? `${rowT} (${cell?.overlapDays ?? 0} return days)`
                                  : r !== null
                                  ? `${rowT} vs ${colT}: r = ${r >= 0 ? '+' : ''}${r.toFixed(
                                      2
                                    )} over ${cell?.overlapDays ?? 0} sessions — ${style.desc}`
                                  : `${rowT} vs ${colT}: insufficient overlapping data (${
                                      cell?.overlapDays ?? 0
                                    } days)`
                              }
                              className={`rounded-md border px-2 py-1.5 font-semibold ${style.textClass}`}
                            >
                              {isDiag
                                ? '1.00'
                                : r !== null
                                ? `${r >= 0 ? '+' : ''}${r.toFixed(2)}`
                                : '—'}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>

                {/* Legend */}
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#8E8E93]">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-sm bg-[#64D2FF]/70" />
                      <span>&lt; −0.25 Inverse</span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-sm bg-[#30D158]/70" />
                      <span>−0.25 to +0.34 Independent</span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-sm bg-[#E5B84B]/70" />
                      <span>+0.35 to +0.64 Moderate</span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-sm bg-[#FF453A]/70" />
                      <span>≥ +0.65 Moves Together</span>
                    </span>
                  </div>
                  <span>Window: {preferences.correlationWindow.toUpperCase()} daily returns</span>
                </div>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
