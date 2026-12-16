import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Award, Layers, TrendingDown, TrendingUp, Trophy } from 'lucide-react';
import { getBlurClass, usePrivacy } from '../lib/privacy';
import {
  calcDaysHeld,
  formatMoney,
  formatPct,
  getCurrencyPrefix,
  getCurrencyShortLabel,
  toBaseAmount,
} from '../lib/strategy';
import type { Trade } from '../types/trading';

interface SectorStockAnalyticsProps {
  trades: Trade[];
  baseCurrency?: string;
}

type MetricKey = 'pnl' | 'returnPct';
type ScopeKey = 'closed' | 'all';
type LeaderboardMode = 'stocks' | 'sectors';
type SortKey = 'totalPnl' | 'returnPct' | 'winRate' | 'trades';

interface SectorRow {
  sector: string;
  tickers: string[];
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  totalPnl: number;
  totalCapital: number;
  returnPct: number;
  avgDays: number;
}

interface StockRow {
  ticker: string;
  companyName: string;
  sector: string;
  trades: number;
  openCount: number;
  wins: number;
  losses: number;
  winRate: number;
  totalPnl: number;
  totalCapital: number;
  returnPct: number;
  avgDays: number;
}

interface CustomTooltipPayloadItem<T> {
  payload?: T;
}

function getTradePnlBase(t: Trade): number {
  const nativePnl =
    t.status === 'CLOSED'
      ? t.realized_pnl_usd
      : t.realized_pnl_usd + (t.current_price - t.entry_price) * t.remaining_shares;
  return toBaseAmount(nativePnl, t.fx_rate_to_base);
}

