import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import { Award, ClipboardCheck, Clock, Compass, Landmark, Receipt, RotateCcw, Target, TrendingUp } from 'lucide-react';
import { api } from '../lib/api';
import { getBlurClass, usePrivacy } from '../lib/privacy';
import {
  DEFAULT_BENCHMARK_TICKER,
  type KellyAllocationSlice,
  buildActiveSwingStockSlices,
  buildCoreEtfSlices,
  buildKellyAllocationData,
  calcBaseSliceArc,
  calcBenchmarkComparison,
  calcCostAndTurnoverStats,
  calcDaysHeld,
  calcHoldingWindowBuckets,
  calcIndependentBreadth,
  calcSignalScorecard,
  formatDateEu,
  formatMoney,
  formatPct,
  getCurrencyPrefix,
  getCurrencyShortLabel,
  summarizeProcessOutcomes,
  toBaseAmount,
} from '../lib/strategy';
import {
  ENTRY_LINE_LABELS,
  type BenchmarkHistoryResponse,
  type EntryLineType,
  type PortfolioSummary,
  type Trade,
} from '../types/trading';
import { SectorStockAnalytics } from './SectorStockAnalytics';
import { ZoneAccuracyAnalytics } from './ZoneAccuracyAnalytics';

interface AnalyticsViewProps {
  trades: Trade[];
  portfolio: PortfolioSummary | null;
  showExamples?: boolean;
  onToggleExamples?: () => void;
  showPaperTrades?: boolean;
  onTogglePaperTrades?: () => void;
  isActiveTab?: boolean;
  onOpenVaudTax?: () => void;
}

const TOOLTIP_STYLE = {
  backgroundColor: 'var(--tooltip-bg)',
  border: '1px solid var(--tooltip-border)',
  borderRadius: '10px',
  fontSize: '12px',
  color: 'var(--tooltip-text)',
  boxShadow: 'var(--tooltip-shadow)',
};

const TOOLTIP_ITEM_STYLE = { color: 'var(--tooltip-text)' };
const TOOLTIP_LABEL_STYLE = { color: 'var(--tooltip-text)', fontWeight: 600, marginBottom: '4px' };

interface HoveredAllocationSector {
  slice: KellyAllocationSlice;
  cx: number;
  cy: number;
  outerRadius: number;
  midAngle: number;
}

function AllocationOutwardBadge({
  hovered,
  total,
  baseCurrency,
  blurred,
  isSplitActive,
  hasSplitSwings,
  hasSplitEtfs,
  containerWidth,
  containerRightToViewport,
}: {
  hovered: HoveredAllocationSector;
  total: number;
  baseCurrency: string;
  blurred?: boolean;
  isSplitActive: boolean;
  hasSplitSwings: boolean;
  hasSplitEtfs: boolean;
  containerWidth: number;
  containerRightToViewport: number;
}) {
  const { slice, cx, cy, outerRadius, midAngle } = hovered;
  const val = Number(slice.value ?? 0);
  const pct = total > 0 ? ((val / total) * 100).toFixed(1) : '0.0';
  const isStock = slice.kind === 'swing_stock';
  const isEtfHolding = slice.kind === 'etf_holding';
  const subtitle = (isStock || isEtfHolding)
    ? [slice.companyName, slice.sector].filter(Boolean).join(' · ')
    : '';

  const rad = (-midAngle * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);

  const sliceHasOuterRing =
    isSplitActive &&
    ((slice.kind === 'swing_group' && hasSplitSwings) ||
      (slice.kind === 'etf' && hasSplitEtfs) ||
      isStock ||
      isEtfHolding);
  const ringEdge = sliceHasOuterRing ? Math.max(outerRadius, 92) : outerRadius;
  const stemStartR = outerRadius + 2;
  const anchorR = ringEdge + 10;

  const x1 = cx + dx * stemStartR;
  const y1 = cy + dy * stemStartR;
  let x2 = cx + dx * anchorR;
  let y2 = cy + dy * anchorR;
  let lineX2 = x2;
  let lineY2 = y2;

  let tx = dx > 0.25 ? 0 : dx < -0.25 ? -100 : -50;
  let ty = dy < -0.25 ? -100 : dy > 0.25 ? 0 : -50;

  // Keep outward badge inside the viewport without pushing it back over the circle
  const estimatedWidth = 160;
  const maxRightInBox =
    containerWidth > 0 ? containerWidth + Math.max(0, containerRightToViewport - 12) : 0;
  const idealRightEdge =
    x2 + (tx === 0 ? estimatedWidth : tx === -50 ? estimatedWidth * 0.5 : 0);

  if (maxRightInBox > 0 && idealRightEdge > maxRightInBox) {
    x2 = maxRightInBox;
    tx = -100;
    const badgeLeftX = x2 - estimatedWidth;
    const clearR = ringEdge + 6;
    const distX = Math.max(0, badgeLeftX - cx);
    if (distX < clearR) {
      const clearY = Math.sqrt(Math.max(0, clearR * clearR - distX * distX));
      if (dy <= 0.15) {
        y2 = Math.min(y2, cy - clearY - 4);
        ty = -100;
      } else {
        y2 = Math.max(y2, cy + clearY + 4);
        ty = 0;
      }
    }
    lineX2 = Math.max(x1, badgeLeftX + 16);
    lineY2 = y2;
  }

  return (
    <div className="pointer-events-none absolute inset-0 z-40 overflow-visible">
      <svg className="h-full w-full overflow-visible" aria-hidden="true">
        <line
          x1={x1}
          y1={y1}
          x2={lineX2}
          y2={lineY2}
          stroke={slice.color}
          strokeWidth={1.5}
          strokeOpacity={0.85}
        />
        <circle cx={lineX2} cy={lineY2} r={2.5} fill={slice.color} />
      </svg>
      <div
        style={{
          ...TOOLTIP_STYLE,
          position: 'absolute',
          left: `${x2}px`,
          top: `${y2}px`,
          transform: `translate(${tx}%, ${ty}%)`,
          borderColor: `${slice.color}55`,
        }}
        className="w-max min-w-[132px] max-w-[162px] px-2.5 py-1.5 text-[11px] backdrop-blur-md transition-all duration-150 ease-out"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span
              className="inline-block h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: slice.color }}
            />
            <span className="font-semibold text-[#F5F5F7]">{slice.name}</span>
            {isStock && (slice.positionCount ?? 0) > 1 && (
              <span className="rounded border border-white/10 bg-white/[0.05] px-1 text-[9px] text-[#A1A1AA]">
                {slice.positionCount}x
              </span>
            )}
          </div>
          <span className="font-medium text-[#A1A1AA] tabular-nums">{pct}%</span>
        </div>
        {subtitle && (
          <div className="mt-0.5 truncate text-[10px] text-[#8E8E93]">{subtitle}</div>
        )}
        <div className="mt-1 flex items-center justify-between gap-3 tabular-nums">
          <span className="text-[#8E8E93]">Value:</span>
          <span className={`font-semibold text-[#F5F5F7] ${getBlurClass(Boolean(blurred), 'sm')}`}>
            {formatMoney(val, baseCurrency)}
          </span>
        </div>
        {isStock && slice.swingSharePct !== undefined && (
          <div className="flex items-center justify-between gap-3 tabular-nums">
            <span className="text-[#8E8E93]">Swings:</span>
            <span className="font-medium text-[#30D158]">{slice.swingSharePct.toFixed(1)}%</span>
          </div>
        )}
        {isEtfHolding && slice.etfSharePct !== undefined && (
          <div className="flex items-center justify-between gap-3 tabular-nums">
            <span className="text-[#8E8E93]">Core ETFs:</span>
            <span className="font-medium text-[#D4D4D8]">{slice.etfSharePct.toFixed(1)}%</span>
          </div>
        )}
      </div>
    </div>
  );
}

interface EquityTooltipPayloadItem {
  name?: string;
  value?: number;
  color?: string;
}

