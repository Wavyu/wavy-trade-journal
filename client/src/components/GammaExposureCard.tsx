import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Activity, AlertCircle, RefreshCw, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { api } from '../lib/api';
import type { GammaExposureResponse, GammaStrikeRow } from '../types/trading';

interface GammaExposureCardProps {
  ticker: string;
  autoLoadTicker: string;
}

type GexChartMode = 'split' | 'net';

interface XDomain {
  min: number;
  max: number;
}

interface TopLabelMarker {
  id: string;
  price: number;
  x: number;
  label: string;
  shortLabel: string;
  color: string;
  priority: number;
  row: 0 | 1;
  textX: number;
  anchor: 'start' | 'middle' | 'end';
}

const CHART_HEIGHT = 244;
const MARGIN = { top: 30, right: 10, bottom: 26, left: 54 };

const TOOLTIP_STYLE: React.CSSProperties = {
  backgroundColor: 'var(--tooltip-bg)',
  border: '1px solid var(--tooltip-border)',
  borderRadius: '10px',
  fontSize: '11px',
  color: 'var(--tooltip-text)',
  boxShadow: 'var(--tooltip-shadow)',
};

function formatCompactGex(value: number, signed = true): string {
  if (!Number.isFinite(value)) return '$0';
  const abs = Math.abs(value);
  const prefix = value < 0 ? '-$' : signed && value > 0 ? '+$' : '$';
  if (abs >= 1_000_000_000) return `${prefix}${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${prefix}${(abs / 1_000_000).toFixed(abs >= 100_000_000 ? 1 : 2)}M`;
  if (abs >= 1_000) return `${prefix}${(abs / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}K`;
  return `${prefix}${Math.round(abs)}`;
}

function formatAxisDollarGex(value: number): string {
  if (!Number.isFinite(value) || Math.abs(value) < 1e-6) return '$0';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-$' : '+$';
  if (abs >= 1_000_000_000) return `${sign}${(abs / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) {
    const m = abs / 1_000_000;
    return `${sign}${m >= 10 ? m.toFixed(0) : m.toFixed(1)}M`;
  }
  if (abs >= 1_000) return `${sign}${Math.round(abs / 1_000)}K`;
  return `${sign}${Math.round(abs)}`;
}

function formatCompactCount(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '0';
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2).replace(/\.00$/, '')}M`;
  if (abs >= 1_000) {
    const k = value / 1_000;
    return `${k >= 10 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, '')}K`;
  }
  return Math.round(value).toLocaleString();
}

function formatPriceLabel(price: number): string {
  if (!Number.isFinite(price)) return '—';
  if (Math.abs(price - Math.round(price)) < 1e-4) return `$${Math.round(price)}`;
  return `$${price.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')}`;
}