function SectorChartTooltip({
  active,
  payload,
  baseCurrency,
  blurred,
}: {
  active?: boolean;
  payload?: CustomTooltipPayloadItem<SectorRow>[];
  baseCurrency: string;
  blurred?: boolean;
}) {
  if (!active || !payload?.length || !payload[0]?.payload) return null;
  const d = payload[0].payload;
  return (
    <div
      className="rounded-lg px-3.5 py-2.5 text-xs shadow-2xl"
      style={{
        backgroundColor: 'var(--tooltip-bg)',
        border: '1px solid var(--tooltip-border)',
        color: 'var(--tooltip-text)',
      }}
    >
      <div className="font-semibold text-[#F5F5F7]">{d.sector}</div>
      <div className="mt-1.5 space-y-1 tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Net P&amp;L:</span>
          <span
            className={`font-semibold ${d.totalPnl >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'} ${getBlurClass(Boolean(blurred), 'sm')}`}
          >
            {formatMoney(d.totalPnl, baseCurrency, true)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Return:</span>
          <span className={`font-semibold ${d.returnPct >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'}`}>
            {formatPct(d.returnPct, true)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Win Rate:</span>
          <span className="text-[#D4D4D8]">
            {d.winRate.toFixed(1)}% ({d.wins}W / {d.losses}L)
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Trades:</span>
          <span className="text-[#D4D4D8]">{d.trades}</span>
        </div>
      </div>
    </div>
  );
}

function StockChartTooltip({
  active,
  payload,
  baseCurrency,
  blurred,
}: {
  active?: boolean;
  payload?: CustomTooltipPayloadItem<StockRow>[];
  baseCurrency: string;
  blurred?: boolean;
}) {
  if (!active || !payload?.length || !payload[0]?.payload) return null;
  const d = payload[0].payload;
  return (
    <div
      className="rounded-lg px-3.5 py-2.5 text-xs shadow-2xl"
      style={{
        backgroundColor: 'var(--tooltip-bg)',
        border: '1px solid var(--tooltip-border)',
        color: 'var(--tooltip-text)',
      }}
    >
      <div className="flex items-center gap-2">
        <span className="font-semibold text-[#F5F5F7]">{d.ticker}</span>
        <span className="text-[11px] text-[#8E8E93]">{d.sector}</span>
      </div>
      {d.companyName && <div className="text-[11px] text-[#8E8E93]">{d.companyName}</div>}
      <div className="mt-1.5 space-y-1 tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Net P&amp;L:</span>
          <span
            className={`font-semibold ${d.totalPnl >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'} ${getBlurClass(Boolean(blurred), 'sm')}`}
          >
            {formatMoney(d.totalPnl, baseCurrency, true)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Return:</span>
          <span className={`font-semibold ${d.returnPct >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'}`}>
            {formatPct(d.returnPct, true)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Win Rate:</span>
          <span className="text-[#D4D4D8]">
            {d.winRate.toFixed(1)}% ({d.wins}W / {d.losses}L)
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Trades:</span>
          <span className="text-[#D4D4D8]">{d.trades}</span>
        </div>
      </div>
    </div>
  );
}

function RankBadge({ rank }: { rank: number }) {
  if (rank === 1) {
    return (
      <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[#F5F5F7] text-[11px] font-bold text-[#0A0A0C]">
        1
      </span>
    );
  }
  if (rank === 2) {
    return (
      <span className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-white/15 bg-white/15 text-[11px] font-semibold text-[#F5F5F7]">
        2
      </span>
    );
  }
  if (rank === 3) {
    return (
      <span className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-white/10 bg-white/[0.08] text-[11px] font-semibold text-[#D4D4D8]">
        3
      </span>
    );
  }
  return (
    <span className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-white/[0.06] bg-white/[0.03] text-[11px] font-medium text-[#8E8E93]">
      {rank}
    </span>
  );
}

export function SectorStockAnalytics({ trades, baseCurrency = 'USD' }: SectorStockAnalyticsProps) {
  const { blurPnl } = usePrivacy();
  const curPrefix = getCurrencyPrefix(baseCurrency);
  const curLabel = getCurrencyShortLabel(baseCurrency);
  const [metric, setMetric] = useState<MetricKey>('pnl');
  const [scope, setScope] = useState<ScopeKey>('closed');
  const [leaderboardMode, setLeaderboardMode] = useState<LeaderboardMode>('stocks');
  const [sortBy, setSortBy] = useState<SortKey>('totalPnl');

  const scopedTrades = useMemo(
    () => (scope === 'closed' ? trades.filter((t) => t.status === 'CLOSED') : trades),
    [trades, scope]
  );

  const sectorRows = useMemo<SectorRow[]>(() => {
    const groups = new Map<string, { label: string; list: Trade[] }>();
    for (const t of scopedTrades) {
      const label = (t.sector || 'Unassigned').trim() || 'Unassigned';
      const key = label.toLowerCase();
      if (!groups.has(key)) groups.set(key, { label, list: [] });
      groups.get(key)!.list.push(t);
    }

    const rows: SectorRow[] = [];
    for (const { label: sector, list } of groups.values()) {
      const tickers = Array.from(new Set(list.map((t) => t.ticker.trim().toUpperCase()))).sort();
      let wins = 0;
      let losses = 0;
      let totalPnl = 0;
      let totalCapital = 0;
      let totalDays = 0;

      for (const t of list) {
        const pnl = getTradePnlBase(t);
        if (pnl > 0) wins += 1;
        else if (pnl < 0) losses += 1;
        totalPnl += pnl;
        totalCapital += Math.max(0, toBaseAmount(t.position_size_usd, t.fx_rate_to_base));
        totalDays += calcDaysHeld(t.entry_date, t.exit_date);
      }

      const count = list.length;
      const decided = wins + losses;
      const winRate = decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : 0;
      const returnPct = totalCapital > 0 ? Number(((totalPnl / totalCapital) * 100).toFixed(2)) : 0;
      const avgDays = count > 0 ? Number((totalDays / count).toFixed(1)) : 0;

      rows.push({
        sector,
        tickers,
        trades: count,
        wins,
        losses,
        winRate,
        totalPnl: Number(totalPnl.toFixed(2)),
        totalCapital: Number(totalCapital.toFixed(2)),
        returnPct,
        avgDays,
      });
    }

    return rows;
  }, [scopedTrades]);

  const stockRows = useMemo<StockRow[]>(() => {
    const groups = new Map<string, Trade[]>();
    for (const t of scopedTrades) {
      const key = t.ticker.trim().toUpperCase();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(t);
    }

    const rows: StockRow[] = [];
    for (const [ticker, list] of groups.entries()) {
      let wins = 0;
      let losses = 0;
      let openCount = 0;
      let totalPnl = 0;
      let totalCapital = 0;
      let totalDays = 0;

      for (const t of list) {
        if (t.status !== 'CLOSED') openCount += 1;
        const pnl = getTradePnlBase(t);
        if (pnl > 0) wins += 1;
        else if (pnl < 0) losses += 1;
        totalPnl += pnl;
        totalCapital += Math.max(0, toBaseAmount(t.position_size_usd, t.fx_rate_to_base));
        totalDays += calcDaysHeld(t.entry_date, t.exit_date);
      }

      const count = list.length;
      const decided = wins + losses;
      const winRate = decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : 0;
      const returnPct = totalCapital > 0 ? Number(((totalPnl / totalCapital) * 100).toFixed(2)) : 0;
      const avgDays = count > 0 ? Number((totalDays / count).toFixed(1)) : 0;
      const firstWithName = list.find((t) => t.company_name?.trim());
      const firstWithSector = list.find((t) => t.sector?.trim());

      rows.push({
        ticker,
        companyName: firstWithName?.company_name?.trim() || '',
        sector: firstWithSector?.sector?.trim() || 'Unassigned',
        trades: count,
        openCount,
        wins,
        losses,
        winRate,
        totalPnl: Number(totalPnl.toFixed(2)),
        totalCapital: Number(totalCapital.toFixed(2)),
        returnPct,
        avgDays,
      });
    }

    return rows;
  }, [scopedTrades]);

  const metricKey = metric === 'pnl' ? 'totalPnl' : 'returnPct';

  const sortedSectorChartData = useMemo(
    () => [...sectorRows].sort((a, b) => b[metricKey] - a[metricKey]),
    [sectorRows, metricKey]
  );

  const sortedStockChartData = useMemo(
    () => [...stockRows].sort((a, b) => b[metricKey] - a[metricKey]),
    [stockRows, metricKey]
  );

  const sortedLeaderboardStocks = useMemo(
    () => [...stockRows].sort((a, b) => b[sortBy] - a[sortBy] || b.totalPnl - a.totalPnl),
    [stockRows, sortBy]
  );

  const sortedLeaderboardSectors = useMemo(
    () => [...sectorRows].sort((a, b) => b[sortBy] - a[sortBy] || b.totalPnl - a.totalPnl),
    [sectorRows, sortBy]
  );

  const activeLeaderboardRows =
    leaderboardMode === 'stocks' ? sortedLeaderboardStocks : sortedLeaderboardSectors;

  const maxAbsImpact = useMemo(() => {
    const valKey = sortBy === 'returnPct' ? 'returnPct' : 'totalPnl';
    return Math.max(1, ...activeLeaderboardRows.map((r) => Math.abs(r[valKey])));
  }, [activeLeaderboardRows, sortBy]);

  const pnlRankedRows = useMemo(
    () =>
      [...(leaderboardMode === 'stocks' ? stockRows : sectorRows)].sort(
        (a, b) => b.totalPnl - a.totalPnl || b.returnPct - a.returnPct
      ),
    [leaderboardMode, stockRows, sectorRows]
  );

  const topPerformer = pnlRankedRows[0] ?? null;
  const bottomLaggard =
    pnlRankedRows.length >= 2 ? pnlRankedRows[pnlRankedRows.length - 1] : null;

  const sectorChartHeight = Math.max(220, sortedSectorChartData.length * 46);
  const stockChartHeight = Math.max(220, sortedStockChartData.length * 44);

  return (
    <div className="space-y-4">
      {/* Controls Header Bar */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-xl px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.05] text-[#D4D4D8]">
            <Layers className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
              Sector &amp; Individual Stock Attribution
            </h3>
            <p className="text-xs text-[#8E8E93]">
              Compare performance across market sectors and individual tickers
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Metric Toggle */}
          <div className="flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5">
            <button
              type="button"
              onClick={() => setMetric('pnl')}
              className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-all ${
                metric === 'pnl'
                  ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                  : 'text-[#8E8E93] hover:text-[#F5F5F7]'
              }`}
            >
              Net P&amp;L ({curLabel})
            </button>
            <button
              type="button"
              onClick={() => setMetric('returnPct')}
              className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-all ${
                metric === 'returnPct'
                  ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                  : 'text-[#8E8E93] hover:text-[#F5F5F7]'
              }`}
            >
              Return (%)
            </button>
          </div>

          {/* Scope Toggle */}
          <div className="flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5">
            <button
              type="button"
              onClick={() => setScope('closed')}
              className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-all ${
                scope === 'closed'
                  ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                  : 'text-[#8E8E93] hover:text-[#F5F5F7]'
              }`}
            >
              Closed Only
            </button>
            <button
              type="button"
              onClick={() => setScope('all')}
              className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-all ${
                scope === 'all'
                  ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                  : 'text-[#8E8E93] hover:text-[#F5F5F7]'
              }`}
            >
              All (Incl. Open)
            </button>
          </div>
        </div>
      </div>

      {/* Side-by-Side Performance Graphs */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Sector Performance Chart */}
        <div className="glass-panel rounded-xl p-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h4 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
                Performance by Sector
              </h4>
              <p className="text-xs text-[#8E8E93]">
                {metric === 'pnl' ? `Cumulative Net P&L (${curLabel})` : 'Capital-weighted Return (%)'} per sector
              </p>
            </div>
            <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] text-[#A1A1AA] tabular-nums">
              {sortedSectorChartData.length} {sortedSectorChartData.length === 1 ? 'sector' : 'sectors'}
            </span>
          </div>

          {sortedSectorChartData.length === 0 ? (
            <div className="glass-subcard flex h-56 items-center justify-center rounded-lg text-xs text-[#8E8E93]">
              No {scope === 'closed' ? 'closed ' : ''}trades available to chart by sector.
            </div>
          ) : (
            <div style={{ height: `${sectorChartHeight}px`, width: '100%' }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={sortedSectorChartData}
                  layout="vertical"
                  margin={{ top: 6, right: 20, left: 8, bottom: 6 }}
                >
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" horizontal={false} />
                  <XAxis
                    type="number"
                    stroke="#8E8E93"
                    fontSize={11}
                    tick={{
                      fill: '#8E8E93',
                      fontSize: 11,
                      style: metric === 'pnl' && blurPnl ? { filter: 'blur(4px)', userSelect: 'none' } : undefined,
                    }}
                    tickFormatter={(v: number) =>
                      metric === 'pnl'
                        ? v < 0
                          ? `-${curPrefix}${Math.abs(v)}`
                          : `${curPrefix}${v}`
                        : `${v}%`
                    }
                  />
                  <YAxis
                    type="category"
                    dataKey="sector"
                    width={122}
                    stroke="#A1A1AA"
                    fontSize={11}
                    tickLine={false}
                  />
                  <Tooltip
                    content={<SectorChartTooltip baseCurrency={baseCurrency} blurred={blurPnl} />}
                    cursor={{ fill: 'rgba(255,255,255,0.03)' }}
                  />
                  <ReferenceLine x={0} stroke="rgba(255,255,255,0.2)" />
                  <Bar dataKey={metricKey} radius={[0, 4, 4, 0]} maxBarSize={24}>
                    {sortedSectorChartData.map((entry) => (
                      <Cell
                        key={entry.sector}
                        fill={
                          entry[metricKey] > 0
                            ? '#30D158'
                            : entry[metricKey] < 0
                            ? '#FF453A'
                            : '#8E8E93'
                        }
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Individual Stock Performance Chart */}
        <div className="glass-panel rounded-xl p-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h4 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
                Performance by Individual Stock
              </h4>
              <p className="text-xs text-[#8E8E93]">
                {metric === 'pnl' ? `Cumulative Net P&L (${curLabel})` : 'Capital-weighted Return (%)'} per ticker
              </p>
            </div>
            <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] text-[#A1A1AA] tabular-nums">
              {sortedStockChartData.length} {sortedStockChartData.length === 1 ? 'ticker' : 'tickers'}
            </span>
          </div>

          {sortedStockChartData.length === 0 ? (
            <div className="glass-subcard flex h-56 items-center justify-center rounded-lg text-xs text-[#8E8E93]">
              No {scope === 'closed' ? 'closed ' : ''}trades available to chart by ticker.
            </div>
          ) : (
            <div style={{ height: `${stockChartHeight}px`, width: '100%' }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={sortedStockChartData}
                  layout="vertical"
                  margin={{ top: 6, right: 20, left: 8, bottom: 6 }}
                >
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" horizontal={false} />
                  <XAxis
                    type="number"
                    stroke="#8E8E93"
                    fontSize={11}
                    tick={{
                      fill: '#8E8E93',
                      fontSize: 11,
                      style: metric === 'pnl' && blurPnl ? { filter: 'blur(4px)', userSelect: 'none' } : undefined,
                    }}
                    tickFormatter={(v: number) =>
                      metric === 'pnl'
                        ? v < 0
                          ? `-${curPrefix}${Math.abs(v)}`
                          : `${curPrefix}${v}`
                        : `${v}%`
                    }
                  />
                  <YAxis
                    type="category"
                    dataKey="ticker"
                    width={76}
                    stroke="#A1A1AA"
                    fontSize={11}
                    tickLine={false}
                  />
                  <Tooltip
                    content={<StockChartTooltip baseCurrency={baseCurrency} blurred={blurPnl} />}
                    cursor={{ fill: 'rgba(255,255,255,0.03)' }}
                  />
                  <ReferenceLine x={0} stroke="rgba(255,255,255,0.2)" />
                  <Bar dataKey={metricKey} radius={[0, 4, 4, 0]} maxBarSize={24}>
                    {sortedStockChartData.map((entry) => (
                      <Cell
                        key={entry.ticker}
                        fill={
                          entry[metricKey] > 0
                            ? '#30D158'
                            : entry[metricKey] < 0
                            ? '#FF453A'
                            : '#8E8E93'
                        }
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Performance Leaderboard */}
      <div className="glass-panel rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.05] text-[#D4D4D8]">
              <Trophy className="h-4 w-4" />
            </div>
            <div>
              <h4 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
                Performance Leaderboard
              </h4>
              <p className="text-xs text-[#8E8E93]">
                Ranked {leaderboardMode === 'stocks' ? 'individual tickers' : 'market sectors'} across{' '}
                {scope === 'closed' ? 'closed trades' : 'all active & closed positions'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Leaderboard Mode */}
            <div className="flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5">
              <button
                type="button"
                onClick={() => setLeaderboardMode('stocks')}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-all ${
                  leaderboardMode === 'stocks'
                    ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                    : 'text-[#8E8E93] hover:text-[#F5F5F7]'
                }`}
              >
                Stocks
              </button>
              <button
                type="button"
                onClick={() => setLeaderboardMode('sectors')}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-all ${
                  leaderboardMode === 'sectors'
                    ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                    : 'text-[#8E8E93] hover:text-[#F5F5F7]'
                }`}
              >
                Sectors
              </button>
            </div>

            {/* Sort Options */}
            <div className="flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5">
              {(
                [
                  { id: 'totalPnl', label: 'Net P&L' },
                  { id: 'returnPct', label: 'Return %' },
                  { id: 'winRate', label: 'Win Rate' },
                  { id: 'trades', label: 'Trades' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSortBy(opt.id)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-all ${
                    sortBy === opt.id
                      ? 'bg-white/[0.12] text-[#F5F5F7]'
                      : 'text-[#8E8E93] hover:text-[#F5F5F7]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Highlight Chips */}
        {pnlRankedRows.length >= 2 && topPerformer && (
          <div className="mt-3.5 flex flex-wrap items-center gap-2 text-xs">
            {topPerformer.totalPnl > 0 && (
              <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#30D158]/25 bg-[#30D158]/[0.07] px-3 py-1 text-[#30D158]">
                <TrendingUp className="h-3.5 w-3.5 shrink-0" />
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <span>Top Performer:</span>
                  <strong className="text-[#F5F5F7]">
                    {'ticker' in topPerformer ? topPerformer.ticker : topPerformer.sector}
                  </strong>
                  <span className="opacity-45">·</span>
                  <span className="font-medium">{formatPct(topPerformer.returnPct, true)}</span>
                  <span className="opacity-45">·</span>
                  <span className={getBlurClass(blurPnl, 'sm')}>
                    {formatMoney(topPerformer.totalPnl, baseCurrency, true)}
                  </span>
                </span>
              </div>
            )}

            {bottomLaggard && bottomLaggard.totalPnl < 0 && (
              <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#FF453A]/25 bg-[#FF453A]/[0.07] px-3 py-1 text-[#FF6961]">
                <TrendingDown className="h-3.5 w-3.5 shrink-0" />
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <span>Bottom Laggard:</span>
                  <strong className="text-[#F5F5F7]">
                    {'ticker' in bottomLaggard ? bottomLaggard.ticker : bottomLaggard.sector}
                  </strong>
                  <span className="opacity-45">·</span>
                  <span className="font-medium">{formatPct(bottomLaggard.returnPct, true)}</span>
                  <span className="opacity-45">·</span>
                  <span className={getBlurClass(blurPnl, 'sm')}>
                    {formatMoney(bottomLaggard.totalPnl, baseCurrency, true)}
                  </span>
                </span>
              </div>
            )}
          </div>
        )}

        {/* Leaderboard Table */}
        {activeLeaderboardRows.length === 0 ? (
          <div className="glass-subcard mt-4 flex flex-col items-center justify-center rounded-lg py-10 text-center text-xs text-[#8E8E93]">
            <Award className="mb-2 h-6 w-6 text-[#636366]" />
            No {scope === 'closed' ? 'closed ' : ''}trades match the current filter.
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.08] text-[11px] font-medium text-[#8E8E93]">
                  <th className="px-3 py-2.5">Rank</th>
                  <th className="px-3 py-2.5">{leaderboardMode === 'stocks' ? 'Stock' : 'Sector'}</th>
                  {leaderboardMode === 'sectors' && <th className="px-3 py-2.5">Tickers</th>}
                  <th className="px-3 py-2.5 text-center">Trades (W/L)</th>
                  <th className="px-3 py-2.5">Win Rate</th>
                  {leaderboardMode === 'stocks' && <th className="px-3 py-2.5 text-right">Avg Hold</th>}
                  <th className="px-3 py-2.5 text-right">Net P&amp;L ({curLabel})</th>
                  <th className="px-3 py-2.5 text-right">Return (%)</th>
                  <th className="w-32 px-3 py-2.5">Impact</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {leaderboardMode === 'stocks'
                  ? sortedLeaderboardStocks.map((row, idx) => {
                      const impactSource = sortBy === 'returnPct' ? row.returnPct : row.totalPnl;
                      const barWidth = Math.min(100, Math.round((Math.abs(impactSource) / maxAbsImpact) * 100));
                      return (
                        <tr key={row.ticker} className="transition-colors hover:bg-white/[0.035]">
                          <td className="px-3 py-3">
                            <RankBadge rank={idx + 1} />
                          </td>
                          <td className="px-3 py-3">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-[#F5F5F7]">{row.ticker}</span>
                              {row.openCount > 0 && (
                                <span className="rounded border border-white/10 bg-white/[0.05] px-1.5 py-0.5 text-[10px] font-medium text-[#30D158]">
                                  Open
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[#8E8E93]">
                              {row.companyName ? `${row.companyName} · ` : ''}
                              {row.sector}
                            </div>
                          </td>
                          <td className="px-3 py-3 text-center tabular-nums text-[#D4D4D8]">
                            {row.trades}{' '}
                            <span className="text-[11px] text-[#8E8E93]">
                              (<span className="text-[#30D158]">{row.wins}W</span>/
                              <span className="text-[#FF453A]">{row.losses}L</span>)
                            </span>
                          </td>
                          <td className="px-3 py-3 tabular-nums">
                            <div className="flex items-center gap-2">
                              <div className="h-1.5 w-14 overflow-hidden rounded-full bg-white/[0.08]">
                                <div
                                  className="h-full rounded-full bg-white/60"
                                  style={{ width: `${row.winRate}%` }}
                                />
                              </div>
                              <span className="text-[#D4D4D8]">{row.winRate.toFixed(0)}%</span>
                            </div>
                          </td>
                          <td className="px-3 py-3 text-right tabular-nums text-[#A1A1AA]">
                            {row.avgDays.toFixed(1)}d
                          </td>
                          <td
                            className={`px-3 py-3 text-right font-semibold tabular-nums ${
                              row.totalPnl >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                            }`}
                          >
                            <span className={getBlurClass(blurPnl, 'md')}>
                              {formatMoney(row.totalPnl, baseCurrency, true)}
                            </span>
                          </td>
                          <td
                            className={`px-3 py-3 text-right font-semibold tabular-nums ${
                              row.returnPct >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                            }`}
                          >
                            {formatPct(row.returnPct, true)}
                          </td>
                          <td className="px-3 py-3">
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                              <div
                                className={`h-full rounded-full ${
                                  impactSource >= 0 ? 'bg-[#30D158]' : 'bg-[#FF453A]'
                                }`}
                                style={{ width: `${barWidth}%` }}
                              />
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  : sortedLeaderboardSectors.map((row, idx) => {
                      const impactSource = sortBy === 'returnPct' ? row.returnPct : row.totalPnl;
                      const barWidth = Math.min(100, Math.round((Math.abs(impactSource) / maxAbsImpact) * 100));
                      return (
                        <tr key={row.sector} className="transition-colors hover:bg-white/[0.035]">
                          <td className="px-3 py-3">
                            <RankBadge rank={idx + 1} />
                          </td>
                          <td className="px-3 py-3">
                            <div className="font-semibold text-[#F5F5F7]">{row.sector}</div>
                            <div className="text-[11px] text-[#8E8E93]">Avg hold {row.avgDays.toFixed(1)}d</div>
                          </td>
                          <td className="px-3 py-3">
                            <div className="flex flex-wrap gap-1">
                              {row.tickers.map((tk) => (
                                <span
                                  key={tk}
                                  className="rounded border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] font-medium text-[#D4D4D8]"
                                >
                                  {tk}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="px-3 py-3 text-center tabular-nums text-[#D4D4D8]">
                            {row.trades}{' '}
                            <span className="text-[11px] text-[#8E8E93]">
                              (<span className="text-[#30D158]">{row.wins}W</span>/
                              <span className="text-[#FF453A]">{row.losses}L</span>)
                            </span>
                          </td>
                          <td className="px-3 py-3 tabular-nums">
                            <div className="flex items-center gap-2">
                              <div className="h-1.5 w-14 overflow-hidden rounded-full bg-white/[0.08]">
                                <div
                                  className="h-full rounded-full bg-white/60"
                                  style={{ width: `${row.winRate}%` }}
                                />
                              </div>
                              <span className="text-[#D4D4D8]">{row.winRate.toFixed(0)}%</span>
                            </div>
                          </td>
                          <td
                            className={`px-3 py-3 text-right font-semibold tabular-nums ${
                              row.totalPnl >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                            }`}
                          >
                            <span className={getBlurClass(blurPnl, 'md')}>
                              {formatMoney(row.totalPnl, baseCurrency, true)}
                            </span>
                          </td>
                          <td
                            className={`px-3 py-3 text-right font-semibold tabular-nums ${
                              row.returnPct >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                            }`}
                          >
                            {formatPct(row.returnPct, true)}
                          </td>
                          <td className="px-3 py-3">
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                              <div
                                className={`h-full rounded-full ${
                                  impactSource >= 0 ? 'bg-[#30D158]' : 'bg-[#FF453A]'
                                }`}
                                style={{ width: `${barWidth}%` }}
                              />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