function EquityChartTooltip({
  active,
  payload,
  label,
  baseCurrency,
  blurred,
}: {
  active?: boolean;
  payload?: EquityTooltipPayloadItem[];
  label?: string;
  baseCurrency: string;
  blurred?: boolean;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div style={TOOLTIP_STYLE} className="px-3.5 py-2.5">
      {label && <div className="mb-1 font-semibold text-[#F5F5F7]">{label}</div>}
      <div className="space-y-0.5 tabular-nums">
        {payload.map((entry, idx) => (
          <div key={`${entry.name}-${idx}`} className="flex items-center justify-between gap-4">
            <span className="text-[#8E8E93]">{entry.name || 'Equity'}:</span>
            <span
              className={`font-semibold ${getBlurClass(Boolean(blurred), 'sm')}`}
              style={{ color: entry.color || '#F5F5F7' }}
            >
              {formatMoney(Number(entry.value) || 0, baseCurrency)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

interface HoldingPoint {
  ticker: string;
  days: number;
  returnPct: number;
  pnl: number;
}

function HoldingScatterTooltip({
  active,
  payload,
  baseCurrency,
  blurred,
}: {
  active?: boolean;
  payload?: Array<{ payload?: HoldingPoint }>;
  baseCurrency: string;
  blurred?: boolean;
}) {
  if (!active || !payload?.length || !payload[0]?.payload) return null;
  const d = payload[0].payload;
  return (
    <div style={TOOLTIP_STYLE} className="px-3.5 py-2.5">
      <div className="font-semibold text-[#F5F5F7]">{d.ticker}</div>
      <div className="mt-1 space-y-0.5 tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Days Held:</span>
          <span className="text-[#F5F5F7]">{d.days}d</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Return:</span>
          <span
            className={`font-semibold ${
              d.returnPct > 0
                ? 'text-[#30D158]'
                : d.returnPct < 0
                ? 'text-[#FF453A]'
                : 'text-[#A1A1AA]'
            }`}
          >
            {formatPct(d.returnPct, true)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Realized P&amp;L:</span>
          <span
            className={`font-semibold ${
              d.pnl > 0 ? 'text-[#30D158]' : d.pnl < 0 ? 'text-[#FF453A]' : 'text-[#A1A1AA]'
            } ${getBlurClass(Boolean(blurred), 'sm')}`}
          >
            {formatMoney(d.pnl, baseCurrency, true)}
          </span>
        </div>
      </div>
    </div>
  );
}

interface KellyDonutSvgProps {
  baseAllocationData: KellyAllocationSlice[];
  activeSwingStocks: KellyAllocationSlice[];
  coreEtfs: KellyAllocationSlice[];
  swingArc: { startAngle: number; endAngle: number };
  etfArc: { startAngle: number; endAngle: number };
  canSplitSwings: boolean;
  canSplitEtfs: boolean;
  swingDeployedValue: number;
  etfActualValue: number;
  onSectorEnter: (sectorData: unknown) => void;
  onSectorLeave: (sectorData: unknown) => void;
}

/**
 * Memoized PieChart container so sibling state updates (benchmark fetch, hover
 * badge, outer-ring CSS split toggle) never bump Recharts' animationId and
 * abort the inner donut's mount sweep animation.
 */
const KellyDonutSvg = memo(function KellyDonutSvg({
  baseAllocationData,
  activeSwingStocks,
  coreEtfs,
  swingArc,
  etfArc,
  canSplitSwings,
  canSplitEtfs,
  swingDeployedValue,
  etfActualValue,
  onSectorEnter,
  onSectorLeave,
}: KellyDonutSvgProps) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <PieChart>
        {canSplitSwings && swingDeployedValue > 0 && (
          <Pie
            key={`swing-breakdown-${activeSwingStocks.map((s) => s.name).join('-')}`}
            className="kelly-outer-ring"
            data={activeSwingStocks}
            dataKey="value"
            nameKey="name"
            startAngle={swingArc.startAngle}
            endAngle={swingArc.endAngle}
            innerRadius={72}
            outerRadius={92}
            paddingAngle={activeSwingStocks.length > 1 ? 1.5 : 0}
            isAnimationActive={false}
            rootTabIndex={-1}
            onMouseEnter={onSectorEnter}
            onMouseLeave={onSectorLeave}
          >
            {activeSwingStocks.map((entry) => (
              <Cell key={entry.key} fill={entry.color} stroke="rgba(10,10,12,0.8)" />
            ))}
          </Pie>
        )}
        {canSplitEtfs && etfActualValue > 0 && (
          <Pie
            key={`etf-breakdown-${coreEtfs.map((e) => e.name).join('-')}`}
            className="kelly-outer-ring"
            data={coreEtfs}
            dataKey="value"
            nameKey="name"
            startAngle={etfArc.startAngle}
            endAngle={etfArc.endAngle}
            innerRadius={72}
            outerRadius={92}
            paddingAngle={coreEtfs.length > 1 ? 1.5 : 0}
            isAnimationActive={false}
            rootTabIndex={-1}
            onMouseEnter={onSectorEnter}
            onMouseLeave={onSectorLeave}
          >
            {coreEtfs.map((entry) => (
              <Cell key={entry.key} fill={entry.color} stroke="rgba(10,10,12,0.8)" />
            ))}
          </Pie>
        )}
        <Pie
          className="kelly-inner-ring"
          data={baseAllocationData}
          dataKey="value"
          nameKey="name"
          startAngle={90}
          endAngle={-270}
          innerRadius={45}
          outerRadius={67}
          paddingAngle={2}
          isAnimationActive={true}
          animationBegin={0}
          animationDuration={650}
          animationEasing="ease-out"
          rootTabIndex={-1}
          onMouseEnter={onSectorEnter}
          onMouseLeave={onSectorLeave}
        >
          {baseAllocationData.map((entry) => (
            <Cell
              key={entry.key}
              fill={entry.color}
              stroke="rgba(10,10,12,0.75)"
            />
          ))}
        </Pie>
      </PieChart>
    </ResponsiveContainer>
  );
});

export function AnalyticsView({
  trades,
  portfolio,
  showExamples: controlledShowExamples,
  onToggleExamples,
  showPaperTrades: controlledShowPaperTrades,
  onTogglePaperTrades,
  isActiveTab = true,
  onOpenVaudTax,
}: AnalyticsViewProps) {
  const { blurPortfolio, blurPnl } = usePrivacy();
  const baseCurrency = portfolio?.metrics.baseCurrency || portfolio?.config.base_currency || 'USD';
  const benchmarkTicker =
    portfolio?.metrics.benchmarkTicker || portfolio?.config.benchmark_ticker || DEFAULT_BENCHMARK_TICKER;
  const curPrefix = getCurrencyPrefix(baseCurrency);
  const curLabel = getCurrencyShortLabel(baseCurrency);
  const [localIncludeDemoPreview, setLocalIncludeDemoPreview] = useState(false);
  const includeDemoPreview = controlledShowExamples ?? localIncludeDemoPreview;
  const toggleIncludeDemoPreview = onToggleExamples ?? (() => setLocalIncludeDemoPreview((v) => !v));
  const [localIncludePaperPreview, setLocalIncludePaperPreview] = useState(false);
  const includePaperPreview = controlledShowPaperTrades ?? localIncludePaperPreview;
  const toggleIncludePaperPreview =
    onTogglePaperTrades ?? (() => setLocalIncludePaperPreview((v) => !v));
  const [allocationHovered, setAllocationHovered] = useState(false);
  const [allocationPinned, setAllocationPinned] = useState(false);
  const [hoveredSector, setHoveredSector] = useState<HoveredAllocationSector | null>(null);
  const allocationBoxRef = useRef<HTMLDivElement | null>(null);
  const [benchmarkData, setBenchmarkData] = useState<BenchmarkHistoryResponse | null>(null);
  const [benchmarkLoading, setBenchmarkLoading] = useState(false);

  const demoAnyCount = useMemo(
    () => trades.filter((t) => t.is_demo).length,
    [trades]
  );

  const paperAnyCount = useMemo(
    () => trades.filter((t) => t.is_paper && !t.is_demo).length,
    [trades]
  );

  const eligibleTrades = useMemo(
    () =>
      trades.filter(
        (t) => (includeDemoPreview || !t.is_demo) && (includePaperPreview || !t.is_paper)
      ),
    [trades, includeDemoPreview, includePaperPreview]
  );

  const closedTrades = useMemo(
    () =>
      eligibleTrades
        .filter((t) => t.status === 'CLOSED')
        .sort(
          (a, b) =>
            (a.exit_date || a.entry_date).localeCompare(b.exit_date || b.entry_date) || a.id - b.id
        ),
    [eligibleTrades]
  );

  const dateSpan = useMemo(() => {
    if (closedTrades.length === 0) return null;
    let minEntry = closedTrades[0].entry_date;
    let maxExit = closedTrades[0].exit_date || closedTrades[0].entry_date;
    for (const t of closedTrades) {
      if (t.entry_date < minEntry) minEntry = t.entry_date;
      const ex = t.exit_date || t.entry_date;
      if (ex > maxExit) maxExit = ex;
    }
    return { from: minEntry, to: maxExit };
  }, [closedTrades]);

  useEffect(() => {
    if (!dateSpan) {
      setBenchmarkData(null);
      return;
    }
    let cancelled = false;
    setBenchmarkLoading(true);
    api
      .getBenchmarkHistory({ ticker: benchmarkTicker, from: dateSpan.from, to: dateSpan.to })
      .then((res) => {
        if (!cancelled) setBenchmarkData(res);
      })
      .catch(() => {
        if (!cancelled) setBenchmarkData(null);
      })
      .finally(() => {
        if (!cancelled) setBenchmarkLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [benchmarkTicker, dateSpan]);

  const kpis = useMemo(() => {
    const totalPnl = closedTrades.reduce(
      (s, t) => s + toBaseAmount(t.realized_pnl_usd, t.fx_rate_to_base),
      0
    );
    const wins = closedTrades.filter((t) => t.realized_pnl_usd > 0);
    const losses = closedTrades.filter((t) => t.realized_pnl_usd < 0);
    const grossWin = wins.reduce((s, t) => s + toBaseAmount(t.realized_pnl_usd, t.fx_rate_to_base), 0);
    const grossLoss = Math.abs(
      losses.reduce((s, t) => s + toBaseAmount(t.realized_pnl_usd, t.fx_rate_to_base), 0)
    );
    const decidedCount = wins.length + losses.length;
    const winRate = decidedCount > 0 ? (wins.length / decidedCount) * 100 : 0;
    const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0;
    const avgR =
      closedTrades.length > 0
        ? closedTrades.reduce((s, t) => s + t.r_multiple, 0) / closedTrades.length
        : 0;
    const avgDays =
      closedTrades.length > 0
        ? closedTrades.reduce((s, t) => s + calcDaysHeld(t.entry_date, t.exit_date), 0) / closedTrades.length
        : 0;
    const soldEarlyCount = closedTrades.filter((t) => t.sold_too_early).length;
    const reversedAfterCount = closedTrades.filter((t) => t.reversed_after_exit).length;

    return {
      totalPnl,
      winRate,
      profitFactor,
      avgR,
      avgDays,
      soldEarlyCount,
      reversedAfterCount,
      count: closedTrades.length,
    };
  }, [closedTrades]);

  // Equity Curve (anchored so ending equity equals current total_capital instead of double-counting past P&L)
  const equityCurveSetup = useMemo(() => {
    const currentCap = portfolio?.config.total_capital ?? 50000;
    const totalClosedPnl = closedTrades.reduce(
      (s, t) => s + toBaseAmount(t.realized_pnl_usd, t.fx_rate_to_base),
      0
    );
    const startCap = Number((currentCap - totalClosedPnl).toFixed(2));
    return { startCap };
  }, [closedTrades, portfolio?.config.total_capital]);

  const benchmarkComparison = useMemo(
    () =>
      calcBenchmarkComparison(
        closedTrades,
        benchmarkData?.points || [],
        equityCurveSetup.startCap
      ),
    [closedTrades, benchmarkData?.points, equityCurveSetup.startCap]
  );

  const equityData = useMemo(() => {
    const startCap = equityCurveSetup.startCap;
    let cumulative = 0;
    const seenLabels = new Map<string, number>();
    const points: Array<{ label: string; pnl: number; equity: number; benchmarkEquity: number | null }> = [
      {
        label: 'Baseline',
        pnl: 0,
        equity: startCap,
        benchmarkEquity: (benchmarkData?.points?.length || 0) > 0 ? startCap : null,
      },
    ];
    closedTrades.forEach((t, idx) => {
      cumulative += toBaseAmount(t.realized_pnl_usd, t.fx_rate_to_base);
      const baseLabel = `${t.ticker} (${formatDateEu(t.exit_date || t.entry_date)})`;
      const seq = (seenLabels.get(baseLabel) ?? 0) + 1;
      seenLabels.set(baseLabel, seq);
      points.push({
        label: seq > 1 ? `${baseLabel} #${seq}` : baseLabel,
        pnl: Number(cumulative.toFixed(2)),
        equity: Number((startCap + cumulative).toFixed(2)),
        benchmarkEquity: benchmarkComparison.benchmarkEquityCurve[idx] ?? null,
      });
    });
    return points;
  }, [closedTrades, equityCurveSetup.startCap, benchmarkData?.points?.length, benchmarkComparison.benchmarkEquityCurve]);

  const costStats = useMemo(
    () =>
      calcCostAndTurnoverStats(
        closedTrades,
        eligibleTrades,
        portfolio?.metrics.swingTargetUsd ?? 27500
      ),
    [closedTrades, eligibleTrades, portfolio?.metrics.swingTargetUsd]
  );

  const breadthStats = useMemo(
    () => calcIndependentBreadth(eligibleTrades),
    [eligibleTrades]
  );

  const signalScorecard = useMemo(
    () => calcSignalScorecard(closedTrades, benchmarkComparison.byTradeId),
    [closedTrades, benchmarkComparison.byTradeId]
  );

  const holdingBuckets = useMemo(
    () => calcHoldingWindowBuckets(closedTrades, benchmarkComparison.byTradeId),
    [closedTrades, benchmarkComparison.byTradeId]
  );

  // Allocation Donut (real holdings by default; also previews demo/paper active swings when toggled)
  const activeSwingStocks = useMemo(
    () =>
      buildActiveSwingStockSlices(trades, {
        includeDemo: includeDemoPreview,
        includePaper: includePaperPreview,
      }),
    [trades, includeDemoPreview, includePaperPreview]
  );
  const coreEtfs = useMemo(
    () => buildCoreEtfSlices(portfolio?.etfs || []),
    [portfolio?.etfs]
  );

  const previewActiveDeployedBase = useMemo(() => {
    if (!includeDemoPreview && !includePaperPreview) return 0;
    return trades
      .filter(
        (t) =>
          (t.status === 'OPEN' || t.status === 'PARTIAL') &&
          ((includeDemoPreview && t.is_demo) || (includePaperPreview && t.is_paper && !t.is_demo))
      )
      .reduce((sum, t) => {
        const fx = Number(t.fx_rate_to_base) > 0 ? Number(t.fx_rate_to_base) : 1;
        return sum + Math.max(0, Number(t.remaining_shares) * Number(t.entry_price) * fx);
      }, 0);
  }, [trades, includeDemoPreview, includePaperPreview]);

  const allocationMetrics = useMemo(() => {
    const m = portfolio?.metrics;
    if (!m) return null;
    if ((!includeDemoPreview && !includePaperPreview) || previewActiveDeployedBase <= 0) return m;
    const previewSwings = Number((m.swingDeployedUsd + previewActiveDeployedBase).toFixed(2));
    const previewCash = Number(Math.max(0, m.totalCapital - previewSwings - m.etfActualUsd).toFixed(2));
    return {
      ...m,
      swingDeployedUsd: previewSwings,
      cashActualUsd: previewCash,
    };
  }, [portfolio?.metrics, includeDemoPreview, includePaperPreview, previewActiveDeployedBase]);

  const isDemoAllocationPreview = Boolean(
    (includeDemoPreview || includePaperPreview) && previewActiveDeployedBase > 0
  );
  const processSummary = useMemo(
    () => summarizeProcessOutcomes(closedTrades),
    [closedTrades]
  );
  const canSplitSwings = activeSwingStocks.length > 0;
  const canSplitEtfs = coreEtfs.length > 0;
  const canSplitAny = canSplitSwings || canSplitEtfs;
  const isSplitActive = canSplitAny && (allocationHovered || allocationPinned);

  const baseAllocationData = useMemo(
    () => buildKellyAllocationData(allocationMetrics, activeSwingStocks, false, coreEtfs, false),
    [allocationMetrics, activeSwingStocks, coreEtfs]
  );

  const legendAllocationData = useMemo(
    () =>
      buildKellyAllocationData(
        allocationMetrics,
        activeSwingStocks,
        isSplitActive && canSplitSwings,
        coreEtfs,
        isSplitActive && canSplitEtfs
      ),
    [allocationMetrics, activeSwingStocks, coreEtfs, isSplitActive, canSplitSwings, canSplitEtfs]
  );

  const allocationPieTotal = useMemo(
    () => baseAllocationData.reduce((sum, item) => sum + item.value, 0),
    [baseAllocationData]
  );
  const allocationDenominator = allocationPieTotal || allocationMetrics?.totalCapital || 0;
  const swingDeployedValue = baseAllocationData[0]?.value ?? 0;
  const etfActualValue = baseAllocationData[1]?.value ?? 0;

  const swingArc = useMemo(
    () => calcBaseSliceArc(baseAllocationData, 0, 2, 90),
    [baseAllocationData]
  );
  const etfArc = useMemo(
    () => calcBaseSliceArc(baseAllocationData, 1, 2, 90),
    [baseAllocationData]
  );

  const activeSwingPiePct =
    allocationDenominator > 0
      ? ((Math.max(0, swingDeployedValue) / allocationDenominator) * 100).toFixed(1)
      : '0.0';
  const etfPiePct =
    allocationDenominator > 0
      ? ((Math.max(0, etfActualValue) / allocationDenominator) * 100).toFixed(1)
      : '0.0';
  const cashDeficitUsd =
    !isDemoAllocationPreview && portfolio?.metrics && portfolio.metrics.cashActualUsd < 0
      ? portfolio.metrics.cashActualUsd
      : 0;

  const handleSectorEnter = useCallback((sectorData: unknown) => {
    const s = sectorData as Partial<{
      cx: number;
      cy: number;
      outerRadius: number;
      midAngle: number;
      payload: KellyAllocationSlice;
    }>;
    if (
      !s?.payload ||
      !Number.isFinite(s.cx) ||
      !Number.isFinite(s.cy) ||
      !Number.isFinite(s.outerRadius) ||
      !Number.isFinite(s.midAngle)
    ) {
      return;
    }
    setHoveredSector({
      slice: s.payload,
      cx: s.cx!,
      cy: s.cy!,
      outerRadius: s.outerRadius!,
      midAngle: s.midAngle!,
    });
  }, []);

  const handleSectorLeave = useCallback((sectorData: unknown) => {
    const s = sectorData as Partial<{ payload: KellyAllocationSlice }>;
    const key = s?.payload?.key;
    if (!key) return;
    setHoveredSector((prev) => (prev?.slice.key === key ? null : prev));
  }, []);

  const allocationBoxRect = allocationBoxRef.current?.getBoundingClientRect();
  const containerWidth = allocationBoxRect?.width ?? 0;
  const containerRightToViewport =
    allocationBoxRect && typeof window !== 'undefined'
      ? Math.max(0, window.innerWidth - allocationBoxRect.right)
      : 0;

  // Chart 1: Win Rate & Avg Return by Entry Line
  const entryLineData = useMemo(() => {
    const types: EntryLineType[] = ['HTF_LTF_CONFLUENCE', 'HTF_MIN', 'SAFE_LINE', 'LTF_ONLY'];
    return types.map((type) => {
      const group = closedTrades.filter((t) => t.entry_line_type === type);
      const wins = group.filter((t) => t.realized_pnl_usd > 0).length;
      const winRate = group.length > 0 ? Number(((wins / group.length) * 100).toFixed(1)) : 0;
      const avgReturn =
        group.length > 0
          ? Number((group.reduce((s, t) => s + t.realized_pnl_pct, 0) / group.length).toFixed(2))
          : 0;
      return {
        name: ENTRY_LINE_LABELS[type].short,
        trades: group.length,
        winRate,
        avgReturn,
      };
    });
  }, [closedTrades]);

  // Chart 2: DD Score Performance (>= 6 Long-Term Holdable vs < 6 Momentum)
  const ddBucketData = useMemo(() => {
    const buckets = [
      { label: 'DD ≥ 6 (Holdable)', list: closedTrades.filter((t) => t.dd_score >= 6) },
      { label: 'DD < 6 (Momentum)', list: closedTrades.filter((t) => t.dd_score < 6) },
    ];
    return buckets.map((b) => {
      const wins = b.list.filter((t) => t.realized_pnl_usd > 0).length;
      return {
        name: b.label,
        trades: b.list.length,
        winRate: b.list.length > 0 ? Number(((wins / b.list.length) * 100).toFixed(1)) : 0,
        avgReturn:
          b.list.length > 0
            ? Number((b.list.reduce((s, t) => s + t.realized_pnl_pct, 0) / b.list.length).toFixed(2))
            : 0,
        avgDays:
          b.list.length > 0
            ? Number(
                (
                  b.list.reduce((s, t) => s + calcDaysHeld(t.entry_date, t.exit_date), 0) / b.list.length
                ).toFixed(1)
              )
            : 0,
      };
    });
  }, [closedTrades]);

  // Chart 3: Holding Period Distribution (Days Held vs % Return)
  const holdingScatter = useMemo(() => {
    const wins: HoldingPoint[] = [];
    const losses: HoldingPoint[] = [];
    const breakeven: HoldingPoint[] = [];
    for (const t of closedTrades) {
      const point = {
        ticker: t.ticker,
        days: calcDaysHeld(t.entry_date, t.exit_date),
        returnPct: Number(t.realized_pnl_pct.toFixed(2)),
        pnl: toBaseAmount(t.realized_pnl_usd, t.fx_rate_to_base),
      };
      if (t.realized_pnl_usd > 0) wins.push(point);
      else if (t.realized_pnl_usd < 0) losses.push(point);
      else breakeven.push(point);
    }
    return { wins, losses, breakeven };
  }, [closedTrades]);

  // Chart 4: Exit Rule Efficiency
  const exitRuleData = useMemo(() => {
    const byReason = new Map<string, Trade[]>();
    for (const t of closedTrades) {
      const key = t.exit_reason || 'Manual/Sentiment';
      if (!byReason.has(key)) byReason.set(key, []);
      byReason.get(key)!.push(t);
    }
    return Array.from(byReason.entries()).map(([reason, list]) => ({
      reason,
      count: list.length,
      avgReturn: Number((list.reduce((s, t) => s + t.realized_pnl_pct, 0) / list.length).toFixed(2)),
      reversedCount: list.filter((t) => t.reversed_after_exit).length,
    }));
  }, [closedTrades]);

  return (
    <div className="space-y-5">
      {onOpenVaudTax && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onOpenVaudTax}
            className="btn-pro-ghost px-3 py-1.5 text-xs"
          >
            <Landmark className="h-3.5 w-3.5 text-[#30D158]" />
            Vaud Tax (eCH-0196)
          </button>
        </div>
      )}
      {paperAnyCount > 0 && (
        <div
          className={`glass-panel flex flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-2.5 text-xs ${
            includePaperPreview ? '!border-[#A78BFA]/40 text-[#E9D5FF]' : 'text-[#A1A1AA]'
          }`}
        >
          <span>
            {includePaperPreview ? (
              <>
                <strong className="text-[#F5F5F7]">Paper Trades Included:</strong> Previewing analytics and allocation including {paperAnyCount} paper trade(s).
              </>
            ) : (
              <>
                {paperAnyCount} paper trade(s) are excluded from real portfolio equity and performance metrics.
              </>
            )}
          </span>
          <button
            type="button"
            onClick={toggleIncludePaperPreview}
            className="btn-pro-ghost px-3 py-1 text-xs"
          >
            {includePaperPreview ? 'Exclude Paper Trades' : 'Include Paper Trades'}
          </button>
        </div>
      )}

      {demoAnyCount > 0 && (
        <div
          className={`glass-panel flex flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-2.5 text-xs ${
            includeDemoPreview ? '!border-[#E5B84B]/35 text-[#E5B84B]' : 'text-[#A1A1AA]'
          }`}
        >
          <span>
            {includeDemoPreview ? (
              <>
                <strong className="text-[#F5F5F7]">Example Preview Mode:</strong> Showing analytics and Kelly Allocation preview including {demoAnyCount} demonstrative example trade(s).
              </>
            ) : (
              <>
                {demoAnyCount} demonstrative example trade(s) are excluded from portfolio equity and performance metrics.
              </>
            )}
          </span>
          <button
            type="button"
            onClick={toggleIncludeDemoPreview}
            className="btn-pro-ghost px-3 py-1 text-xs"
          >
            {includeDemoPreview ? 'Exclude Examples' : 'Preview with Example Trades'}
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <KpiCard
          title="Realized Swing P&L"
          value={formatMoney(kpis.totalPnl, baseCurrency, true)}
          sub={`${kpis.count} closed trades`}
          tone={kpis.totalPnl >= 0 ? 'good' : 'bad'}
          icon={<TrendingUp className="h-4 w-4" />}
          blurred={blurPnl}
        />
        <KpiCard
          title="Win Rate"
          value={`${kpis.winRate.toFixed(1)}%`}
          sub={`Profit Factor: ${!Number.isFinite(kpis.profitFactor) ? '∞' : kpis.profitFactor.toFixed(2)}`}
          tone={kpis.winRate >= 50 ? 'good' : 'warn'}
          icon={<Award className="h-4 w-4" />}
        />
        <KpiCard
          title="Avg Expectancy"
          value={`${kpis.avgR >= 0 ? '+' : ''}${kpis.avgR.toFixed(2)}R`}
          sub="Per closed setup"
          tone={kpis.avgR >= 0 ? 'good' : 'bad'}
          icon={<TrendingUp className="h-4 w-4" />}
        />
        <KpiCard
          title="Avg Days Held"
          value={`${kpis.avgDays.toFixed(1)}d`}
          sub="Target: 3d – 45d"
          tone="neutral"
          icon={<Clock className="h-4 w-4" />}
        />
        <KpiCard
          title="Sold Too Early"
          value={`${kpis.soldEarlyCount}`}
          sub="Patience check flags"
          tone={kpis.soldEarlyCount > 0 ? 'warn' : 'good'}
          icon={<Clock className="h-4 w-4" />}
        />
        <KpiCard
          title="Reversed After Exit"
          value={`${kpis.reversedAfterCount}`}
          sub="Stopped/exited too tight"
          tone={kpis.reversedAfterCount > 0 ? 'bad' : 'good'}
          icon={<RotateCcw className="h-4 w-4" />}
        />
      </div>

      {processSummary.reviewed > 0 && (
        <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 text-xs">
          <div className="flex items-center gap-2.5">
            <ClipboardCheck className="h-4 w-4 text-[#A1A1AA]" />
            <div>
              <span className="font-semibold text-[#F5F5F7]">
                Process Adherence: {processSummary.processScorePct}%
              </span>
              <span className="ml-2 text-[#8E8E93]">
                ({processSummary.reviewed}/{processSummary.total} closed trades rated in Monthly Review)
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] tabular-nums">
            <span className="text-[#30D158]">
              Disciplined Win: <strong>{processSummary.disciplinedWins}</strong>
            </span>
            <span className="text-[#64D2FF]">
              Disciplined Loss: <strong>{processSummary.disciplinedLosses}</strong>
            </span>
            <span className="text-[#E5B84B]">
              Lucky Win: <strong>{processSummary.luckyWins}</strong>
            </span>
            <span className="text-[#FF6961]">
              Unforced Error: <strong>{processSummary.unforcedErrors}</strong>
            </span>
            <span className="border-l border-white/10 pl-3 text-[#A1A1AA]">
              Avg R Followed:{' '}
              <strong className="text-[#F5F5F7]">
                {processSummary.avgRFollowed !== null
                  ? `${processSummary.avgRFollowed >= 0 ? '+' : ''}${processSummary.avgRFollowed.toFixed(2)}R`
                  : '—'}
              </strong>{' '}
              vs. Broke:{' '}
              <strong className="text-[#F5F5F7]">
                {processSummary.avgRBroke !== null
                  ? `${processSummary.avgRBroke >= 0 ? '+' : ''}${processSummary.avgRBroke.toFixed(2)}R`
                  : '—'}
              </strong>
            </span>
          </div>
        </div>
      )}

      {/* Row 1: Equity Curve + Allocation Donut */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="glass-panel rounded-xl p-5 lg:col-span-8">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
                Cumulative Swing Equity Curve
              </h3>
              <p className="text-xs text-[#8E8E93]">
                Realized portfolio growth across closed swing trades
                {benchmarkComparison.matchedCount > 0 ? ` vs ${benchmarkTicker}` : ''}
              </p>
            </div>
            {closedTrades.length > 0 && (
              <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] text-[#A1A1AA]">
                {benchmarkLoading
                  ? `Loading ${benchmarkTicker}...`
                  : benchmarkComparison.matchedCount > 0
                  ? `vs ${benchmarkTicker} (${benchmarkComparison.matchedCount}/${closedTrades.length} matched)`
                  : benchmarkData?.warning
                  ? `${benchmarkTicker} offline`
                  : `${benchmarkTicker} unavailable`}
              </span>
            )}
          </div>
          <div className="h-64 w-full">
            {closedTrades.length === 0 ? (
              <div className="glass-subcard flex h-full items-center justify-center rounded-lg text-xs text-[#8E8E93]">
                Close your first swing trade to plot your cumulative equity curve.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={equityData}>
                  <defs>
                    <linearGradient id="eqGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="var(--chart-equity)" stopOpacity={0.22} />
                      <stop offset="95%" stopColor="var(--chart-equity)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" />
                  <XAxis dataKey="label" stroke="#8E8E93" fontSize={11} />
                  <YAxis
                    stroke="#8E8E93"
                    fontSize={11}
                    domain={['auto', 'auto']}
                    tick={{
                      fill: '#8E8E93',
                      fontSize: 11,
                      style: blurPortfolio ? { filter: 'blur(4px)', userSelect: 'none' } : undefined,
                    }}
                    tickFormatter={(v: number) =>
                      v < 0 ? `-${curPrefix}${Math.abs(v).toLocaleString()}` : `${curPrefix}${v.toLocaleString()}`
                    }
                  />
                  <Tooltip
                    content={<EquityChartTooltip baseCurrency={baseCurrency} blurred={blurPortfolio} />}
                    cursor={{ stroke: 'rgba(255, 255, 255, 0.2)', strokeDasharray: '3 3' }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Area
                    type="monotone"
                    dataKey="equity"
                    name={`Portfolio Equity (${curLabel})`}
                    stroke="var(--chart-equity)"
                    fill="url(#eqGrad)"
                    strokeWidth={2}
                  />
                  {benchmarkComparison.matchedCount > 0 && (
                    <Line
                      type="monotone"
                      dataKey="benchmarkEquity"
                      name={`If invested in ${benchmarkTicker}`}
                      stroke="#60A5FA"
                      strokeWidth={1.75}
                      strokeDasharray="4 4"
                      dot={false}
                      connectNulls
                    />
                  )}
                </ComposedChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="glass-panel relative z-20 rounded-xl p-5 lg:col-span-4">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">Current Kelly Allocation</h3>
            {isDemoAllocationPreview && (
              <span className="rounded border border-[#E5B84B]/35 bg-[#E5B84B]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#E5B84B]">
                Preview
              </span>
            )}
          </div>
          <p className="mb-2 text-xs text-[#8E8E93]">
            Target: {portfolio?.metrics.swingTargetPct ?? 55}% Swings / {portfolio?.metrics.etfTargetPct ?? 30}% ETFs / {portfolio?.metrics.cashTargetPct ?? 15}% Cash
          </p>
          {cashDeficitUsd < 0 && (
            <div className="mb-2 rounded-lg border border-[#FF453A]/35 bg-[#FF453A]/10 px-2.5 py-1 text-[11px] text-[#FF6961] tabular-nums">
              Over-allocated: Cash reserve is{' '}
              <span className={getBlurClass(blurPortfolio, 'sm')}>
                {formatMoney(cashDeficitUsd, baseCurrency)}
              </span>
            </div>
          )}
          <div
            ref={allocationBoxRef}
            className={`kelly-allocation-chart ${isSplitActive ? 'kelly-allocation-split' : ''} relative h-52 w-full select-none ${canSplitAny ? 'cursor-pointer' : ''}`}
            onMouseEnter={() => {
              if (canSplitAny) setAllocationHovered(true);
            }}
            onMouseLeave={() => {
              setAllocationHovered(false);
              setHoveredSector(null);
            }}
            onClick={() => {
              if (!canSplitAny) return;
              if (allocationPinned) {
                setAllocationPinned(false);
                setAllocationHovered(false);
                setHoveredSector(null);
              } else {
                setAllocationPinned(true);
              }
            }}
          >
            {isActiveTab ? (
              <KellyDonutSvg
                baseAllocationData={baseAllocationData}
                activeSwingStocks={activeSwingStocks}
                coreEtfs={coreEtfs}
                swingArc={swingArc}
                etfArc={etfArc}
                canSplitSwings={canSplitSwings}
                canSplitEtfs={canSplitEtfs}
                swingDeployedValue={swingDeployedValue}
                etfActualValue={etfActualValue}
                onSectorEnter={handleSectorEnter}
                onSectorLeave={handleSectorLeave}
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center">
                <div className="h-[134px] w-[134px] rounded-full border-[22px] border-white/[0.05]" />
              </div>
            )}
            {hoveredSector && (
              <AllocationOutwardBadge
                hovered={hoveredSector}
                total={allocationDenominator}
                baseCurrency={baseCurrency}
                blurred={blurPortfolio}
                isSplitActive={isSplitActive}
                hasSplitSwings={canSplitSwings}
                hasSplitEtfs={canSplitEtfs}
                containerWidth={containerWidth}
                containerRightToViewport={containerRightToViewport}
              />
            )}
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
              {isSplitActive ? (
                <>
                  <span className="text-[9px] font-medium uppercase tracking-wider text-[#30D158]">
                    {allocationPinned ? 'Locked' : 'Breakdown'}
                  </span>
                  {canSplitSwings && (
                    <span className="text-xs font-semibold text-[#F5F5F7] tabular-nums">
                      {activeSwingStocks.length} {activeSwingStocks.length === 1 ? 'Stock' : 'Stocks'}
                    </span>
                  )}
                  {canSplitEtfs && (
                    <span
                      className={
                        canSplitSwings
                          ? 'text-[10px] text-[#A1A1AA] tabular-nums'
                          : 'text-xs font-semibold text-[#F5F5F7] tabular-nums'
                      }
                    >
                      {coreEtfs.length} {coreEtfs.length === 1 ? 'ETF' : 'ETFs'}
                    </span>
                  )}
                  {!canSplitSwings && (
                    <span className="text-[10px] text-[#636366] tabular-nums">{etfPiePct}% ETFs</span>
                  )}
                </>
              ) : (
                <>
                  <span className="text-[10px] font-medium uppercase tracking-wider text-[#8E8E93]">
                    Swings
                  </span>
                  <span className="text-sm font-semibold text-[#F5F5F7] tabular-nums">
                    {activeSwingPiePct}%
                  </span>
                  <span className="text-[10px] text-[#636366] tabular-nums">
                    of {portfolio?.metrics.swingTargetPct ?? 55}% target
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Layout-stable HTML legend below chart so hovering never shifts the pie */}
          <div
            className={`mt-1 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] transition-opacity duration-150 ${
              hoveredSector && Math.sin((-hoveredSector.midAngle * Math.PI) / 180) > 0.45
                ? 'opacity-20'
                : 'opacity-100'
            }`}
          >
            {legendAllocationData.map((entry) => {
              const sharePct =
                allocationDenominator > 0
                  ? ((entry.value / allocationDenominator) * 100).toFixed(1)
                  : '0.0';
              return (
                <span key={entry.key} className="inline-flex items-center gap-1.5 text-[#D4D4D8] tabular-nums">
                  <span
                    className="inline-block h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: entry.color }}
                  />
                  <span
                    className={
                      entry.kind === 'swing_stock' || entry.kind === 'etf_holding'
                        ? 'font-medium text-[#F5F5F7]'
                        : ''
                    }
                  >
                    {entry.name}
                  </span>
                  <span className="text-[#8E8E93]">{sharePct}%</span>
                </span>
              );
            })}
          </div>
        </div>
      </div>

      {/* Row 1.25: Active Edge vs Benchmark + Costs, Slippage & Turnover */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="glass-panel rounded-xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Target className="h-4 w-4 text-[#60A5FA]" />
              <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
                Stock-Picking Edge vs {benchmarkTicker}
              </h3>
            </div>
            <div className="flex items-center gap-1.5">
              {!benchmarkComparison.isSampleReliable && benchmarkComparison.matchedCount > 0 && (
                <span className="rounded border border-[#E5B84B]/30 bg-[#E5B84B]/10 px-2 py-0.5 text-[10px] text-[#E5B84B]">
                  Early sample ({benchmarkComparison.matchedCount}/15 trades)
                </span>
              )}
              <span
                className={`rounded border px-2 py-0.5 text-[10px] font-medium ${
                  benchmarkComparison.irLabel === 'Top-Tier' || benchmarkComparison.irLabel === 'Solid Edge'
                    ? 'border-[#30D158]/30 bg-[#30D158]/10 text-[#30D158]'
                    : benchmarkComparison.irLabel === 'Modest Edge'
                    ? 'border-[#E5B84B]/30 bg-[#E5B84B]/10 text-[#E5B84B]'
                    : benchmarkComparison.irLabel === 'Trailing'
                    ? 'border-[#FF453A]/30 bg-[#FF453A]/10 text-[#FF6961]'
                    : 'border-white/10 bg-white/[0.04] text-[#8E8E93]'
                }`}
              >
                {benchmarkComparison.irLabel}
              </span>
            </div>
          </div>
          <p className="mt-1 text-xs text-[#8E8E93]">
            Measures whether your setups beat simply holding {benchmarkTicker} over the exact same days (after adjusting for beta).
          </p>

          {benchmarkComparison.matchedCount === 0 ? (
            <div className="glass-subcard mt-4 rounded-lg p-4 text-center text-xs text-[#8E8E93]">
              {benchmarkLoading
                ? `Fetching ${benchmarkTicker} history...`
                : closedTrades.length === 0
                ? `Close swing trades to compare your stock-picking alpha against ${benchmarkTicker}.`
                : `No ${benchmarkTicker} price points matched your closed trade dates yet.`}
            </div>
          ) : (
            <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="glass-subcard rounded-lg p-3">
                <div className="text-[10px] text-[#8E8E93]">Avg vs {benchmarkTicker}</div>
                <div
                  className={`mt-1 text-base font-semibold tabular-nums ${
                    benchmarkComparison.avgActiveReturnPct >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                  }`}
                >
                  {formatPct(benchmarkComparison.avgActiveReturnPct, true)}
                </div>
                <div className="mt-0.5 text-[10px] text-[#636366]">
                  Market avg: {formatPct(benchmarkComparison.avgBenchmarkReturnPct, true)}
                </div>
              </div>
              <div className="glass-subcard rounded-lg p-3">
                <div className="text-[10px] text-[#8E8E93]">Beta-Adj. Alpha</div>
                <div
                  className={`mt-1 text-base font-semibold tabular-nums ${
                    benchmarkComparison.avgAlphaPct >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                  }`}
                >
                  {formatPct(benchmarkComparison.avgAlphaPct, true)}
                </div>
                <div className="mt-0.5 text-[10px] text-[#636366]">
                  Positive: {benchmarkComparison.positiveAlphaRatePct.toFixed(0)}%
                </div>
              </div>
              <div className="glass-subcard rounded-lg p-3">
                <div className="text-[10px] text-[#8E8E93]">Beat Market Rate</div>
                <div className="mt-1 text-base font-semibold text-[#F5F5F7] tabular-nums">
                  {benchmarkComparison.beatBenchmarkRatePct.toFixed(1)}%
                </div>
                <div className="mt-0.5 text-[10px] text-[#636366]">
                  {benchmarkComparison.matchedCount} matched trades
                </div>
              </div>
              <div className="glass-subcard rounded-lg p-3">
                <div className="text-[10px] text-[#8E8E93]">Information Ratio</div>
                <div
                  className={`mt-1 text-base font-semibold tabular-nums ${
                    (benchmarkComparison.informationRatio ?? 0) >= 0.5
                      ? 'text-[#30D158]'
                      : (benchmarkComparison.informationRatio ?? 0) > 0
                      ? 'text-[#E5B84B]'
                      : 'text-[#A1A1AA]'
                  }`}
                >
                  {benchmarkComparison.informationRatio !== null
                    ? benchmarkComparison.informationRatio.toFixed(2)
                    : '—'}
                </div>
                <div className="mt-0.5 text-[10px] text-[#636366]">
                  {benchmarkComparison.tStat !== null ? `t-stat: ${benchmarkComparison.tStat.toFixed(2)}` : 'Target ≥ 0.50'}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="glass-panel rounded-xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Receipt className="h-4 w-4 text-[#A1A1AA]" />
              <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
                Trading Costs, Slippage &amp; Breadth
              </h3>
            </div>
            <span className="rounded border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] text-[#A1A1AA] tabular-nums">
              {breadthStats.independentBets} independent {breadthStats.independentBets === 1 ? 'bet' : 'bets'} / {breadthStats.totalTrades} trades
            </span>
          </div>
          <p className="mt-1 text-xs text-[#8E8E93]">
            Tracks how much commissions, entry slippage, and correlated overlapping trades eat into your edge.
          </p>

          <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="glass-subcard rounded-lg p-3">
              <div className="text-[10px] text-[#8E8E93]">Net P&amp;L (After Fees)</div>
              <div
                className={`mt-1 text-base font-semibold tabular-nums ${
                  costStats.totalNetPnlBase >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                }`}
              >
                <span className={getBlurClass(blurPnl, 'md')}>
                  {formatMoney(costStats.totalNetPnlBase, baseCurrency, true)}
                </span>
              </div>
              <div className="mt-0.5 text-[10px] text-[#636366] tabular-nums">
                Gross:{' '}
                <span className={getBlurClass(blurPnl, 'sm')}>
                  {formatMoney(costStats.totalGrossPnlBase, baseCurrency, true)}
                </span>
              </div>
            </div>
            <div className="glass-subcard rounded-lg p-3">
              <div className="text-[10px] text-[#8E8E93]">Commissions &amp; Fees</div>
              <div className="mt-1 text-base font-semibold text-[#F5F5F7] tabular-nums">
                {formatMoney(costStats.allOpenAndClosedFeesBase, baseCurrency)}
              </div>
              <div className="mt-0.5 text-[10px] text-[#636366]">
                {costStats.feeDragPct !== null ? `${costStats.feeDragPct}% of gross profit` : 'Closed + open fees'}
              </div>
            </div>
            <div className="glass-subcard rounded-lg p-3">
              <div className="text-[10px] text-[#8E8E93]">Avg Entry Slippage</div>
              <div
                className={`mt-1 text-base font-semibold tabular-nums ${
                  costStats.avgSlippagePct === null
                    ? 'text-[#A1A1AA]'
                    : costStats.avgSlippagePct > 0.25
                    ? 'text-[#E5B84B]'
                    : 'text-[#30D158]'
                }`}
              >
                {costStats.avgSlippagePct !== null ? formatPct(costStats.avgSlippagePct, true) : '—'}
              </div>
              <div className="mt-0.5 text-[10px] text-[#636366]">
                {costStats.slippageSampleCount > 0
                  ? `${costStats.slippageSampleCount} planned entries`
                  : 'Log Planned Entry to track'}
              </div>
            </div>
            <div className="glass-subcard rounded-lg p-3">
              <div className="text-[10px] text-[#8E8E93]">Annualized Turnover</div>
              <div className="mt-1 text-base font-semibold text-[#F5F5F7] tabular-nums">
                {costStats.annualizedTurnoverX.toFixed(1)}x
              </div>
              <div className="mt-0.5 text-[10px] text-[#636366]">
                {breadthStats.overlapCount > 0
                  ? `${breadthStats.overlapCount} correlated overlap`
                  : `${breadthStats.annualizedBreadth}/yr breadth`}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Row 1.5: Sector & Individual Stock Attribution + Leaderboard */}
      <SectorStockAnalytics trades={eligibleTrades} baseCurrency={baseCurrency} />

      {/* Row 2: Entry Line Performance & DD Score Comparison */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="glass-panel rounded-xl p-5">
          <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
            Win Rate &amp; Avg Return by Entry Line
          </h3>
          <p className="mb-3 text-xs text-[#8E8E93]">
            Validates &ldquo;riskier when buying on Safe Line, higher edge on HTF/LTF confluence&rdquo;
          </p>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={entryLineData}>
                <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
                <XAxis dataKey="name" stroke="#8E8E93" fontSize={11} />
                <YAxis stroke="#8E8E93" fontSize={11} />
                <Tooltip
                  contentStyle={TOOLTIP_STYLE}
                  itemStyle={TOOLTIP_ITEM_STYLE}
                  labelStyle={TOOLTIP_LABEL_STYLE}
                  cursor={{ fill: 'rgba(255, 255, 255, 0.03)' }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <ReferenceLine y={0} stroke="rgba(255,255,255,0.16)" />
                <Bar dataKey="winRate" name="Win Rate (%)" fill="#30D158" radius={[4, 4, 0, 0]} />
                <Bar dataKey="avgReturn" name="Avg Return (%)" fill="#D4D4D8" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="glass-panel rounded-xl p-5">
          <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
            DD Score Performance: ≥ 6 (Holdable) vs &lt; 6 (Momentum)
          </h3>
          <p className="mb-3 text-xs text-[#8E8E93]">
            Comparing profitability &amp; hold duration between fundamental holds and short-term momentum plays
          </p>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={ddBucketData}>
                <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
                <XAxis dataKey="name" stroke="#8E8E93" fontSize={11} />
                <YAxis stroke="#8E8E93" fontSize={11} />
                <Tooltip
                  contentStyle={TOOLTIP_STYLE}
                  itemStyle={TOOLTIP_ITEM_STYLE}
                  labelStyle={TOOLTIP_LABEL_STYLE}
                  formatter={(value: unknown, name: unknown) => {
                    const label = String(name || '');
                    const num = Number(value) || 0;
                    if (label.includes('Days')) return [`${num.toFixed(1)}d`, label];
                    return [`${num.toFixed(1)}%`, label];
                  }}
                  cursor={{ fill: 'rgba(255, 255, 255, 0.03)' }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <ReferenceLine y={0} stroke="rgba(255,255,255,0.16)" />
                <Bar dataKey="winRate" name="Win Rate (%)" fill="#30D158" radius={[4, 4, 0, 0]} />
                <Bar dataKey="avgReturn" name="Avg Return (%)" fill="#D4D4D8" radius={[4, 4, 0, 0]} />
                <Bar dataKey="avgDays" name="Avg Days Held" fill="#71717A" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Row 3: Holding Period Distribution & Exit Rule Efficiency */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="glass-panel rounded-xl p-5">
          <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
            Holding Period Distribution (3 – 45 Days vs % Return)
          </h3>
          <p className="mb-3 text-xs text-[#8E8E93]">
            Find your optimal swing sweet spot between the 3-day minimum and 6-week cap
          </p>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart>
                <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
                <XAxis type="number" dataKey="days" name="Days Held" domain={[0, 50]} stroke="#8E8E93" fontSize={11} />
                <YAxis type="number" dataKey="returnPct" name="Return %" stroke="#8E8E93" fontSize={11} />
                <ZAxis range={[90, 90]} />
                <Tooltip
                  content={<HoldingScatterTooltip baseCurrency={baseCurrency} blurred={blurPnl} />}
                  cursor={{ stroke: 'rgba(255, 255, 255, 0.2)', strokeDasharray: '3 3' }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <ReferenceLine x={3} stroke="#636366" strokeDasharray="3 3" />
                <ReferenceLine x={45} stroke="#A1A1AA" strokeDasharray="3 3" />
                <ReferenceLine y={0} stroke="rgba(255,255,255,0.16)" />
                <Scatter name="Winning Trades" data={holdingScatter.wins} fill="#30D158" />
                <Scatter name="Losing Trades" data={holdingScatter.losses} fill="#FF453A" />
                {holdingScatter.breakeven.length > 0 && (
                  <Scatter name="Breakeven" data={holdingScatter.breakeven} fill="#A1A1AA" />
                )}
              </ScatterChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="glass-panel rounded-xl p-5">
          <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
            Exit Rule Efficiency &amp; Reversal Warning Signs
          </h3>
          <p className="mb-3 text-xs text-[#8E8E93]">
            Trade count &amp; avg return per exit trigger (EMA reversal rules vs stop-loss vs TP)
          </p>
          <div className="h-64 w-full">
            {exitRuleData.length === 0 ? (
              <div className="glass-subcard flex h-full items-center justify-center rounded-lg text-xs text-[#8E8E93]">
                No closed trades yet to evaluate exit rules.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={exitRuleData}>
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
                  <XAxis dataKey="reason" stroke="#8E8E93" fontSize={11} />
                  <YAxis stroke="#8E8E93" fontSize={11} />
                  <Tooltip
                    contentStyle={TOOLTIP_STYLE}
                    itemStyle={TOOLTIP_ITEM_STYLE}
                    labelStyle={TOOLTIP_LABEL_STYLE}
                    formatter={(value: unknown, name: unknown) => {
                      const label = String(name || '');
                      const num = Number(value) || 0;
                      if (label.includes('%')) return [`${num.toFixed(2)}%`, label];
                      return [String(num), label];
                    }}
                    cursor={{ fill: 'rgba(255, 255, 255, 0.03)' }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <ReferenceLine y={0} stroke="rgba(255,255,255,0.16)" />
                  <Bar dataKey="count" name="Trades" fill="#71717A" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="avgReturn" name="Avg Return (%)" fill="#30D158" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="reversedCount" name="Reversed After Exit" fill="#FF453A" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </div>

      {/* Row 3.5: Signal Scorecard & Holding Window Breakdown */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="glass-panel rounded-xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Compass className="h-4 w-4 text-[#30D158]" />
              <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
                Signal Scorecard (What Predicts Winners)
              </h3>
            </div>
            {closedTrades.length < 15 && (
              <span className="rounded border border-[#E5B84B]/30 bg-[#E5B84B]/10 px-2 py-0.5 text-[10px] text-[#E5B84B]">
                Need 15+ closed trades for reliable IC ({closedTrades.length}/15)
              </span>
            )}
          </div>
          <p className="mt-1 mb-3 text-xs text-[#8E8E93]">
            Measures how strongly each pre-trade checklist input correlates (Information Coefficient) with your final R-multiple.
          </p>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.08] text-[10px] uppercase tracking-wider text-[#8E8E93]">
                  <th className="py-2 pr-2 font-medium">Signal</th>
                  <th className="px-2 py-2 text-right font-medium">Corr (IC)</th>
                  <th className="px-2 py-2 text-right font-medium">Top vs Bottom R</th>
                  <th className="py-2 pl-2 text-right font-medium">Verdict</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] tabular-nums">
                {signalScorecard.map((row) => (
                  <tr key={row.key}>
                    <td className="py-2 pr-2 font-medium text-[#E4E4E7]">
                      {row.label}
                      <span className="ml-1.5 text-[10px] text-[#636366]">({row.sampleSize})</span>
                    </td>
                    <td
                      className={`px-2 py-2 text-right font-semibold ${
                        row.icR === null
                          ? 'text-[#636366]'
                          : row.icR >= 0.05
                          ? 'text-[#30D158]'
                          : row.icR <= -0.05
                          ? 'text-[#FF453A]'
                          : 'text-[#A1A1AA]'
                      }`}
                    >
                      {row.icR !== null ? `${row.icR >= 0 ? '+' : ''}${row.icR.toFixed(2)}` : '—'}
                    </td>
                    <td className="px-2 py-2 text-right text-[#A1A1AA]">
                      {row.highAvgR !== null && row.lowAvgR !== null
                        ? `${row.highAvgR >= 0 ? '+' : ''}${row.highAvgR.toFixed(2)}R vs ${row.lowAvgR >= 0 ? '+' : ''}${row.lowAvgR.toFixed(2)}R`
                        : '—'}
                    </td>
                    <td className="py-2 pl-2 text-right">
                      <span
                        className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                          row.verdict === 'Strong' || row.verdict === 'Helpful'
                            ? 'border-[#30D158]/30 bg-[#30D158]/10 text-[#30D158]'
                            : row.verdict === 'Drag'
                            ? 'border-[#FF453A]/30 bg-[#FF453A]/10 text-[#FF6961]'
                            : 'border-white/10 bg-white/[0.04] text-[#A1A1AA]'
                        }`}
                      >
                        {row.verdict}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="glass-panel rounded-xl p-5">
          <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
            Holding Window Breakdown (3d – 6w Horizon Check)
          </h3>
          <p className="mb-3 text-xs text-[#8E8E93]">
            Checks whether cutting under 3 days or holding past 45 days hurts your win rate and R-multiple
          </p>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={holdingBuckets}>
                <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
                <XAxis dataKey="label" stroke="#8E8E93" fontSize={10} />
                <YAxis stroke="#8E8E93" fontSize={11} />
                <Tooltip
                  contentStyle={TOOLTIP_STYLE}
                  itemStyle={TOOLTIP_ITEM_STYLE}
                  labelStyle={TOOLTIP_LABEL_STYLE}
                  formatter={(value: unknown, name: unknown) => {
                    const label = String(name || '');
                    const num = Number(value) || 0;
                    if (label.includes('R')) return [`${num >= 0 ? '+' : ''}${num.toFixed(2)}R`, label];
                    return [`${num.toFixed(1)}%`, label];
                  }}
                  cursor={{ fill: 'rgba(255, 255, 255, 0.03)' }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <ReferenceLine y={0} stroke="rgba(255,255,255,0.16)" />
                <Bar dataKey="winRate" name="Win Rate (%)" fill="#30D158" radius={[4, 4, 0, 0]} />
                <Bar dataKey="avgReturnPct" name="Avg Return (%)" fill="#D4D4D8" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {holdingBuckets.map((b) => (
              <div key={b.key} className="glass-subcard rounded-lg px-2.5 py-2 text-[11px] tabular-nums">
                <div className="truncate font-medium text-[#D4D4D8]">{b.label}</div>
                <div className="mt-0.5 flex items-center justify-between text-[#8E8E93]">
                  <span>{b.trades} trades</span>
                  <span className={b.avgR >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'}>
                    {b.avgR >= 0 ? '+' : ''}{b.avgR.toFixed(2)}R
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Row 3.75: TP Zone & Rebound Zone Prediction Accuracy */}
      <ZoneAccuracyAnalytics trades={eligibleTrades} closedTrades={closedTrades} />

      {/* Insight Footer */}
      {closedTrades.some((t) => t.reversed_after_exit) && (
        <div className="glass-panel rounded-xl !border-[#FF453A]/35 bg-[#FF453A]/[0.07] p-4 text-xs text-[#D4D4D8]">
          <strong className="text-[#FF6961]">Patience &amp; Stop Audit:</strong>{' '}
          {closedTrades
            .filter((t) => t.reversed_after_exit)
            .map((t) => `${t.ticker} (${t.exit_reason || 'Manual/Sentiment'}, ${formatPct(t.realized_pnl_pct, true)})`)
            .join(', ')}{' '}
          reversed upward after exit. Check whether entry happened on a Safe Line instead of waiting for the lower HTF/LTF trendline.
        </div>
      )}
    </div>
  );
}

function KpiCard({
  title,
  value,
  sub,
  tone,
  icon,
  blurred = false,
}: {
  title: string;
  value: string;
  sub: string;
  tone: 'good' | 'bad' | 'warn' | 'neutral';
  icon: React.ReactNode;
  blurred?: boolean;
}) {
  const color =
    tone === 'good'
      ? 'text-[#30D158]'
      : tone === 'bad'
      ? 'text-[#FF453A]'
      : tone === 'warn'
      ? 'text-[#E5B84B]'
      : 'text-[#F5F5F7]';

  return (
    <div className="glass-panel glass-panel-hover rounded-xl p-4">
      <div className="flex items-center justify-between text-[11px] text-[#8E8E93]">
        <span>{title}</span>
        <span className="text-[#636366]">{icon}</span>
      </div>
      <div className={`mt-1.5 text-lg font-semibold tabular-nums ${color}`}>
        <span className={getBlurClass(blurred, 'hero')}>{value}</span>
      </div>
      <div className="mt-0.5 text-[11px] text-[#636366]">{sub}</div>
    </div>
  );
}
