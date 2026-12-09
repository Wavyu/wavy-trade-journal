import { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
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
import { Award, Clock, RotateCcw, TrendingUp } from 'lucide-react';
import { calcDaysHeld, formatDateEu, formatPct, formatUsd } from '../lib/strategy';
import { ENTRY_LINE_LABELS, type EntryLineType, type PortfolioSummary, type Trade } from '../types/trading';
import { SectorStockAnalytics } from './SectorStockAnalytics';

interface AnalyticsViewProps {
  trades: Trade[];
  portfolio: PortfolioSummary | null;
}

const TOOLTIP_STYLE = {
  backgroundColor: 'rgba(22, 22, 26, 0.94)',
  border: '1px solid rgba(255, 255, 255, 0.12)',
  borderRadius: '10px',
  fontSize: '12px',
  color: '#F5F5F7',
  boxShadow: '0 12px 32px rgba(0, 0, 0, 0.7)',
};

const TOOLTIP_ITEM_STYLE = { color: '#F5F5F7' };
const TOOLTIP_LABEL_STYLE = { color: '#F5F5F7', fontWeight: 600, marginBottom: '4px' };

interface AllocationPayloadItem {
  name?: string;
  value?: number;
  payload?: { name: string; value: number; color: string };
}

function AllocationTooltip({
  active,
  payload,
  total,
}: {
  active?: boolean;
  payload?: AllocationPayloadItem[];
  total: number;
}) {
  if (!active || !payload?.length) return null;
  const item = payload[0];
  const name = item.payload?.name || item.name || '';
  const val = Number(item.payload?.value ?? item.value ?? 0);
  const pct = total > 0 ? ((val / total) * 100).toFixed(1) : '0.0';
  return (
    <div style={TOOLTIP_STYLE} className="px-3.5 py-2.5">
      <div className="font-semibold text-[#F5F5F7]">{name}</div>
      <div className="mt-1 flex items-center justify-between gap-4 tabular-nums">
        <span className="text-[#8E8E93]">Value:</span>
        <span className="font-semibold text-[#F5F5F7]">{formatUsd(val)}</span>
      </div>
      <div className="flex items-center justify-between gap-4 tabular-nums">
        <span className="text-[#8E8E93]">Share:</span>
        <span className="text-[#A1A1AA]">{pct}%</span>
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
}: {
  active?: boolean;
  payload?: Array<{ payload?: HoldingPoint }>;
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
          <span className={`font-semibold ${d.returnPct >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'}`}>
            {formatPct(d.returnPct, true)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Realized P&amp;L:</span>
          <span className={`font-semibold ${d.pnl >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'}`}>
            {formatUsd(d.pnl, true)}
          </span>
        </div>
      </div>
    </div>
  );
}

export function AnalyticsView({ trades, portfolio }: AnalyticsViewProps) {
  const [includeDemoPreview, setIncludeDemoPreview] = useState(false);

  const demoAnyCount = useMemo(
    () => trades.filter((t) => t.is_demo).length,
    [trades]
  );

  const eligibleTrades = useMemo(
    () => trades.filter((t) => includeDemoPreview || !t.is_demo),
    [trades, includeDemoPreview]
  );

  const closedTrades = useMemo(
    () =>
      eligibleTrades
        .filter((t) => t.status === 'CLOSED')
        .sort((a, b) => (a.exit_date || a.entry_date).localeCompare(b.exit_date || b.entry_date)),
    [eligibleTrades]
  );

  const kpis = useMemo(() => {
    const totalPnl = closedTrades.reduce((s, t) => s + t.realized_pnl_usd, 0);
    const wins = closedTrades.filter((t) => t.realized_pnl_usd > 0);
    const losses = closedTrades.filter((t) => t.realized_pnl_usd <= 0);
    const grossWin = wins.reduce((s, t) => s + t.realized_pnl_usd, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.realized_pnl_usd, 0));
    const winRate = closedTrades.length > 0 ? (wins.length / closedTrades.length) * 100 : 0;
    const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99 : 0;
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

  // Equity Curve
  const equityData = useMemo(() => {
    const startCap = portfolio?.config.total_capital ?? 50000;
    let cumulative = 0;
    const points = [{ label: 'Start', pnl: 0, equity: startCap }];
    for (const t of closedTrades) {
      cumulative += t.realized_pnl_usd;
      points.push({
        label: `${t.ticker} (${formatDateEu(t.exit_date || t.entry_date)})`,
        pnl: Number(cumulative.toFixed(2)),
        equity: Number((startCap + cumulative).toFixed(2)),
      });
    }
    return points;
  }, [closedTrades, portfolio?.config.total_capital]);

  // Allocation Donut
  const allocationData = useMemo(() => {
    const m = portfolio?.metrics;
    if (!m) return [];
    return [
      { name: 'Active Swings', value: Math.max(0, m.swingDeployedUsd), color: '#30D158' },
      { name: 'Core ETFs', value: Math.max(0, m.etfActualUsd), color: '#A1A1AA' },
      { name: 'Cash / Reserve', value: Math.max(0, m.cashActualUsd), color: '#52525B' },
    ];
  }, [portfolio?.metrics]);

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
    const wins: { ticker: string; days: number; returnPct: number; pnl: number }[] = [];
    const losses: { ticker: string; days: number; returnPct: number; pnl: number }[] = [];
    for (const t of closedTrades) {
      const point = {
        ticker: t.ticker,
        days: calcDaysHeld(t.entry_date, t.exit_date),
        returnPct: Number(t.realized_pnl_pct.toFixed(2)),
        pnl: t.realized_pnl_usd,
      };
      if (t.realized_pnl_usd > 0) wins.push(point);
      else losses.push(point);
    }
    return { wins, losses };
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
      {demoAnyCount > 0 && (
        <div
          className={`glass-panel flex flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-2.5 text-xs ${
            includeDemoPreview ? '!border-[#E5B84B]/35 text-[#E5B84B]' : 'text-[#A1A1AA]'
          }`}
        >
          <span>
            {includeDemoPreview ? (
              <>
                <strong className="text-[#F5F5F7]">Example Preview Mode:</strong> Showing analytics including {demoAnyCount} demonstrative example trade(s). Current Kelly Allocation reflects real holdings only.
              </>
            ) : (
              <>
                {demoAnyCount} demonstrative example trade(s) are excluded from portfolio equity and performance metrics.
              </>
            )}
          </span>
          <button
            type="button"
            onClick={() => setIncludeDemoPreview((v) => !v)}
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
          value={formatUsd(kpis.totalPnl, true)}
          sub={`${kpis.count} closed trades`}
          tone={kpis.totalPnl >= 0 ? 'good' : 'bad'}
          icon={<TrendingUp className="h-4 w-4" />}
        />
        <KpiCard
          title="Win Rate"
          value={`${kpis.winRate.toFixed(1)}%`}
          sub={`Profit Factor: ${kpis.profitFactor === 99 ? '∞' : kpis.profitFactor.toFixed(2)}`}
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

      {/* Row 1: Equity Curve + Allocation Donut */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="glass-panel rounded-xl p-5 lg:col-span-8">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
                Cumulative Swing Equity Curve
              </h3>
              <p className="text-xs text-[#8E8E93]">Realized portfolio growth across closed swing trades</p>
            </div>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={equityData}>
                <defs>
                  <linearGradient id="eqGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#F5F5F7" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="#F5F5F7" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
                <XAxis dataKey="label" stroke="#8E8E93" fontSize={11} />
                <YAxis stroke="#8E8E93" fontSize={11} domain={['auto', 'auto']} />
                <Tooltip
                  contentStyle={TOOLTIP_STYLE}
                  itemStyle={TOOLTIP_ITEM_STYLE}
                  labelStyle={TOOLTIP_LABEL_STYLE}
                  cursor={{ stroke: 'rgba(255, 255, 255, 0.2)', strokeDasharray: '3 3' }}
                />
                <Area
                  type="monotone"
                  dataKey="equity"
                  name="Portfolio Equity ($)"
                  stroke="#F5F5F7"
                  fill="url(#eqGrad)"
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="glass-panel rounded-xl p-5 lg:col-span-4">
          <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">Current Kelly Allocation</h3>
          <p className="mb-2 text-xs text-[#8E8E93]">Target: 55% Swings / 30% ETFs / 15% Cash</p>
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={allocationData} dataKey="value" nameKey="name" innerRadius={52} outerRadius={80} paddingAngle={3}>
                  {allocationData.map((entry) => (
                    <Cell key={entry.name} fill={entry.color} stroke="rgba(10,10,12,0.75)" />
                  ))}
                </Pie>
                <Tooltip content={<AllocationTooltip total={portfolio?.metrics.totalCapital ?? 0} />} />
                <Legend
                  wrapperStyle={{ fontSize: '11px' }}
                  formatter={(value) => <span className="text-[#D4D4D8]">{value}</span>}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Row 1.5: Sector & Individual Stock Attribution + Leaderboard */}
      <SectorStockAnalytics trades={eligibleTrades} />

      {/* Row 2: Entry Line Performance & DD Score Comparison */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="glass-panel rounded-xl p-5">
          <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
            Win Rate &amp; Avg Return by Entry Line
          </h3>
          <p className="mb-3 text-xs text-[#8E8E93]">
            Validates &ldquo;riskier when buying on Red Safe Line, higher edge on HTF/LTF confluence&rdquo;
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
                  cursor={{ fill: 'rgba(255, 255, 255, 0.03)' }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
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
                  content={<HoldingScatterTooltip />}
                  cursor={{ stroke: 'rgba(255, 255, 255, 0.2)', strokeDasharray: '3 3' }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <ReferenceLine x={3} stroke="#636366" strokeDasharray="3 3" />
                <ReferenceLine x={45} stroke="#A1A1AA" strokeDasharray="3 3" />
                <ReferenceLine y={0} stroke="rgba(255,255,255,0.16)" />
                <Scatter name="Winning Trades" data={holdingScatter.wins} fill="#30D158" />
                <Scatter name="Losing Trades" data={holdingScatter.losses} fill="#FF453A" />
              </ScatterChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="glass-panel rounded-xl p-5">
          <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
            Exit Rule Efficiency &amp; Reversal Warning Signs
          </h3>
          <p className="mb-3 text-xs text-[#8E8E93]">
            Trade count &amp; avg return per exit trigger (EMA reversal rules vs -5% stops vs TP)
          </p>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={exitRuleData}>
                <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
                <XAxis dataKey="reason" stroke="#8E8E93" fontSize={11} />
                <YAxis stroke="#8E8E93" fontSize={11} />
                <Tooltip
                  contentStyle={TOOLTIP_STYLE}
                  itemStyle={TOOLTIP_ITEM_STYLE}
                  labelStyle={TOOLTIP_LABEL_STYLE}
                  cursor={{ fill: 'rgba(255, 255, 255, 0.03)' }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <ReferenceLine y={0} stroke="rgba(255,255,255,0.16)" />
                <Bar dataKey="count" name="Trades" fill="#71717A" radius={[4, 4, 0, 0]} />
                <Bar dataKey="avgReturn" name="Avg Return (%)" fill="#30D158" radius={[4, 4, 0, 0]} />
                <Bar dataKey="reversedCount" name="Reversed After Exit" fill="#FF453A" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Insight Footer */}
      {closedTrades.some((t) => t.reversed_after_exit) && (
        <div className="glass-panel rounded-xl !border-[#FF453A]/35 bg-[#FF453A]/[0.07] p-4 text-xs text-[#D4D4D8]">
          <strong className="text-[#FF6961]">Patience &amp; Stop Audit:</strong>{' '}
          {closedTrades
            .filter((t) => t.reversed_after_exit)
            .map((t) => `${t.ticker} (${t.exit_reason}, ${formatPct(t.realized_pnl_pct, true)})`)
            .join(', ')}{' '}
          reversed upward after exit. Check whether entry happened on a Red Safe Line instead of waiting for the lower HTF/LTF trendline.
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
}: {
  title: string;
  value: string;
  sub: string;
  tone: 'good' | 'bad' | 'warn' | 'neutral';
  icon: React.ReactNode;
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
      <div className={`mt-1.5 text-lg font-semibold tabular-nums ${color}`}>{value}</div>
      <div className="mt-0.5 text-[11px] text-[#636366]">{sub}</div>
    </div>
  );
}
