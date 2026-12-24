import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, LayoutGrid, RefreshCw } from 'lucide-react';
import {
  getItemReturnForTimeframe,
  matchSectorToSpdr,
  summarizeSectorRotation,
} from '../../../shared/sectorRotation.js';
import { api } from '../lib/api';
import type {
  SectorRotationResponse,
  SectorRotationTile,
  SectorRotationTimeframe,
} from '../types/trading';

interface SectorRotationCardProps {
  sector?: string;
}

const TIMEFRAME_OPTIONS: Array<{ id: SectorRotationTimeframe; label: string; scaleMax: number }> = [
  { id: '1d', label: '1D', scaleMax: 2.2 },
  { id: '5d', label: '5D', scaleMax: 4.5 },
  { id: '1m', label: '1M', scaleMax: 9.0 },
];

function formatSignedPct(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  return `${val >= 0 ? '+' : ''}${val.toFixed(2)}%`;
}

function formatCompactPct(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  const decimals = Math.abs(val) >= 10 ? 1 : 2;
  return `${val >= 0 ? '+' : ''}${val.toFixed(decimals)}%`;
}

function getHeatStyle(pct: number | null, scaleMax: number): { backgroundColor: string; borderColor: string } {
  if (pct === null || !Number.isFinite(pct) || Math.abs(pct) < 0.05) {
    return {
      backgroundColor: 'rgba(142, 142, 147, 0.08)',
      borderColor: 'rgba(142, 142, 147, 0.18)',
    };
  }
  const intensity = Math.min(1, Math.abs(pct) / scaleMax);
  const bgAlpha = (0.09 + intensity * 0.24).toFixed(3);
  const borderAlpha = (0.24 + intensity * 0.36).toFixed(3);
  if (pct > 0) {
    return {
      backgroundColor: `rgba(48, 209, 88, ${bgAlpha})`,
      borderColor: `rgba(48, 209, 88, ${borderAlpha})`,
    };
  }
  return {
    backgroundColor: `rgba(255, 69, 58, ${bgAlpha})`,
    borderColor: `rgba(255, 69, 58, ${borderAlpha})`,
  };
}

let cachedSectorRotation: { ts: number; data: SectorRotationResponse } | null = null;
const CLIENT_SECTOR_CACHE_MS = 2 * 60 * 1000;

