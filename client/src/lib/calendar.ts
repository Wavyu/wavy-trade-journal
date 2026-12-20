import { calcDaysHeld, calcUnrealizedPnl, toBaseAmount } from './strategy.ts';
import type { EntryLineType, Trade, TradeExecution } from '../types/trading';

export type CalendarColorMode = 'outcome' | 'sector' | 'entry_line';

export interface CalendarDay {
  iso: string;
  dayOfMonth: number;
  dayOfWeek: number; // 0 = Mon .. 6 = Sun
  inCurrentMonth: boolean;
  isWeekend: boolean;
  isToday: boolean;
}

export interface ExecutionPin {
  execution: TradeExecution;
  colIndex: number;
  isoDate: string;
}

export interface WeekBarSegment {
  trade: Trade;
  lane: number;
  startCol: number;
  endCol: number;
  spanCols: number;
  startsInWeek: boolean;
  endsInWeek: boolean;
  isOngoingEnd: boolean;
  daysHeld: number;
  returnPct: number;
  pnlUsd: number;
  executionsInWeek: ExecutionPin[];
}

export interface WeekSummary {
  closedPnlUsd: number;
  closedCount: number;
  peakConcurrent: number;
  peakDeployedUsd: number;
  peakPoolPct: number;
}

export interface CalendarWeek {
  weekKey: string;
  allDays: CalendarDay[];
  visibleDays: CalendarDay[];
  segments: WeekBarSegment[];
  laneCount: number;
  summary: WeekSummary;
}

export interface MonthDisciplineStats {
  adherencePct: number | null;
  holdableCount: number;
  momentumCount: number;
  topExitReason: { reason: string; count: number } | null;
  soldEarlyCount: number;
  reversedAfterCount: number;
}

export interface MonthSectorItem {
  sector: string;
  count: number;
  pct: number;
}

export interface MonthSummary {
  realizedPnlUsd: number;
  netR: number;
  avgR: number;
  closedCount: number;
  winCount: number;
  winRatePct: number;
  openedCount: number;
  avgDaysHeld: number;
  peakConcurrentInMonth: number;
  peakDeployedUsd: number;
  peakPoolPct: number;
  overlappingCount: number;
  closedTrades: Trade[];
  bestTrade: Trade | null;
  worstTrade: Trade | null;
  activeTradesInMonth: Trade[];
  activeUnrealizedPnlUsd: number;
  discipline: MonthDisciplineStats;
  sectorBreakdown: MonthSectorItem[];
}

export interface RecentMonthPnl {
  year: number;
  monthIndex0: number;
  monthKey: string;
  shortLabel: string;
  fullLabel: string;
  realizedPnlUsd: number;
  closedCount: number;
}

export interface CalendarMonthData {
  year: number;
  monthIndex0: number;
  monthKey: string;
  monthLabel: string;
  weeks: CalendarWeek[];
  summary: MonthSummary;
}

export interface TradePillTheme {
  accentHex: string;
  bgStyle: string;
  borderStyle: string;
  textClass: string;
  pnlClass: string;
}

const MS_PER_DAY = 86_400_000;

const SECTOR_PALETTE = [
  '#30D158',
  '#64D2FF',
  '#E5B84B',
  '#BF5AF2',
  '#5E5CE6',
  '#FF375F',
  '#40C8E0',
  '#FF9F0A',
];

const ENTRY_LINE_COLORS: Record<EntryLineType, string> = {
  HTF_LTF_CONFLUENCE: '#30D158',
  HTF_MIN: '#E5B84B',
  SAFE_LINE: '#FF453A',
  LTF_ONLY: '#64D2FF',
};

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseIsoToUtcMs(iso: string): number {
  const clean = iso.slice(0, 10);
  const [yStr, mStr, dStr] = clean.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return NaN;
  }
  return Date.UTC(y, m - 1, d);
}