function formatPctFromSpot(level: number | null, spot: number): string | null {
  if (level === null || !Number.isFinite(level) || !Number.isFinite(spot) || spot <= 0) return null;
  const pct = ((level - spot) / spot) * 100;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

function formatShortExpiry(isoDate: string): string {
  const parts = String(isoDate || '').split('-');
  if (parts.length !== 3) return isoDate;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const m = Number(parts[1]) - 1;
  const d = Number(parts[2]);
  const y = parts[0].slice(2);
  if (m < 0 || m > 11 || !Number.isFinite(d)) return isoDate;
  return `${months[m]} ${d} '${y}`;
}

function niceCeil(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 1000;
  const exp = Math.floor(Math.log10(val));
  const pow = Math.pow(10, exp);
  const norm = val / pow;
  let nice = 10;
  if (norm <= 1) nice = 1;
  else if (norm <= 1.5) nice = 1.5;
  else if (norm <= 2) nice = 2;
  else if (norm <= 2.5) nice = 2.5;
  else if (norm <= 3) nice = 3;
  else if (norm <= 4) nice = 4;
  else if (norm <= 5) nice = 5;
  else if (norm <= 6) nice = 6;
  else if (norm <= 7.5) nice = 7.5;
  else if (norm <= 8) nice = 8;
  return nice * pow;
}

function computeNiceNumericTicks(min: number, max: number, approxCount: number): number[] {
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return [min];
  const rawStep = span / Math.max(2, approxCount);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  let step = 10 * mag;
  if (norm <= 1) step = 1 * mag;
  else if (norm <= 2) step = 2 * mag;
  else if (norm <= 2.5) step = 2.5 * mag;
  else if (norm <= 5) step = 5 * mag;

  const first = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  for (let v = first; v <= max + step * 1e-6; v += step) {
    ticks.push(Number(v.toFixed(4)));
    if (ticks.length > 20) break;
  }
  return ticks;
}

function computeInitialXDomain(data: GammaExposureResponse): XDomain {
  const strikes = data.strikes;
  if (!strikes.length) {
    const s = data.spotPrice > 0 ? data.spotPrice : 100;
    return { min: s * 0.9, max: s * 1.1 };
  }

  const dataMin = strikes[0].strike;
  const dataMax = strikes[strikes.length - 1].strike;
  const spot = data.spotPrice > 0 ? data.spotPrice : (dataMin + dataMax) / 2;

  // Focus tightly enough around Spot + Walls + Flip for dense, readable bars
  const anchors = [spot];
  if (data.putWall !== null && data.putWall >= spot * 0.65) anchors.push(data.putWall);
  if (data.callWall !== null && data.callWall <= spot * 1.35) anchors.push(data.callWall);
  if (data.gammaFlip !== null && data.gammaFlip >= spot * 0.7 && data.gammaFlip <= spot * 1.3) {
    anchors.push(data.gammaFlip);
  }

  const anchorMin = Math.min(...anchors);
  const anchorMax = Math.max(...anchors);
  const minHalfSpan = Math.max(spot * 0.09, (anchorMax - anchorMin) * 0.65);

  let lo = Math.min(anchorMin - minHalfSpan * 0.35, spot - minHalfSpan);
  let hi = Math.max(anchorMax + minHalfSpan * 0.35, spot + minHalfSpan);

  // Clamp to dataset boundaries with slight bar breathing room
  const avgStep = strikes.length > 1 ? (dataMax - dataMin) / (strikes.length - 1) : spot * 0.02;
  const pad = Math.max(avgStep, spot * 0.01);
  lo = Math.max(dataMin - pad, lo);
  hi = Math.min(dataMax + pad, hi);

  if (hi - lo < pad * 3) {
    lo = dataMin - pad;
    hi = dataMax + pad;
  }

  return { min: lo, max: hi };
}

export function GammaExposureCard({ ticker, autoLoadTicker }: GammaExposureCardProps) {
  const clipId = useId();
  const [data, setData] = useState<GammaExposureResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chartMode, setChartMode] = useState<GexChartMode>('split');
  const [selectedExpiration, setSelectedExpiration] = useState<number | null>(null);

  // TradingView-style adjustable axis state
  const [xDomain, setXDomain] = useState<XDomain | null>(null);
  const [yScaleMultiplier, setYScaleMultiplier] = useState<number>(1);
  const [hoveredStrike, setHoveredStrike] = useState<GammaStrikeRow | null>(null);
  const [hoverSvgX, setHoverSvgX] = useState<number | null>(null);
  const [tooltipBelow, setTooltipBelow] = useState<boolean>(false);
  const [dragMode, setDragMode] = useState<'none' | 'pan' | 'x-scale' | 'y-scale'>('none');

  const chartHostRef = useRef<HTMLDivElement>(null);
  const [chartWidth, setChartWidth] = useState<number>(340);
  const requestIdRef = useRef(0);
  const dragOriginRef = useRef<{
    clientX: number;
    clientY: number;
    xMin: number;
    xMax: number;
    yMult: number;
  } | null>(null);

  // Track responsive width cleanly
  useEffect(() => {
    const el = chartHostRef.current;
    if (!el) return;
    const updateWidth = () => {
      const w = el.clientWidth;
      if (w > 60) setChartWidth(w);
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, [data?.available]);

  const fetchGex = useCallback(
    async (targetTicker: string, expiration: number | null = null, refresh = false) => {
      const clean = targetTicker.trim().toUpperCase();
      if (!clean) {
        setData(null);
        setError(null);
        setLoading(false);
        return;
      }

      const reqId = ++requestIdRef.current;
      setLoading(true);
      setError(null);
      try {
        const res = await api.getGammaExposure(clean, { expiration, refresh });
        if (requestIdRef.current === reqId) {
          setData(res);
          setXDomain(null);
          setYScaleMultiplier(1);
          setHoveredStrike(null);
        }
      } catch (err) {
        if (requestIdRef.current === reqId) {
          setError(err instanceof Error ? err.message : 'Unable to load options GEX');
        }
      } finally {
        if (requestIdRef.current === reqId) {
          setLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    const clean = autoLoadTicker.trim().toUpperCase();
    setSelectedExpiration(null);
    if (!clean) {
      setData(null);
      setError(null);
      setXDomain(null);
      setYScaleMultiplier(1);
      return;
    }
    void fetchGex(clean, null, false);
  }, [autoLoadTicker, fetchGex]);

  const activeTicker = (data?.ticker || autoLoadTicker || ticker).trim().toUpperCase();

  const handleExpirationChange = (rawVal: string) => {
    const nextExp = rawVal ? Number(rawVal) : null;
    setSelectedExpiration(nextExp);
    if (activeTicker) {
      void fetchGex(activeTicker, nextExp, false);
    }
  };

  const handleRefresh = () => {
    const target = (ticker || autoLoadTicker).trim().toUpperCase();
    if (!target) return;
    void fetchGex(target, selectedExpiration, true);
  };

  // Full bounds & default domain
  const { fullXBounds, defaultXDomain } = useMemo(() => {
    if (!data?.available || !data.strikes.length) {
      return {
        fullXBounds: { min: 0, max: 100 },
        defaultXDomain: { min: 0, max: 100 },
      };
    }
    const strikes = data.strikes;
    const dataMin = strikes[0].strike;
    const dataMax = strikes[strikes.length - 1].strike;
    const avgStep = strikes.length > 1 ? (dataMax - dataMin) / (strikes.length - 1) : data.spotPrice * 0.02;
    const pad = Math.max(avgStep * 1.5, data.spotPrice * 0.015);
    return {
      fullXBounds: { min: Math.max(0.01, dataMin - pad), max: dataMax + pad },
      defaultXDomain: computeInitialXDomain(data),
    };
  }, [data]);

  const activeXDomain = xDomain ?? defaultXDomain;
  const isCustomView = xDomain !== null || Math.abs(yScaleMultiplier - 1) > 0.01;

  const plotLeft = MARGIN.left;
  const plotRight = Math.max(plotLeft + 40, chartWidth - MARGIN.right);
  const plotWidth = plotRight - plotLeft;
  const plotTop = MARGIN.top;
  const plotBottom = CHART_HEIGHT - MARGIN.bottom;
  const plotHeight = plotBottom - plotTop;

  const clampXDomain = useCallback(
    (min: number, max: number): XDomain => {
      const fullSpan = Math.max(1, fullXBounds.max - fullXBounds.min);
      const minSpan = Math.max(fullSpan * 0.08, (data?.spotPrice || 100) * 0.03);
      const maxSpan = fullSpan * 1.15;
      let span = max - min;
      const center = (min + max) / 2;
      if (span < minSpan) span = minSpan;
      if (span > maxSpan) span = maxSpan;

      let nextMin = center - span / 2;
      let nextMax = center + span / 2;
      const slack = span * 0.12;
      if (nextMin < fullXBounds.min - slack) {
        nextMin = fullXBounds.min - slack;
        nextMax = nextMin + span;
      }
      if (nextMax > fullXBounds.max + slack) {
        nextMax = fullXBounds.max + slack;
        nextMin = nextMax - span;
      }
      return { min: Math.max(0.01, nextMin), max: nextMax };
    },
    [fullXBounds, data?.spotPrice]
  );

  // Visible strikes & auto Y domain
  const { visibleStrikes, yMaxAbs, yTicks, xTicks } = useMemo(() => {
    if (!data?.available || !data.strikes.length) {
      return {
        visibleStrikes: [] as GammaStrikeRow[],
        yMaxAbs: 1000,
        yTicks: [-1000, 0, 1000],
        xTicks: [] as number[],
      };
    }

    const span = activeXDomain.max - activeXDomain.min;
    const buffer = span * 0.06;
    const visible = data.strikes.filter(
      (s) => s.strike >= activeXDomain.min - buffer && s.strike <= activeXDomain.max + buffer
    );

    let maxAbs = 0;
    const pool = visible.length > 0 ? visible : data.strikes;
    for (const s of pool) {
      if (chartMode === 'split') {
        maxAbs = Math.max(maxAbs, Math.abs(s.callGex), Math.abs(s.putGex));
      } else {
        maxAbs = Math.max(maxAbs, Math.abs(s.netGex));
      }
    }

    const baseCeil = niceCeil(Math.max(1000, maxAbs * 1.12));
    const scaledMax = Math.max(100, baseCeil * yScaleMultiplier);
    const half = scaledMax / 2;
    const ticksY = [-scaledMax, -half, 0, half, scaledMax];
    const approxXTicks = Math.max(4, Math.min(6, Math.floor(plotWidth / 58)));
    const ticksX = computeNiceNumericTicks(activeXDomain.min, activeXDomain.max, approxXTicks);

    return {
      visibleStrikes: visible,
      yMaxAbs: scaledMax,
      yTicks: ticksY,
      xTicks: ticksX,
    };
  }, [data, activeXDomain, chartMode, yScaleMultiplier, plotWidth]);

  const xScale = useCallback(
    (price: number) => {
      const span = activeXDomain.max - activeXDomain.min;
      if (span <= 0) return plotLeft + plotWidth / 2;
      return plotLeft + ((price - activeXDomain.min) / span) * plotWidth;
    },
    [activeXDomain, plotLeft, plotWidth]
  );

  const yScale = useCallback(
    (gexVal: number) => {
      const clamped = Math.max(-yMaxAbs * 1.35, Math.min(yMaxAbs * 1.35, gexVal));
      const ratio = (yMaxAbs - clamped) / (2 * yMaxAbs);
      return plotTop + ratio * plotHeight;
    },
    [yMaxAbs, plotTop, plotHeight]
  );

  const yZero = yScale(0);

  // Per-strike adaptive bar width based on nearest neighbor spacing so dense & sparse strikes both look crisp
  const barWidths = useMemo(() => {
    const map = new Map<number, number>();
    if (!data?.available || !data.strikes.length) return map;
    const all = data.strikes;
    const span = Math.max(0.01, activeXDomain.max - activeXDomain.min);
    const pxPerDollar = plotWidth / span;

    for (let i = 0; i < all.length; i += 1) {
      const leftGap = i > 0 ? all[i].strike - all[i - 1].strike : Infinity;
      const rightGap = i < all.length - 1 ? all[i + 1].strike - all[i].strike : Infinity;
      const minGap = Math.min(leftGap, rightGap);
      const effectiveGap = Number.isFinite(minGap) && minGap > 0 ? minGap : span / 15;
      const pxWidth = Math.max(2.5, Math.min(13, effectiveGap * pxPerDollar * 0.66));
      map.set(all[i].strike, pxWidth);
    }
    return map;
  }, [data, activeXDomain, plotWidth]);

  // Separate true-position top markers (Put Wall, Flip, Spot, Call Wall) with pixel collision staggering
  const topMarkers = useMemo<TopLabelMarker[]>(() => {
    if (!data?.available) return [];

    type Candidate = {
      id: string;
      price: number;
      label: string;
      shortLabel: string;
      color: string;
      priority: number;
    };

    const candidates: Candidate[] = [];
    if (data.putWall !== null) {
      candidates.push({
        id: 'put-wall',
        price: data.putWall,
        label: 'Put Wall',
        shortLabel: 'PW',
        color: '#FF6961',
        priority: 2,
      });
    }
    if (data.gammaFlip !== null) {
      candidates.push({
        id: 'gamma-flip',
        price: data.gammaFlip,
        label: 'Flip',
        shortLabel: 'Flip',
        color: '#E5B84B',
        priority: 3,
      });
    }
    if (data.spotPrice > 0) {
      candidates.push({
        id: 'spot',
        price: data.spotPrice,
        label: 'Spot',
        shortLabel: 'Spot',
        color: '#64D2FF',
        priority: 4,
      });
    }
    if (data.callWall !== null) {
      candidates.push({
        id: 'call-wall',
        price: data.callWall,
        label: 'Call Wall',
        shortLabel: 'CW',
        color: '#30D158',
        priority: 2,
      });
    }

    const inView = candidates
      .map((c) => ({ ...c, x: xScale(c.price) }))
      .filter((c) => c.x >= plotLeft - 2 && c.x <= plotRight + 2)
      .sort((a, b) => a.x - b.x);

    // Place labels into 2 clean top rows using actual estimated pixel bounds
    const occupied: [Array<[number, number]>, Array<[number, number]>] = [[], []];
    const result: TopLabelMarker[] = [];

    const overlapsRow = (rowIdx: 0 | 1, left: number, right: number) =>
      occupied[rowIdx].some(([l, r]) => !(right + 5 < l || left - 5 > r));

    for (const c of inView) {
      let displayLabel = c.label;
      let estW = displayLabel.length * 5.6 + 4;
      let textX = c.x;
      let anchor: 'start' | 'middle' | 'end' = 'middle';
      let left = textX - estW / 2;
      let right = textX + estW / 2;

      if (left < plotLeft) {
        anchor = 'start';
        textX = Math.max(plotLeft, c.x - 2);
        left = textX;
        right = textX + estW;
      } else if (right > plotRight) {
        anchor = 'end';
        textX = Math.min(plotRight, c.x + 2);
        right = textX;
        left = textX - estW;
      }

      let row: 0 | 1 = 0;
      if (overlapsRow(0, left, right)) {
        if (!overlapsRow(1, left, right)) {
          row = 1;
        } else {
          // Crowded when zoomed far out: shorten label and pick cleaner row
          displayLabel = c.shortLabel;
          estW = displayLabel.length * 5.6 + 4;
          left = anchor === 'start' ? textX : anchor === 'end' ? textX - estW : textX - estW / 2;
          right = left + estW;

          if (!overlapsRow(0, left, right)) {
            row = 0;
          } else if (!overlapsRow(1, left, right)) {
            row = 1;
          } else {
            row = occupied[1].length <= occupied[0].length ? 1 : 0;
            const prevRight = occupied[row].reduce((m, [, r]) => Math.max(m, r), plotLeft);
            if (prevRight + 5 + estW <= plotRight) {
              anchor = 'start';
              textX = prevRight + 5;
              left = textX;
              right = textX + estW;
            }
          }
        }
      }

      occupied[row].push([left, right]);
      result.push({
        id: c.id,
        price: c.price,
        x: c.x,
        label: displayLabel,
        shortLabel: c.shortLabel,
        color: c.color,
        priority: c.priority,
        row,
        textX,
        anchor,
      });
    }

    return result;
  }, [data, xScale, plotLeft, plotRight]);

  // Global window pointer handlers for silky TradingView axis dragging
  useEffect(() => {
    if (dragMode === 'none') return;

    const handleMove = (e: PointerEvent) => {
      const origin = dragOriginRef.current;
      if (!origin) return;
      const dx = e.clientX - origin.clientX;
      const dy = e.clientY - origin.clientY;

      if (dragMode === 'pan') {
        const span = origin.xMax - origin.xMin;
        const deltaPrice = -(dx / Math.max(40, plotWidth)) * span;
        setXDomain(clampXDomain(origin.xMin + deltaPrice, origin.xMax + deltaPrice));
      } else if (dragMode === 'x-scale') {
        // TradingView X-axis feel: drag right = zoom in (stretch axis), drag left = zoom out
        const zoomFactor = Math.exp(-dx * 0.0085);
        const center = (origin.xMin + origin.xMax) / 2;
        const halfSpan = ((origin.xMax - origin.xMin) / 2) * zoomFactor;
        setXDomain(clampXDomain(center - halfSpan, center + halfSpan));
      } else if (dragMode === 'y-scale') {
        // TradingView Y-axis feel: drag up = stretch bars taller (smaller yMax), drag down = compress bars
        const factor = Math.exp(dy * 0.01);
        const nextMult = Math.max(0.15, Math.min(8, origin.yMult * factor));
        setYScaleMultiplier(Number(nextMult.toFixed(3)));
      }
    };

    const handleUp = () => {
      setDragMode('none');
      dragOriginRef.current = null;
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [dragMode, plotWidth, clampXDomain]);

  const startDrag = (mode: 'pan' | 'x-scale' | 'y-scale', e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragOriginRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      xMin: activeXDomain.min,
      xMax: activeXDomain.max,
      yMult: yScaleMultiplier,
    };
    setDragMode(mode);
  };

  const handleZoomButton = (factor: number) => {
    const center = (activeXDomain.min + activeXDomain.max) / 2;
    const halfSpan = ((activeXDomain.max - activeXDomain.min) / 2) * factor;
    setXDomain(clampXDomain(center - halfSpan, center + halfSpan));
  };

  const handleResetAxes = () => {
    setXDomain(null);
    setYScaleMultiplier(1);
  };

  const handlePlotMouseMove = (e: React.MouseEvent<SVGRectElement>) => {
    if (dragMode !== 'none' || !visibleStrikes.length) return;
    const svg = e.currentTarget.ownerSVGElement;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const mx = e.clientX - rect.left;

    let nearest: GammaStrikeRow | null = null;
    let bestDist = Infinity;
    for (const s of visibleStrikes) {
      const sx = xScale(s.strike);
      const d = Math.abs(sx - mx);
      if (d < bestDist) {
        bestDist = d;
        nearest = s;
      }
    }

    if (nearest && bestDist <= 28) {
      setHoveredStrike(nearest);
      setHoverSvgX(xScale(nearest.strike));
      setTooltipBelow(rect.top < 215);
    } else {
      setHoveredStrike(null);
      setHoverSvgX(null);
    }
  };

  const contextHint = useMemo(() => {
    if (!data?.available) return null;
    const pw = data.putWall !== null ? formatPriceLabel(data.putWall) : null;
    const cw = data.callWall !== null ? formatPriceLabel(data.callWall) : null;

    if (data.gammaFlip !== null) {
      if (data.spotPrice < data.gammaFlip) {
        return pw
          ? `Below Gamma Flip (−GEX) — volatility elevated, watch ${pw} Put Wall for support.`
          : 'Below Gamma Flip (−GEX) — negative dealer gamma can accelerate swings.';
      }
      if (pw && cw) {
        return `Above Gamma Flip (+GEX) — stabilizing between ${pw} support and ${cw} resistance.`;
      }
      return 'Above Gamma Flip (+GEX) — positive dealer gamma dampens swings.';
    }

    if (data.regime === 'NEGATIVE') {
      return pw
        ? `Net Negative GEX — elevated volatility; ${pw} Put Wall is key support.`
        : 'Net Negative GEX — elevated volatility regime.';
    }
    if (pw && cw) {
      return `Net Positive GEX — ${pw} Put Wall support, ${cw} Call Wall resistance.`;
    }
    return 'Net Positive GEX — mean-reverting dealer hedging regime.';
  }, [data]);

  const cleanInputTicker = ticker.trim().toUpperCase();
  const isStaleTicker = Boolean(
    cleanInputTicker && data && data.ticker !== cleanInputTicker && !loading
  );

  // Spot pill position on X-axis (TradingView current-price pill)
  const spotX = data?.available && data.spotPrice > 0 ? xScale(data.spotPrice) : null;
  const showSpotAxisPill =
    spotX !== null && spotX >= plotLeft && spotX <= plotRight;

  return (
    <div className="glass-subcard space-y-2 rounded-lg p-3.5">
      {/* Compact Unified Header */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <Activity className="h-3.5 w-3.5 shrink-0 text-[#A1A1AA]" />
          {data?.available ? (
            <>
              <span className="text-xs font-bold tracking-tight text-[#F5F5F7]">{data.ticker}</span>
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8E8E93]">
                GEX
              </span>
              <span
                className={`rounded px-1.5 py-0.5 text-[9px] font-semibold tabular-nums ${
                  data.regime === 'POSITIVE'
                    ? 'bg-[#30D158]/15 text-[#30D158]'
                    : data.regime === 'NEGATIVE'
                    ? 'bg-[#FF453A]/15 text-[#FF6961]'
                    : 'bg-white/[0.06] text-[#A1A1AA]'
                }`}
                title={`Total Net GEX: ${formatCompactGex(data.totalNetGex, true)} per 1% move`}
              >
                {data.regime === 'POSITIVE' ? '+GEX' : data.regime === 'NEGATIVE' ? '−GEX' : '0 GEX'}
              </span>
              {isStaleTicker && (
                <button
                  type="button"
                  onClick={handleRefresh}
                  className="rounded bg-[#E5B84B]/15 px-1.5 py-0.5 text-[9px] font-medium text-[#E5B84B] hover:bg-[#E5B84B]/25"
                >
                  Load {cleanInputTicker}
                </button>
              )}
            </>
          ) : (
            <h4 className="truncate text-[11px] font-semibold uppercase tracking-wider text-[#8E8E93]">
              Gamma Exposure
            </h4>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {data?.available && (
            <>
              <select
                value={selectedExpiration ?? ''}
                onChange={(e) => handleExpirationChange(e.target.value)}
                disabled={loading}
                aria-label="GEX expiration scope"
                className="rounded-md border border-white/[0.09] bg-black/30 px-1.5 py-0.5 text-[10px] text-[#D4D4D8] tabular-nums focus:border-white/25 focus:outline-none"
              >
                <option value="">4 Exp</option>
                {data.availableExpirations.map((exp) => (
                  <option key={exp.epoch} value={exp.epoch}>
                    {formatShortExpiry(exp.date)}
                  </option>
                ))}
              </select>

              <div
                className="inline-flex rounded-md border border-white/[0.09] bg-black/30 p-0.5 text-[10px]"
                role="group"
                aria-label="GEX chart view mode"
              >
                <button
                  type="button"
                  onClick={() => setChartMode('split')}
                  className={`rounded px-1.5 py-0.5 font-medium transition-colors ${
                    chartMode === 'split'
                      ? 'bg-white/[0.14] text-[#F5F5F7]'
                      : 'text-[#8E8E93] hover:text-[#D4D4D8]'
                  }`}
                >
                  Call/Put
                </button>
                <button
                  type="button"
                  onClick={() => setChartMode('net')}
                  className={`rounded px-1.5 py-0.5 font-medium transition-colors ${
                    chartMode === 'net'
                      ? 'bg-white/[0.14] text-[#F5F5F7]'
                      : 'text-[#8E8E93] hover:text-[#D4D4D8]'
                  }`}
                >
                  Net
                </button>
              </div>
            </>
          )}

          {cleanInputTicker && (
            <button
              type="button"
              onClick={handleRefresh}
              disabled={loading}
              title={`Load / refresh GEX for ${cleanInputTicker}`}
              className="rounded-md p-1 text-[#A1A1AA] transition-colors hover:bg-white/[0.07] hover:text-[#F5F5F7] disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>
      </div>

      {/* Idle state before any ticker lookup */}
      {!loading && !data && !error && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-dashed border-white/[0.08] bg-black/25 px-3 py-2.5 text-[11px] text-[#8E8E93]">
          <span>
            {cleanInputTicker
              ? `Click Lookup or Load to fetch ${cleanInputTicker} GEX walls.`
              : 'Lookup a US optionable ticker to see Put Wall, Gamma Flip & Call Wall.'}
          </span>
          {cleanInputTicker && (
            <button
              type="button"
              onClick={handleRefresh}
              className="btn-pro-ghost shrink-0 px-2 py-1 text-[10px]"
            >
              Load GEX
            </button>
          )}
        </div>
      )}

      {/* Loading skeleton */}
      {loading && !data && (
        <div className="space-y-2 py-1">
          <div className="h-5 animate-pulse rounded bg-white/[0.05]" />
          <div className="h-[244px] animate-pulse rounded-lg bg-white/[0.04]" />
        </div>
      )}

      {/* Error state */}
      {error && !loading && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-[#FF453A]/30 bg-[#FF453A]/[0.08] px-3 py-2 text-[11px] text-[#FF6961]">
          <span className="flex items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="line-clamp-2">{error}</span>
          </span>
          <button
            type="button"
            onClick={handleRefresh}
            className="shrink-0 rounded border border-[#FF453A]/40 px-2 py-0.5 text-[10px] font-medium hover:bg-[#FF453A]/15"
          >
            Retry
          </button>
        </div>
      )}

      {/* Unavailable / Non-optionable ticker */}
      {!loading && data && !data.available && !error && (
        <div className="rounded-lg border border-white/[0.07] bg-black/25 px-3 py-2.5 text-[11px] text-[#8E8E93]">
          <div className="font-medium text-[#D4D4D8]">{data.ticker} — Options GEX unavailable</div>
          <p className="mt-0.5 text-[10px] text-[#8E8E93]">
            {data.reason || 'No US options chain available on Yahoo Finance for this symbol.'}
          </p>
        </div>
      )}

      {/* Cohesive Graph-First GEX View */}
      {data?.available && (
        <>
          {/* Compact Single-Row Inline Metrics Strip (replaces 3 heavy bordered boxes) */}
          <div className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1 border-b border-white/[0.07] pb-2 text-[10.5px] tabular-nums">
            <span
              className="inline-flex items-center gap-1"
              title="Put Wall: largest Put Gamma concentration (support)"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[#FF6961]" />
              <span className="text-[#A1A1AA]">Put</span>
              <strong className="font-semibold text-[#FF6961]">
                {data.putWall !== null ? formatPriceLabel(data.putWall) : '—'}
              </strong>
              {data.putWall !== null && (
                <span className="text-[9.5px] text-[#8E8E93]">
                  {formatPctFromSpot(data.putWall, data.spotPrice)}
                </span>
              )}
            </span>

            <span
              className="inline-flex items-center gap-1"
              title="Gamma Flip: zero-gamma transition between stabilizing (+GEX) and volatile (−GEX)"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[#E5B84B]" />
              <span className="text-[#A1A1AA]">Flip</span>
              <strong className="font-semibold text-[#E5B84B]">
                {data.gammaFlip !== null ? formatPriceLabel(data.gammaFlip) : '—'}
              </strong>
              {data.gammaFlip !== null && (
                <span className="text-[9.5px] text-[#8E8E93]">
                  {formatPctFromSpot(data.gammaFlip, data.spotPrice)}
                </span>
              )}
            </span>

            <span className="inline-flex items-center gap-1" title="Current spot price">
              <span className="h-1.5 w-1.5 rounded-full bg-[#64D2FF]" />
              <span className="text-[#A1A1AA]">Spot</span>
              <strong className="font-semibold text-[#F5F5F7]">
                {formatPriceLabel(data.spotPrice)}
              </strong>
            </span>

            <span
              className="inline-flex items-center gap-1"
              title="Call Wall: largest Call Gamma concentration (resistance)"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[#30D158]" />
              <span className="text-[#A1A1AA]">Call</span>
              <strong className="font-semibold text-[#30D158]">
                {data.callWall !== null ? formatPriceLabel(data.callWall) : '—'}
              </strong>
              {data.callWall !== null && (
                <span className="text-[9.5px] text-[#8E8E93]">
                  {formatPctFromSpot(data.callWall, data.spotPrice)}
                </span>
              )}
            </span>
          </div>

          {/* Interactive TradingView-Style Continuous-Axis SVG Chart */}
          <div
            ref={chartHostRef}
            data-no-tab-swipe="true"
            className={`group relative w-full select-none ${loading ? 'opacity-60' : ''}`}
            style={{ height: `${CHART_HEIGHT}px` }}
            onMouseLeave={() => {
              setHoveredStrike(null);
              setHoverSvgX(null);
            }}
          >
            {/* Subtle corner zoom controls (appear on hover or when adjusted) */}
            <div
              className={`absolute right-1.5 top-0.5 z-10 flex items-center gap-0.5 rounded-md border border-white/[0.08] bg-black/55 px-1 py-0.5 backdrop-blur-sm transition-opacity ${
                isCustomView ? 'opacity-95' : 'opacity-0 group-hover:opacity-95'
              }`}
            >
              <button
                type="button"
                onClick={() => handleZoomButton(0.75)}
                title="Zoom in strikes"
                className="rounded p-0.5 text-[#A1A1AA] hover:bg-white/10 hover:text-[#F5F5F7]"
              >
                <ZoomIn className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => handleZoomButton(1.33)}
                title="Zoom out strikes"
                className="rounded p-0.5 text-[#A1A1AA] hover:bg-white/10 hover:text-[#F5F5F7]"
              >
                <ZoomOut className="h-3 w-3" />
              </button>
              {isCustomView && (
                <button
                  type="button"
                  onClick={handleResetAxes}
                  title="Reset X & Y axes (or double-click either axis)"
                  className="rounded p-0.5 text-[#64D2FF] hover:bg-white/10 hover:text-[#F5F5F7]"
                >
                  <RotateCcw className="h-3 w-3" />
                </button>
              )}
            </div>

            <svg
              width={chartWidth}
              height={CHART_HEIGHT}
              className="block overflow-visible"
              role="img"
              aria-label={`Gamma exposure chart for ${data.ticker}`}
            >
              <defs>
                <clipPath id={clipId}>
                  <rect x={plotLeft} y={plotTop} width={plotWidth} height={plotHeight} />
                </clipPath>
              </defs>

              {/* Explicit Y-Axis Unit Label */}
              <text
                x={plotLeft - 6}
                y={12}
                textAnchor="end"
                fill="var(--chart-axis-text)"
                fontSize={8.5}
                fontWeight={500}
                opacity={0.9}
              >
                $ / 1%
              </text>

              {/* Horizontal Gridlines + Y-Axis Labels */}
              {yTicks.map((tick, idx) => {
                const ty = yScale(tick);
                const isZero = Math.abs(tick) < 1e-6;
                return (
                  <g key={`ytick-${idx}`}>
                    <line
                      x1={plotLeft}
                      x2={plotRight}
                      y1={ty}
                      y2={ty}
                      stroke={isZero ? 'var(--chart-zero-line)' : 'var(--chart-grid)'}
                      strokeWidth={isZero ? 1.25 : 1}
                      strokeDasharray={isZero ? undefined : '2 3'}
                    />
                    <text
                      x={plotLeft - 6}
                      y={ty + 3}
                      textAnchor="end"
                      fill="var(--chart-axis-text)"
                      fontSize={9.5}
                      fontWeight={isZero ? 600 : 400}
                      className="tabular-nums"
                    >
                      {formatAxisDollarGex(tick)}
                    </text>
                  </g>
                );
              })}

              {/* Clipped Plot Contents: Bars + Reference Lines + Hover Crosshair */}
              <g clipPath={`url(#${clipId})`}>
                {/* Hover vertical crosshair */}
                {hoverSvgX !== null && (
                  <line
                    x1={hoverSvgX}
                    x2={hoverSvgX}
                    y1={plotTop}
                    y2={plotBottom}
                    stroke="var(--chart-axis-text)"
                    strokeOpacity={0.55}
                    strokeDasharray="2 2"
                    strokeWidth={1}
                  />
                )}

                {/* GEX Bars */}
                {visibleStrikes.map((row) => {
                  const cx = xScale(row.strike);
                  const w = barWidths.get(row.strike) ?? 6;
                  const bx = cx - w / 2;
                  const isHovered = hoveredStrike?.strike === row.strike;
                  const isCallWall = data.callWall !== null && row.strike === data.callWall;
                  const isPutWall = data.putWall !== null && row.strike === data.putWall;

                  if (chartMode === 'split') {
                    const callY = yScale(row.callGex);
                    const callH = Math.max(0, yZero - callY);
                    const putY = yScale(row.putGex);
                    const putH = Math.max(0, putY - yZero);

                    return (
                      <g key={row.strike}>
                        {callH > 0.5 && (
                          <rect
                            x={bx}
                            y={callY}
                            width={w}
                            height={callH}
                            rx={Math.min(2, w / 3)}
                            fill={
                              isHovered
                                ? '#4ADE80'
                                : isCallWall
                                ? '#30D158'
                                : 'rgba(48, 209, 88, 0.72)'
                            }
                          />
                        )}
                        {putH > 0.5 && (
                          <rect
                            x={bx}
                            y={yZero}
                            width={w}
                            height={putH}
                            rx={Math.min(2, w / 3)}
                            fill={
                              isHovered
                                ? '#FF6961'
                                : isPutWall
                                ? '#FF453A'
                                : 'rgba(255, 69, 58, 0.72)'
                            }
                          />
                        )}
                      </g>
                    );
                  }

                  // Net GEX mode
                  const val = row.netGex;
                  const valY = yScale(val);
                  const topY = val >= 0 ? valY : yZero;
                  const barH = Math.abs(valY - yZero);
                  if (barH <= 0.5) return null;

                  const fill =
                    val >= 0
                      ? isHovered
                        ? '#4ADE80'
                        : isCallWall
                        ? '#30D158'
                        : 'rgba(48, 209, 88, 0.76)'
                      : isHovered
                      ? '#FF6961'
                      : isPutWall
                      ? '#FF453A'
                      : 'rgba(255, 69, 58, 0.76)';

                  return (
                    <rect
                      key={row.strike}
                      x={bx}
                      y={topY}
                      width={w}
                      height={barH}
                      rx={Math.min(2, w / 3)}
                      fill={fill}
                    />
                  );
                })}

                {/* True-Position Dashed Vertical Reference Lines (Put Wall, Flip, Spot, Call Wall) */}
                {topMarkers.map((m) => (
                  <line
                    key={`line-${m.id}`}
                    x1={m.x}
                    x2={m.x}
                    y1={plotTop}
                    y2={plotBottom}
                    stroke={m.color}
                    strokeDasharray="3 3"
                    strokeWidth={m.id === 'spot' ? 1.35 : 1.2}
                    opacity={0.92}
                  />
                ))}
              </g>

              {/* Separate Non-Colliding Top Labels */}
              {topMarkers.map((m) => {
                const yPos = m.row === 0 ? plotTop - 5 : plotTop - 16;
                return (
                  <text
                    key={`lbl-${m.id}`}
                    x={m.textX}
                    y={yPos}
                    textAnchor={m.anchor}
                    fill={m.color}
                    fontSize={9}
                    fontWeight={600}
                  >
                    {m.label}
                  </text>
                );
              })}

              {/* Bottom X-Axis Line & Numeric Price Ticks */}
              <line
                x1={plotLeft}
                x2={plotRight}
                y1={plotBottom}
                y2={plotBottom}
                stroke="var(--chart-grid)"
                strokeWidth={1}
              />
              {xTicks.map((tick) => {
                const tx = xScale(tick);
                if (tx < plotLeft + 10 || tx > plotRight - 10) return null;
                // Skip tick text that would sit right behind the Spot price pill
                if (showSpotAxisPill && spotX !== null && Math.abs(tx - spotX) < 30) {
                  return null;
                }
                return (
                  <g key={`xtick-${tick}`}>
                    <line
                      x1={tx}
                      x2={tx}
                      y1={plotBottom}
                      y2={plotBottom + 4}
                      stroke="var(--chart-axis-text)"
                      strokeOpacity={0.35}
                    />
                    <text
                      x={tx}
                      y={plotBottom + 15}
                      textAnchor="middle"
                      fill="var(--chart-axis-text)"
                      fontSize={9.5}
                      className="tabular-nums"
                    >
                      {formatPriceLabel(tick)}
                    </text>
                  </g>
                );
              })}

              {/* TradingView-Style Spot Price Pill on Bottom X-Axis */}
              {showSpotAxisPill && spotX !== null && (
                (() => {
                  const spotText = formatPriceLabel(data.spotPrice);
                  const pillW = Math.max(38, spotText.length * 5.8 + 10);
                  const pillX = Math.max(
                    plotLeft,
                    Math.min(plotRight - pillW, spotX - pillW / 2)
                  );
                  return (
                    <g>
                      <rect
                        x={pillX}
                        y={plotBottom + 4}
                        width={pillW}
                        height={15}
                        rx={3.5}
                        fill="#64D2FF"
                      />
                      <text
                        x={pillX + pillW / 2}
                        y={plotBottom + 14.5}
                        textAnchor="middle"
                        fill="#0A0A0C"
                        fontSize={9}
                        fontWeight={700}
                        className="tabular-nums"
                      >
                        {spotText}
                      </text>
                    </g>
                  );
                })()
              )}

              {/* TradingView-Style Hovered Strike Pill on Bottom X-Axis */}
              {hoveredStrike && hoverSvgX !== null && dragMode === 'none' && (
                (() => {
                  const hoverText = formatPriceLabel(hoveredStrike.strike);
                  const pillW = Math.max(36, hoverText.length * 5.8 + 10);
                  const pillX = Math.max(
                    plotLeft,
                    Math.min(plotRight - pillW, hoverSvgX - pillW / 2)
                  );
                  return (
                    <g>
                      <rect
                        x={pillX}
                        y={plotBottom + 4}
                        width={pillW}
                        height={15}
                        rx={3.5}
                        fill="var(--chart-equity)"
                      />
                      <text
                        x={pillX + pillW / 2}
                        y={plotBottom + 14.5}
                        textAnchor="middle"
                        fill="var(--tooltip-bg)"
                        fontSize={9}
                        fontWeight={700}
                        className="tabular-nums"
                      >
                        {hoverText}
                      </text>
                    </g>
                  );
                })()
              )}

              {/* Interactive Hit Targets (TradingView feel) */}
              {/* 1. Plot area: hover crosshair + horizontal drag pan */}
              <rect
                x={plotLeft}
                y={plotTop}
                width={plotWidth}
                height={plotHeight}
                fill="transparent"
                className={dragMode === 'pan' ? 'cursor-grabbing' : 'cursor-crosshair'}
                onPointerDown={(e) => startDrag('pan', e)}
                onMouseMove={handlePlotMouseMove}
                onDoubleClick={handleResetAxes}
              />

              {/* 2. Left Y-Axis strip: vertical drag to stretch/compress GEX scale, double-click resets */}
              <rect
                x={0}
                y={plotTop}
                width={plotLeft}
                height={plotHeight}
                fill="transparent"
                className="cursor-ns-resize"
                onPointerDown={(e) => startDrag('y-scale', e)}
                onDoubleClick={() => setYScaleMultiplier(1)}
              >
                <title>Drag vertically to scale Y-axis · Double-click to reset</title>
              </rect>

              {/* 3. Bottom X-Axis strip: horizontal drag to zoom strikes in/out, double-click resets */}
              <rect
                x={plotLeft}
                y={plotBottom}
                width={plotWidth}
                height={MARGIN.bottom}
                fill="transparent"
                className="cursor-ew-resize"
                onPointerDown={(e) => startDrag('x-scale', e)}
                onDoubleClick={() => setXDomain(null)}
              >
                <title>Drag horizontally to zoom X-axis · Double-click to reset</title>
              </rect>
            </svg>

            {/* Floating Barchart-Style Hover Tooltip (docked outside plot so cursor & bars stay 100% clear) */}
            {hoveredStrike && hoverSvgX !== null && dragMode === 'none' && (
              (() => {
                const aggGex =
                  hoveredStrike.aggregateGex ??
                  Math.abs(hoveredStrike.callGex) + Math.abs(hoveredStrike.putGex);
                const tooltipW = 206;
                const clampedLeft = Math.max(
                  0,
                  Math.min(Math.max(0, chartWidth - tooltipW), hoverSvgX - tooltipW / 2)
                );
                return (
                  <div
                    style={{
                      ...TOOLTIP_STYLE,
                      left: clampedLeft,
                      ...(tooltipBelow
                        ? { top: 'calc(100% + 6px)' }
                        : { bottom: 'calc(100% + 6px)' }),
                    }}
                    className="pointer-events-none absolute z-30 w-[206px] px-2.5 py-2"
                  >
                    <div className="flex items-center justify-between gap-1.5 border-b border-white/[0.08] pb-1">
                      <span className="text-[11px] font-semibold tabular-nums text-[#F5F5F7]">
                        Strike: {hoveredStrike.strike.toFixed(2)}
                      </span>
                      <div className="flex items-center gap-1">
                        {data.callWall === hoveredStrike.strike && (
                          <span className="rounded bg-[#30D158]/20 px-1 text-[8.5px] font-semibold text-[#30D158]">
                            CW
                          </span>
                        )}
                        {data.putWall === hoveredStrike.strike && (
                          <span className="rounded bg-[#FF453A]/20 px-1 text-[8.5px] font-semibold text-[#FF6961]">
                            PW
                          </span>
                        )}
                        <span className="text-[9px] tabular-nums text-[#8E8E93]">
                          {formatPctFromSpot(hoveredStrike.strike, data.spotPrice)}
                        </span>
                      </div>
                    </div>

                    <div className="mt-1.5 space-y-0.5 text-[10px] tabular-nums">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[#D4D4D8]">
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              hoveredStrike.netGex >= 0 ? 'bg-[#30D158]' : 'bg-[#FF453A]'
                            }`}
                          />
                          <span>Net GEX:</span>
                        </span>
                        <strong
                          className={`font-semibold ${
                            hoveredStrike.netGex >= 0 ? 'text-[#30D158]' : 'text-[#FF6961]'
                          }`}
                        >
                          {formatCompactGex(hoveredStrike.netGex, true)}
                        </strong>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[#D4D4D8]">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#64D2FF]" />
                          <span>Aggregate GEX:</span>
                        </span>
                        <strong className="font-semibold text-[#F5F5F7]">
                          {formatCompactGex(aggGex, false)}
                        </strong>
                      </div>

                      {chartMode === 'split' && (
                        <div className="flex items-center justify-between gap-2 pt-0.5 text-[9px] text-[#8E8E93]">
                          <span>
                            Call{' '}
                            <span className="text-[#30D158]">
                              {formatCompactGex(hoveredStrike.callGex, true)}
                            </span>
                          </span>
                          <span>
                            Put{' '}
                            <span className="text-[#FF6961]">
                              {formatCompactGex(hoveredStrike.putGex, true)}
                            </span>
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="mt-1.5 space-y-0.5 border-t border-white/[0.07] pt-1.5 text-[10px] tabular-nums">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#A1A1AA]">Call Open Interest:</span>
                        <strong className="font-semibold text-[#F5F5F7]">
                          {formatCompactCount(hoveredStrike.callOi)}
                        </strong>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#A1A1AA]">Put Open Interest:</span>
                        <strong className="font-semibold text-[#F5F5F7]">
                          {formatCompactCount(hoveredStrike.putOi)}
                        </strong>
                      </div>
                    </div>

                    <div className="mt-1.5 space-y-0.5 border-t border-white/[0.07] pt-1.5 text-[10px] tabular-nums">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#A1A1AA]">Call Volume:</span>
                        <strong className="font-semibold text-[#F5F5F7]">
                          {formatCompactCount(hoveredStrike.callVolume)}
                        </strong>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#A1A1AA]">Put Volume:</span>
                        <strong className="font-semibold text-[#F5F5F7]">
                          {formatCompactCount(hoveredStrike.putVolume)}
                        </strong>
                      </div>
                    </div>
                  </div>
                );
              })()
            )}
          </div>

          {/* Understated Single-Line Takeaway (no competing bordered box) */}
          {contextHint && (
            <p className="text-[10.5px] leading-snug text-[#A1A1AA]">{contextHint}</p>
          )}

          {/* Readable Footer */}
          <div className="flex items-center justify-between gap-2 text-[9.5px] tabular-nums text-[#8E8E93]">
            <span>
              Net {formatCompactGex(data.totalNetGex, true)} / 1% · {data.usedExpirations.length}{' '}
              {data.usedExpirations.length === 1 ? 'exp' : 'exps'}
            </span>
            <span>Drag axes to zoom · Yahoo OI</span>
          </div>
        </>
      )}
    </div>
  );
}