export function SectorRotationCard({ sector }: SectorRotationCardProps) {
  const [data, setData] = useState<SectorRotationResponse | null>(() =>
    cachedSectorRotation && Date.now() - cachedSectorRotation.ts < CLIENT_SECTOR_CACHE_MS
      ? cachedSectorRotation.data
      : null
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timeframe, setTimeframe] = useState<SectorRotationTimeframe>('1d');
  const [hoveredTile, setHoveredTile] = useState<SectorRotationTile | null>(null);
  const requestIdRef = useRef(0);

  const loadSectors = useCallback(async (refresh = false) => {
    if (
      !refresh &&
      cachedSectorRotation &&
      Date.now() - cachedSectorRotation.ts < CLIENT_SECTOR_CACHE_MS
    ) {
      setData(cachedSectorRotation.data);
      return;
    }
    const reqId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await api.getSectorRotation({ refresh });
      cachedSectorRotation = { ts: Date.now(), data: res };
      if (requestIdRef.current === reqId) {
        setData(res);
      }
    } catch (err) {
      if (requestIdRef.current === reqId) {
        setError(err instanceof Error ? err.message : 'Unable to load sector rotation');
      }
    } finally {
      if (requestIdRef.current === reqId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadSectors(false);
  }, [loadSectors]);

  const matchedSpdr = useMemo(() => matchSectorToSpdr(sector), [sector]);

  const activeScaleMax = useMemo(
    () => TIMEFRAME_OPTIONS.find((t) => t.id === timeframe)?.scaleMax ?? 2.2,
    [timeframe]
  );

  const summary = useMemo(() => {
    if (!data) return null;
    return summarizeSectorRotation(data.riskOn, data.riskOff, timeframe);
  }, [data, timeframe]);

  const matchedTile = useMemo(() => {
    if (!data || !matchedSpdr) return null;
    return (
      data.riskOn.find((t) => t.ticker === matchedSpdr) ||
      data.riskOff.find((t) => t.ticker === matchedSpdr) ||
      null
    );
  }, [data, matchedSpdr]);

  const renderTile = (tile: SectorRotationTile, isBenchmark = false) => {
    const pct = getItemReturnForTimeframe(tile, timeframe);
    const heatStyle = getHeatStyle(pct, activeScaleMax);
    const isMatched = !isBenchmark && matchedSpdr === tile.ticker;
    const pctColor =
      pct === null || Math.abs(pct) < 0.05
        ? 'text-[#A1A1AA]'
        : pct > 0
        ? 'text-[#30D158]'
        : 'text-[#FF6961]';

    return (
      <div
        key={tile.ticker}
        tabIndex={0}
        onMouseEnter={() => setHoveredTile(tile)}
        onFocus={() => setHoveredTile(tile)}
        onBlur={() => setHoveredTile((prev) => (prev?.ticker === tile.ticker ? null : prev))}
        style={heatStyle}
        title={`${tile.ticker} — ${tile.name} (${tile.rotationType}) | 1D: ${formatSignedPct(
          tile.change1dPct
        )}, 5D: ${formatSignedPct(tile.change5dPct)}, 1M: ${formatSignedPct(tile.change1mPct)}`}
        className={`relative flex cursor-default flex-col items-center justify-center rounded-md border px-1 text-center tabular-nums transition-[filter,box-shadow] hover:brightness-110 focus:outline-none ${
          isBenchmark ? 'h-[44px]' : 'h-[48px]'
        } ${
          isMatched
            ? 'ring-2 ring-[#64D2FF] shadow-[0_0_12px_rgba(100,210,255,0.28)]'
            : ''
        }`}
      >
        {isMatched && (
          <span
            className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[#64D2FF]"
            aria-label="Matches trade sector"
          />
        )}
        <div className="text-[11px] font-bold leading-tight tracking-tight text-[#F5F5F7]">
          {tile.ticker}
        </div>
        <div className={`text-[10px] font-semibold leading-tight ${pctColor}`}>
          {formatCompactPct(pct)}
        </div>
        <div className="max-w-full truncate text-[8.5px] leading-tight text-[#8E8E93]">
          {tile.shortName}
        </div>
      </div>
    );
  };

  return (
    <div className="glass-subcard space-y-2.5 rounded-lg p-3.5">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <LayoutGrid className="h-3.5 w-3.5 shrink-0 text-[#A1A1AA]" />
          <h4 className="truncate text-[11px] font-semibold uppercase tracking-wider text-[#8E8E93]">
            Sector Rotation
          </h4>
          {summary && (
            <span
              className={`shrink-0 rounded border px-1.5 py-0.5 text-[9px] font-semibold ${
                summary.regime === 'RISK_ON'
                  ? 'border-[#30D158]/35 bg-[#30D158]/15 text-[#30D158]'
                  : summary.regime === 'RISK_OFF'
                  ? 'border-[#FF453A]/35 bg-[#FF453A]/15 text-[#FF6961]'
                  : 'border-white/10 bg-white/[0.05] text-[#A1A1AA]'
              }`}
              title={`Risk-On avg (${formatSignedPct(summary.riskOnAvg)}) vs Risk-Off avg (${formatSignedPct(
                summary.riskOffAvg
              )})`}
            >
              {summary.regime === 'RISK_ON'
                ? 'Risk-On'
                : summary.regime === 'RISK_OFF'
                ? 'Defensive'
                : 'Mixed'}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <div
            className="inline-flex rounded-md border border-white/[0.1] bg-black/30 p-0.5 text-[10px]"
            role="group"
            aria-label="Sector rotation timeframe"
          >
            {TIMEFRAME_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setTimeframe(opt.id)}
                className={`rounded px-1.5 py-0.5 font-medium transition-colors ${
                  timeframe === opt.id
                    ? 'bg-white/[0.14] text-[#F5F5F7]'
                    : 'text-[#8E8E93] hover:text-[#D4D4D8]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void loadSectors(true)}
            disabled={loading}
            title="Refresh sector rotation heatmap"
            className="rounded-md border border-white/10 bg-white/[0.04] p-1 text-[#A1A1AA] transition-colors hover:border-white/20 hover:text-[#F5F5F7] disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Loading skeleton */}
      {loading && !data && (
        <div className="space-y-2 py-1">
          <div className="grid grid-cols-3 gap-1.5">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-[44px] animate-pulse rounded-md bg-white/[0.05]" />
            ))}
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {[0, 1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="h-[48px] animate-pulse rounded-md bg-white/[0.05]" />
            ))}
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-[48px] animate-pulse rounded-md bg-white/[0.05]" />
            ))}
          </div>
        </div>
      )}

      {/* Error state */}
      {error && !loading && !data && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-[#FF453A]/30 bg-[#FF453A]/[0.08] px-3 py-2 text-[11px] text-[#FF6961]">
          <span className="flex items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="line-clamp-2">{error}</span>
          </span>
          <button
            type="button"
            onClick={() => void loadSectors(true)}
            className="shrink-0 rounded border border-[#FF453A]/40 px-2 py-0.5 text-[10px] font-medium hover:bg-[#FF453A]/15"
          >
            Retry
          </button>
        </div>
      )}

      {/* Heatmap grids */}
      {data && (
        <div
          className={`space-y-2.5 ${loading ? 'opacity-60' : ''}`}
          onMouseLeave={() => setHoveredTile(null)}
        >
          {/* Broad Benchmarks Row */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[9px] font-medium uppercase tracking-wide text-[#8E8E93]">
              <span>Benchmarks · Large / Tech / Small</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {data.benchmarks.map((tile) => renderTile(tile, true))}
            </div>
          </div>

          {/* Risk-On (Growth / Cyclical) — 7 uniform squares */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[9px] font-medium uppercase tracking-wide tabular-nums">
              <span className="text-[#8E8E93]">Risk-On · Growth / Cyclical (7)</span>
              {summary?.riskOnAvg !== null && summary && (
                <span
                  className={
                    summary.riskOnAvg >= 0 ? 'font-semibold text-[#30D158]' : 'font-semibold text-[#FF6961]'
                  }
                >
                  avg {formatSignedPct(summary.riskOnAvg)}
                </span>
              )}
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {data.riskOn.map((tile) => renderTile(tile, false))}
            </div>
          </div>

          {/* Risk-Off (Defensive) — 4 uniform squares */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[9px] font-medium uppercase tracking-wide tabular-nums">
              <span className="text-[#8E8E93]">Risk-Off · Defensive (4)</span>
              {summary?.riskOffAvg !== null && summary && (
                <span
                  className={
                    summary.riskOffAvg >= 0 ? 'font-semibold text-[#30D158]' : 'font-semibold text-[#FF6961]'
                  }
                >
                  avg {formatSignedPct(summary.riskOffAvg)}
                </span>
              )}
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {data.riskOff.map((tile) => renderTile(tile, false))}
            </div>
          </div>

          {/* Fixed-height Hover Detail / Rotation Summary Slot (zero layout shift) */}
          <div className="space-y-1">
            <div className="flex h-[46px] flex-col justify-center overflow-hidden rounded-md border border-white/[0.07] bg-black/30 px-2.5 py-1 text-[10px] tabular-nums">
              {hoveredTile ? (
                <>
                  <div className="flex items-center justify-between gap-2 leading-tight">
                    <span className="truncate font-semibold text-[#F5F5F7]">
                      {hoveredTile.ticker} · {hoveredTile.name}
                    </span>
                    {hoveredTile.price !== null && (
                      <span className="shrink-0 text-[#A1A1AA]">${hoveredTile.price.toFixed(2)}</span>
                    )}
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-1.5 truncate text-[9px] leading-tight text-[#8E8E93]">
                    <span className="truncate">{hoveredTile.rotationType}</span>
                    <span className="shrink-0">
                      1D <strong className="text-[#D4D4D8]">{formatSignedPct(hoveredTile.change1dPct)}</strong> · 5D{' '}
                      <strong className="text-[#D4D4D8]">{formatSignedPct(hoveredTile.change5dPct)}</strong> · 1M{' '}
                      <strong className="text-[#D4D4D8]">{formatSignedPct(hoveredTile.change1mPct)}</strong>
                    </span>
                  </div>
                </>
              ) : summary ? (
                <p className="line-clamp-2 leading-snug text-[#D4D4D8]">
                  {summary.regime === 'RISK_ON'
                    ? `Risk-On leading (${formatSignedPct(summary.spread)} spread): capital rotating into Growth & Cyclicals.`
                    : summary.regime === 'RISK_OFF'
                    ? `Defensive rotation (${formatSignedPct(summary.spread)} spread): Defensives leading — stay selective on high-beta swings.`
                    : `Balanced rotation (${formatSignedPct(summary.spread)} spread): no strong Risk-On vs. Defensive divergence.`}
                </p>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-2 text-[9px] tabular-nums text-[#636366]">
              {matchedTile ? (
                <span className="flex items-center gap-1 text-[#64D2FF]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#64D2FF]" />
                  <span>
                    Trade sector: {matchedTile.ticker} (
                    {formatSignedPct(getItemReturnForTimeframe(matchedTile, timeframe))})
                  </span>
                </span>
              ) : (
                <span>Hover a tile for 1D / 5D / 1M &amp; sector info</span>
              )}
              <span>11 SPDRs · Yahoo</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