export function formatUtcMsToIso(ms: number): string {
  const dt = new Date(ms);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysIso(iso: string, days: number): string {
  const ms = parseIsoToUtcMs(iso);
  if (!Number.isFinite(ms)) return iso.slice(0, 10);
  return formatUtcMsToIso(ms + days * MS_PER_DAY);
}

export function getMonthLabel(year: number, monthIndex0: number): string {
  const normalizedMonth = ((monthIndex0 % 12) + 12) % 12;
  return `${MONTH_NAMES[normalizedMonth]} ${year}`;
}

export function getEffectiveTradeSpan(
  trade: Trade,
  todayIso: string
): { startIso: string; endIso: string; isOngoing: boolean } {
  const startIso = (trade.entry_date || todayIso).slice(0, 10);
  if (trade.status === 'CLOSED' && trade.exit_date) {
    const rawExit = trade.exit_date.slice(0, 10);
    return {
      startIso,
      endIso: rawExit >= startIso ? rawExit : startIso,
      isOngoing: false,
    };
  }
  return {
    startIso,
    endIso: todayIso >= startIso ? todayIso : startIso,
    isOngoing: true,
  };
}

function getActiveDeployedUsd(trade: Trade): number {
  const nativeDeployed =
    trade.status === 'PARTIAL' && trade.remaining_shares > 0 && trade.entry_price > 0
      ? trade.remaining_shares * trade.entry_price
      : Number(trade.position_size_usd) || 0;
  return toBaseAmount(nativeDeployed, trade.fx_rate_to_base);
}

function getTradePerformance(trade: Trade): { pnlUsd: number; returnPct: number; daysHeld: number } {
  if (trade.status === 'CLOSED') {
    return {
      pnlUsd: trade.realized_pnl_usd,
      returnPct: trade.realized_pnl_pct,
      daysHeld: calcDaysHeld(trade.entry_date, trade.exit_date),
    };
  }
  const unreal = calcUnrealizedPnl(trade);
  const projectedPct =
    trade.status === 'PARTIAL' && trade.position_size_usd > 0
      ? Number(((unreal.totalProjectedUsd / trade.position_size_usd) * 100).toFixed(2))
      : unreal.pct;
  return {
    pnlUsd: unreal.totalProjectedUsd,
    returnPct: projectedPct,
    daysHeld: calcDaysHeld(trade.entry_date),
  };
}

function hashString(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i += 1) {
    h = (h * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

export function buildSectorColorMap(trades: Trade[]): Map<string, string> {
  const sectors = Array.from(
    new Set(
      trades
        .map((t) => (t.sector || 'Unassigned').trim())
        .filter(Boolean)
    )
  ).sort((a, b) => a.localeCompare(b));

  const map = new Map<string, string>();
  sectors.forEach((sector, idx) => {
    map.set(sector, SECTOR_PALETTE[idx % SECTOR_PALETTE.length]);
  });
  return map;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(161, 161, 170, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function getTradePillTheme(
  trade: Trade,
  colorMode: CalendarColorMode,
  sectorColorMap: Map<string, string>
): TradePillTheme {
  let accentHex = '#64D2FF';
  const perf = getTradePerformance(trade);

  if (colorMode === 'outcome') {
    if (trade.status === 'CLOSED') {
      accentHex =
        trade.realized_pnl_usd > 0
          ? '#30D158'
          : trade.realized_pnl_usd < 0
          ? '#FF453A'
          : '#8E8E93';
    } else {
      const hasWarning =
        trade.ema10_under_2days ||
        trade.ema21_failed_close ||
        trade.ema50_hit_magnet ||
        (trade.stop_loss_price > 0 && trade.current_price <= trade.stop_loss_price);
      accentHex = hasWarning ? '#FF453A' : '#64D2FF';
    }
  } else if (colorMode === 'sector') {
    const key = (trade.sector || 'Unassigned').trim();
    accentHex =
      sectorColorMap.get(key) ?? SECTOR_PALETTE[hashString(key) % SECTOR_PALETTE.length];
  } else {
    accentHex = ENTRY_LINE_COLORS[trade.entry_line_type] ?? '#A1A1AA';
  }

  return {
    accentHex,
    bgStyle: hexToRgba(accentHex, 0.13),
    borderStyle: hexToRgba(accentHex, 0.34),
    textClass: 'text-[#F5F5F7]',
    pnlClass:
      perf.pnlUsd > 0
        ? 'text-[#30D158]'
        : perf.pnlUsd < 0
        ? 'text-[#FF453A]'
        : 'text-[#A1A1AA]',
  };
}

export function buildCalendarMonth(
  year: number,
  monthIndex0: number,
  trades: Trade[],
  options: {
    includeWeekends: boolean;
    todayIso: string;
    swingTargetUsd: number;
    includeDemo?: boolean;
    includePaper?: boolean;
  }
): CalendarMonthData {
  const {
    includeWeekends,
    todayIso,
    swingTargetUsd,
    includeDemo = false,
    includePaper = false,
  } = options;
  const isTradeAllowed = (t: Trade) => (includeDemo || !t.is_demo) && (includePaper || !t.is_paper);
  const monthKey = `${year}-${String(monthIndex0 + 1).padStart(2, '0')}`;
  const firstDayMs = Date.UTC(year, monthIndex0, 1);
  const lastDayMs = Date.UTC(year, monthIndex0 + 1, 0);

  // Monday = 0 .. Sunday = 6
  const firstDowMon = (new Date(firstDayMs).getUTCDay() + 6) % 7;
  const lastDowMon = (new Date(lastDayMs).getUTCDay() + 6) % 7;

  const gridStartMs = firstDayMs - firstDowMon * MS_PER_DAY;
  const gridEndMs = lastDayMs + (6 - lastDowMon) * MS_PER_DAY;

  const tradeSpans = trades.map((trade) => ({
    trade,
    span: getEffectiveTradeSpan(trade, todayIso),
  }));

  const weeks: CalendarWeek[] = [];
  let prevWeekLanes = new Map<number, number>();

  for (let wkStartMs = gridStartMs; wkStartMs <= gridEndMs; wkStartMs += 7 * MS_PER_DAY) {
    const allDays: CalendarDay[] = [];
    for (let i = 0; i < 7; i += 1) {
      const dayMs = wkStartMs + i * MS_PER_DAY;
      const dt = new Date(dayMs);
      const iso = formatUtcMsToIso(dayMs);
      allDays.push({
        iso,
        dayOfMonth: dt.getUTCDate(),
        dayOfWeek: i,
        inCurrentMonth: dt.getUTCFullYear() === year && dt.getUTCMonth() === monthIndex0,
        isWeekend: i >= 5,
        isToday: iso === todayIso,
      });
    }

    const visibleDays = includeWeekends ? allDays : allDays.slice(0, 5);
    const visStartIso = visibleDays[0].iso;
    const visEndIso = visibleDays[visibleDays.length - 1].iso;
    const weekStartIso = allDays[0].iso;
    const weekEndIso = allDays[6].iso;

    const colByIso = new Map<string, number>();
    visibleDays.forEach((d, idx) => colByIso.set(d.iso, idx));

    const overlapping = tradeSpans
      .filter(({ span }) => span.startIso <= visEndIso && span.endIso >= visStartIso)
      .map(({ trade, span }) => {
        const clampedStart = span.startIso > visStartIso ? span.startIso : visStartIso;
        const clampedEnd = span.endIso < visEndIso ? span.endIso : visEndIso;

        const startCol = colByIso.get(clampedStart) ?? 0;
        const endCol = colByIso.get(clampedEnd) ?? visibleDays.length - 1;
        const prevLane = prevWeekLanes.get(trade.id);

        return {
          trade,
          span,
          startCol,
          endCol,
          spanCols: Math.max(1, endCol - startCol + 1),
          prevLane,
        };
      });

    overlapping.sort((a, b) => {
      const aCont = a.prevLane !== undefined ? 0 : 1;
      const bCont = b.prevLane !== undefined ? 0 : 1;
      if (aCont !== bCont) return aCont - bCont;
      if (a.prevLane !== undefined && b.prevLane !== undefined && a.prevLane !== b.prevLane) {
        return a.prevLane - b.prevLane;
      }
      if (a.startCol !== b.startCol) return a.startCol - b.startCol;
      if (a.spanCols !== b.spanCols) return b.spanCols - a.spanCols;
      return a.trade.id - b.trade.id;
    });

    const laneOccupancy: Array<boolean[]> = [];
    const ensureLane = (lane: number) => {
      while (laneOccupancy.length <= lane) {
        laneOccupancy.push(new Array(visibleDays.length).fill(false));
      }
    };
    const isLaneFree = (lane: number, startCol: number, endCol: number): boolean => {
      ensureLane(lane);
      for (let c = startCol; c <= endCol; c += 1) {
        if (laneOccupancy[lane][c]) return false;
      }
      return true;
    };
    const occupyLane = (lane: number, startCol: number, endCol: number) => {
      ensureLane(lane);
      for (let c = startCol; c <= endCol; c += 1) {
        laneOccupancy[lane][c] = true;
      }
    };

    const currentWeekLanes = new Map<number, number>();
    const segments: WeekBarSegment[] = [];

    for (const item of overlapping) {
      let chosenLane = -1;
      if (item.prevLane !== undefined && isLaneFree(item.prevLane, item.startCol, item.endCol)) {
        chosenLane = item.prevLane;
      } else {
        let candidate = 0;
        while (!isLaneFree(candidate, item.startCol, item.endCol)) {
          candidate += 1;
        }
        chosenLane = candidate;
      }

      occupyLane(chosenLane, item.startCol, item.endCol);
      currentWeekLanes.set(item.trade.id, chosenLane);

      const executionsInWeek: ExecutionPin[] = [];
      for (const ex of item.trade.executions || []) {
        const exIso = (ex.execution_date || '').slice(0, 10);
        if (!exIso || exIso < weekStartIso || exIso > weekEndIso) continue;
        let colIndex = colByIso.get(exIso);
        if (colIndex === undefined && !includeWeekends) {
          // Weekend execution in 5d mode clamps to Friday column if covered by this segment
          colIndex = 4;
        }
        if (colIndex !== undefined && colIndex >= item.startCol && colIndex <= item.endCol) {
          executionsInWeek.push({ execution: ex, colIndex, isoDate: exIso });
        }
      }

      const startsInWeek = item.span.startIso >= weekStartIso;
      const endsInWeek = item.span.endIso <= weekEndIso;
      const perf = getTradePerformance(item.trade);

      segments.push({
        trade: item.trade,
        lane: chosenLane,
        startCol: item.startCol,
        endCol: item.endCol,
        spanCols: item.spanCols,
        startsInWeek,
        endsInWeek,
        isOngoingEnd: item.span.isOngoing && endsInWeek && item.span.endIso === todayIso,
        daysHeld: perf.daysHeld,
        returnPct: perf.returnPct,
        pnlUsd: perf.pnlUsd,
        executionsInWeek,
      });
    }

    prevWeekLanes = currentWeekLanes;

    // Weekly summary across all 7 days of the week
    const closedInWeek = trades.filter((t) => {
      if (!isTradeAllowed(t) || t.status !== 'CLOSED' || !t.exit_date) return false;
      const exIso = t.exit_date.slice(0, 10);
      return exIso >= weekStartIso && exIso <= weekEndIso;
    });
    const closedPnlUsd = Number(
      closedInWeek.reduce((s, t) => s + toBaseAmount(t.realized_pnl_usd, t.fx_rate_to_base), 0).toFixed(2)
    );

    let peakConcurrent = 0;
    let peakDeployedUsd = 0;
    for (const day of allDays) {
      const activeToday = tradeSpans.filter(
        ({ trade, span }) => isTradeAllowed(trade) && span.startIso <= day.iso && span.endIso >= day.iso
      );
      if (activeToday.length > peakConcurrent) {
        peakConcurrent = activeToday.length;
      }
      const deployedToday = activeToday.reduce((sum, { trade }) => sum + getActiveDeployedUsd(trade), 0);
      if (deployedToday > peakDeployedUsd) {
        peakDeployedUsd = deployedToday;
      }
    }

    const peakPoolPct =
      swingTargetUsd > 0 ? Math.round((peakDeployedUsd / swingTargetUsd) * 100) : 0;

    weeks.push({
      weekKey: weekStartIso,
      allDays,
      visibleDays,
      segments,
      laneCount: laneOccupancy.length,
      summary: {
        closedPnlUsd,
        closedCount: closedInWeek.length,
        peakConcurrent,
        peakDeployedUsd,
        peakPoolPct,
      },
    });
  }

  // Monthly summary strictly for the target YYYY-MM month
  const monthStartIso = formatUtcMsToIso(firstDayMs);
  const monthEndIso = formatUtcMsToIso(lastDayMs);

  const closedInMonth = trades.filter((t) => {
    if (!isTradeAllowed(t) || t.status !== 'CLOSED' || !t.exit_date) return false;
    const exIso = t.exit_date.slice(0, 10);
    return exIso >= monthStartIso && exIso <= monthEndIso;
  });

  const realizedPnlUsd = Number(
    closedInMonth.reduce((s, t) => s + toBaseAmount(t.realized_pnl_usd, t.fx_rate_to_base), 0).toFixed(2)
  );
  const winCount = closedInMonth.filter((t) => t.realized_pnl_usd > 0).length;
  const winRatePct =
    closedInMonth.length > 0 ? Math.round((winCount / closedInMonth.length) * 100) : 0;

  const openedCount = trades.filter((t) => {
    if (!isTradeAllowed(t)) return false;
    const enIso = (t.entry_date || '').slice(0, 10);
    return enIso >= monthStartIso && enIso <= monthEndIso;
  }).length;

  const avgDaysHeld =
    closedInMonth.length > 0
      ? Math.round(
          closedInMonth.reduce((s, t) => s + calcDaysHeld(t.entry_date, t.exit_date), 0) /
            closedInMonth.length
        )
      : 0;

  let peakConcurrentInMonth = 0;
  let peakDeployedUsdInMonth = 0;
  for (let ms = firstDayMs; ms <= lastDayMs; ms += MS_PER_DAY) {
    const iso = formatUtcMsToIso(ms);
    const activeToday = tradeSpans.filter(
      ({ trade, span }) => isTradeAllowed(trade) && span.startIso <= iso && span.endIso >= iso
    );
    if (activeToday.length > peakConcurrentInMonth) {
      peakConcurrentInMonth = activeToday.length;
    }
    const deployedToday = activeToday.reduce(
      (sum, { trade }) => sum + getActiveDeployedUsd(trade),
      0
    );
    if (deployedToday > peakDeployedUsdInMonth) {
      peakDeployedUsdInMonth = deployedToday;
    }
  }

  const peakPoolPctInMonth =
    swingTargetUsd > 0 ? Math.round((peakDeployedUsdInMonth / swingTargetUsd) * 100) : 0;

  const closedTradesSorted = [...closedInMonth].sort((a, b) => {
    const aExit = (a.exit_date || '').slice(0, 10);
    const bExit = (b.exit_date || '').slice(0, 10);
    if (bExit !== aExit) return bExit.localeCompare(aExit);
    return b.id - a.id;
  });

  const netR = Number(
    closedInMonth.reduce((s, t) => s + (Number(t.r_multiple) || 0), 0).toFixed(2)
  );
  const avgR =
    closedInMonth.length > 0
      ? Number((netR / closedInMonth.length).toFixed(2))
      : 0;

  let bestTrade: Trade | null = null;
  let worstTrade: Trade | null = null;
  if (closedInMonth.length >= 1) {
    const byPnlDesc = [...closedInMonth].sort(
      (a, b) =>
        toBaseAmount(b.realized_pnl_usd, b.fx_rate_to_base) -
          toBaseAmount(a.realized_pnl_usd, a.fx_rate_to_base) || b.id - a.id
    );
    bestTrade = byPnlDesc[0];
    if (closedInMonth.length >= 2) {
      worstTrade = byPnlDesc[byPnlDesc.length - 1];
    }
  }

  const overlappingInMonth = tradeSpans
    .filter(
      ({ trade, span }) =>
        isTradeAllowed(trade) && span.startIso <= monthEndIso && span.endIso >= monthStartIso
    )
    .map(({ trade }) => trade);

  const activeTradesInMonth = overlappingInMonth
    .filter((t) => t.status !== 'CLOSED')
    .sort((a, b) => (b.entry_date || '').localeCompare(a.entry_date || '') || b.id - a.id);

  const activeUnrealizedPnlUsd = Number(
    activeTradesInMonth
      .reduce((sum, t) => sum + toBaseAmount(calcUnrealizedPnl(t).totalProjectedUsd, t.fx_rate_to_base), 0)
      .toFixed(2)
  );

  // Strategy discipline & patience metrics
  const openedInMonth = trades.filter((t) => {
    if (!isTradeAllowed(t)) return false;
    const enIso = (t.entry_date || '').slice(0, 10);
    return enIso >= monthStartIso && enIso <= monthEndIso;
  });

  let adherencePct: number | null = null;
  if (openedInMonth.length > 0) {
    const totalScore = openedInMonth.reduce((sum, t) => {
      let passed = 0;
      if (t.bounce_5pct_confirmed) passed += 1;
      if (t.below_vrvp_poc) passed += 1;
      if (t.below_3ema) passed += 1;
      if (t.rsi_14 <= 45) passed += 1;
      if (t.market_structure === 'BULLISH_ACCUM') passed += 1;
      return sum + (passed / 5) * 100;
    }, 0);
    adherencePct = Math.round(totalScore / openedInMonth.length);
  }

  const holdableCount = overlappingInMonth.filter((t) => t.dd_score >= 6).length;
  const momentumCount = overlappingInMonth.filter((t) => t.dd_score < 6).length;

  const exitReasonCounts = new Map<string, number>();
  for (const t of closedInMonth) {
    const r = (t.exit_reason || '').trim();
    if (!r) continue;
    exitReasonCounts.set(r, (exitReasonCounts.get(r) ?? 0) + 1);
  }
  let topExitReason: { reason: string; count: number } | null = null;
  for (const [reason, count] of exitReasonCounts.entries()) {
    if (!topExitReason || count > topExitReason.count) {
      topExitReason = { reason, count };
    }
  }

  const soldEarlyCount = closedInMonth.filter((t) => t.sold_too_early).length;
  const reversedAfterCount = closedInMonth.filter((t) => t.reversed_after_exit).length;

  // Sector breakdown across trades overlapping this month
  const sectorCounts = new Map<string, number>();
  for (const t of overlappingInMonth) {
    const sec = (t.sector || 'Unassigned').trim() || 'Unassigned';
    sectorCounts.set(sec, (sectorCounts.get(sec) ?? 0) + 1);
  }
  const sectorTotal = Math.max(1, overlappingInMonth.length);
  const sectorBreakdown: MonthSectorItem[] = Array.from(sectorCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([sector, count]) => ({
      sector,
      count,
      pct: Math.round((count / sectorTotal) * 100),
    }));

  const overlappingCount = tradeSpans.filter(
    ({ span }) => span.startIso <= monthEndIso && span.endIso >= monthStartIso
  ).length;

  return {
    year,
    monthIndex0,
    monthKey,
    monthLabel: getMonthLabel(year, monthIndex0),
    weeks,
    summary: {
      realizedPnlUsd,
      netR,
      avgR,
      closedCount: closedInMonth.length,
      winCount,
      winRatePct,
      openedCount,
      avgDaysHeld,
      peakConcurrentInMonth,
      peakDeployedUsd: Number(peakDeployedUsdInMonth.toFixed(2)),
      peakPoolPct: peakPoolPctInMonth,
      overlappingCount,
      closedTrades: closedTradesSorted,
      bestTrade,
      worstTrade,
      activeTradesInMonth,
      activeUnrealizedPnlUsd,
      discipline: {
        adherencePct,
        holdableCount,
        momentumCount,
        topExitReason,
        soldEarlyCount,
        reversedAfterCount,
      },
      sectorBreakdown,
    },
  };
}

export function buildRecentMonthsPnl(
  endYear: number,
  endMonthIndex0: number,
  trades: Trade[],
  count = 6,
  options: { includeDemo?: boolean; includePaper?: boolean } = {}
): RecentMonthPnl[] {
  const includeDemo = Boolean(options.includeDemo);
  const includePaper = Boolean(options.includePaper);
  const eligibleClosed = trades.filter(
    (t) =>
      (includeDemo || !t.is_demo) &&
      (includePaper || !t.is_paper) &&
      t.status === 'CLOSED' &&
      Boolean(t.exit_date)
  );
  const results: RecentMonthPnl[] = [];

  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const dt = new Date(Date.UTC(endYear, endMonthIndex0 - offset, 1));
    const y = dt.getUTCFullYear();
    const m0 = dt.getUTCMonth();
    const monthKey = `${y}-${String(m0 + 1).padStart(2, '0')}`;
    const fullLabel = getMonthLabel(y, m0);
    const shortLabel = fullLabel.slice(0, 3);

    const closedInM = eligibleClosed.filter((t) => (t.exit_date || '').slice(0, 7) === monthKey);
    const realizedPnlUsd = Number(
      closedInM.reduce((s, t) => s + toBaseAmount(t.realized_pnl_usd, t.fx_rate_to_base), 0).toFixed(2)
    );

    results.push({
      year: y,
      monthIndex0: m0,
      monthKey,
      shortLabel,
      fullLabel,
      realizedPnlUsd,
      closedCount: closedInM.length,
    });
  }

  return results;
}

export interface ParsedMonthQuery {
  year: number;
  monthIndex0: number | null;
  label: string;
}

const MONTH_ALIASES: Array<{ index0: number; full: string; tokens: string[] }> = [
  { index0: 0, full: 'January', tokens: ['jan', 'january'] },
  { index0: 1, full: 'February', tokens: ['feb', 'february'] },
  { index0: 2, full: 'March', tokens: ['mar', 'march'] },
  { index0: 3, full: 'April', tokens: ['apr', 'april'] },
  { index0: 4, full: 'May', tokens: ['may'] },
  { index0: 5, full: 'June', tokens: ['jun', 'june'] },
  { index0: 6, full: 'July', tokens: ['jul', 'july'] },
  { index0: 7, full: 'August', tokens: ['aug', 'august'] },
  { index0: 8, full: 'September', tokens: ['sep', 'sept', 'september'] },
  { index0: 9, full: 'October', tokens: ['oct', 'october'] },
  { index0: 10, full: 'November', tokens: ['nov', 'november'] },
  { index0: 11, full: 'December', tokens: ['dec', 'december'] },
];

function matchMonthName(token: string): number | null {
  const clean = token.replace(/[^a-z]/g, '').toLowerCase();
  if (clean.length < 3) return null;
  for (const m of MONTH_ALIASES) {
    if (m.tokens.includes(clean) || m.full.toLowerCase().startsWith(clean)) {
      return m.index0;
    }
  }
  return null;
}

function normalizeYearToken(rawYear: number): number | null {
  if (!Number.isFinite(rawYear)) return null;
  if (rawYear >= 1990 && rawYear <= 2100) return rawYear;
  if (rawYear >= 0 && rawYear <= 99) return 2000 + rawYear;
  return null;
}

export function parseMonthQuery(query: string, fallbackYear: number): ParsedMonthQuery | null {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return null;

  // 1. YYYY-MM or YYYY/M
  let m = /^(\d{4})[-/](\d{1,2})$/.exec(trimmed);
  if (m) {
    const year = Number(m[1]);
    const monthNum = Number(m[2]);
    if (year >= 1990 && year <= 2100 && monthNum >= 1 && monthNum <= 12) {
      return {
        year,
        monthIndex0: monthNum - 1,
        label: getMonthLabel(year, monthNum - 1),
      };
    }
  }

  // 2. MM/YYYY, MM-YYYY, or MM.YYYY
  m = /^(\d{1,2})[-/.](\d{4})$/.exec(trimmed);
  if (m) {
    const monthNum = Number(m[1]);
    const year = Number(m[2]);
    if (year >= 1990 && year <= 2100 && monthNum >= 1 && monthNum <= 12) {
      return {
        year,
        monthIndex0: monthNum - 1,
        label: getMonthLabel(year, monthNum - 1),
      };
    }
  }

  // 2b. Full Swiss/EU date DD.MM.YYYY (or DD/MM/YYYY, DD-MM-YYYY)
  m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(trimmed);
  if (m) {
    const dayNum = Number(m[1]);
    const monthNum = Number(m[2]);
    const year = Number(m[3]);
    if (
      dayNum >= 1 &&
      dayNum <= 31 &&
      monthNum >= 1 &&
      monthNum <= 12 &&
      year >= 1990 &&
      year <= 2100
    ) {
      return {
        year,
        monthIndex0: monthNum - 1,
        label: getMonthLabel(year, monthNum - 1),
      };
    }
  }

  // 3. Standalone 4-digit year (e.g. "2024")
  if (/^\d{4}$/.test(trimmed)) {
    const year = Number(trimmed);
    if (year >= 1990 && year <= 2100) {
      return { year, monthIndex0: null, label: String(year) };
    }
  }

  // 4. Tokenized month name + optional 2- or 4-digit year in either order
  const parts = trimmed.split(/[\s,.\-/]+/).filter(Boolean);
  if (parts.length === 1) {
    const mIdx = matchMonthName(parts[0]);
    if (mIdx !== null) {
      return {
        year: fallbackYear,
        monthIndex0: mIdx,
        label: getMonthLabel(fallbackYear, mIdx),
      };
    }
  } else if (parts.length === 2) {
    const mFirst = matchMonthName(parts[0]);
    const ySecond = /^\d{2,4}$/.test(parts[1]) ? normalizeYearToken(Number(parts[1])) : null;
    if (mFirst !== null && ySecond !== null) {
      return { year: ySecond, monthIndex0: mFirst, label: getMonthLabel(ySecond, mFirst) };
    }

    const yFirst = /^\d{2,4}$/.test(parts[0]) ? normalizeYearToken(Number(parts[0])) : null;
    const mSecond = matchMonthName(parts[1]);
    if (yFirst !== null && mSecond !== null) {
      return { year: yFirst, monthIndex0: mSecond, label: getMonthLabel(yFirst, mSecond) };
    }
  }

  return null;
}

export interface MonthActivityEntry {
  hasTrades: boolean;
  closedCount: number;
  realizedPnlUsd: number;
  activeCount: number;
}

export interface MonthJumpTarget {
  year: number;
  monthIndex0: number;
  label: string;
}

export interface MonthActivityMap {
  byMonth: Map<string, MonthActivityEntry>;
  years: number[];
  earliest: MonthJumpTarget | null;
  latest: MonthJumpTarget | null;
}

export function buildMonthActivityMap(
  trades: Trade[],
  todayIso: string,
  options: { includeDemo?: boolean; includePaper?: boolean } = {}
): MonthActivityMap {
  const includeDemo = Boolean(options.includeDemo);
  const includePaper = Boolean(options.includePaper);
  const byMonth = new Map<string, MonthActivityEntry>();
  const yearsSet = new Set<number>();
  let earliestIso = '';
  let latestIso = '';

  const ensureEntry = (key: string): MonthActivityEntry => {
    let entry = byMonth.get(key);
    if (!entry) {
      entry = { hasTrades: false, closedCount: 0, realizedPnlUsd: 0, activeCount: 0 };
      byMonth.set(key, entry);
    }
    return entry;
  };

  for (const t of trades) {
    if ((!includeDemo && t.is_demo) || (!includePaper && t.is_paper)) continue;
    const span = getEffectiveTradeSpan(t, todayIso);
    if (!earliestIso || span.startIso < earliestIso) earliestIso = span.startIso;
    const endCandidate = (t.exit_date || t.entry_date || span.endIso).slice(0, 10);
    if (!latestIso || endCandidate > latestIso) latestIso = endCandidate;

    const [sy, sm] = span.startIso.split('-').map(Number);
    const [ey, em] = span.endIso.split('-').map(Number);
    if (!Number.isFinite(sy) || !Number.isFinite(sm) || !Number.isFinite(ey) || !Number.isFinite(em)) {
      continue;
    }

    let curY = sy;
    let curM = sm - 1;
    const endTotal = ey * 12 + (em - 1);
    while (curY * 12 + curM <= endTotal) {
      const key = `${curY}-${String(curM + 1).padStart(2, '0')}`;
      yearsSet.add(curY);
      const entry = ensureEntry(key);
      entry.hasTrades = true;
      if (t.status !== 'CLOSED') {
        entry.activeCount += 1;
      }
      curM += 1;
      if (curM >= 12) {
        curM = 0;
        curY += 1;
      }
    }

    if (t.status === 'CLOSED' && t.exit_date) {
      const exKey = t.exit_date.slice(0, 7);
      const exY = Number(exKey.slice(0, 4));
      if (Number.isFinite(exY)) yearsSet.add(exY);
      const entry = ensureEntry(exKey);
      entry.hasTrades = true;
      entry.closedCount += 1;
      entry.realizedPnlUsd = Number(
        (entry.realizedPnlUsd + toBaseAmount(t.realized_pnl_usd, t.fx_rate_to_base)).toFixed(2)
      );
    }
  }

  const toTarget = (iso: string): MonthJumpTarget | null => {
    if (!iso) return null;
    const [y, m] = iso.split('-').map(Number);
    if (!Number.isFinite(y) || !Number.isFinite(m)) return null;
    return { year: y, monthIndex0: m - 1, label: getMonthLabel(y, m - 1) };
  };

  return {
    byMonth,
    years: Array.from(yearsSet).sort((a, b) => a - b),
    earliest: toTarget(earliestIso),
    latest: toTarget(latestIso),
  };
}
