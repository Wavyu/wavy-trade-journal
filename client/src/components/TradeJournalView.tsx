import { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Edit3,
  Image as ImageIcon,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { getLocalTodayIso } from '../lib/calendar';
import { getBlurClass, usePrivacy } from '../lib/privacy';
import {
  addTradingDays,
  calcDaysHeld,
  formatDateEu,
  formatMoney,
  formatPct,
  formatPrice,
  toBaseAmount,
} from '../lib/strategy';
import { ENTRY_LINE_LABELS, EXIT_REASONS, type PortfolioSummary, type Trade } from '../types/trading';

interface TradeJournalViewProps {
  trades: Trade[];
  portfolio?: PortfolioSummary | null;
  showExamples?: boolean;
  onSetShowExamples?: (next: boolean) => void;
  showPaperTrades?: boolean;
  onSetShowPaperTrades?: (next: boolean) => void;
  onOpenMonthlyReview?: () => void;
  onRefresh: () => Promise<void>;
  onEditTrade: (trade: Trade) => void;
  onPreviewChart: (path: string) => void;
  onOpenCsvImport?: () => void;
}

export function TradeJournalView({
  trades,
  portfolio,
  showExamples: controlledShowExamples,
  onSetShowExamples,
  showPaperTrades: controlledShowPaperTrades,
  onSetShowPaperTrades,
  onOpenMonthlyReview,
  onRefresh,
  onEditTrade,
  onPreviewChart,
  onOpenCsvImport,
}: TradeJournalViewProps) {
  const baseCurrency = portfolio?.metrics.baseCurrency || portfolio?.config.base_currency || 'USD';
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'OPEN' | 'PARTIAL' | 'CLOSED'>('ALL');
  const [lineFilter, setLineFilter] = useState<string>('ALL');
  const [ddFilter, setDdFilter] = useState<'ALL' | 'HOLDABLE' | 'MOMENTUM'>('ALL');
  const [exitFilter, setExitFilter] = useState<string>('ALL');
  const [localShowExamples, setLocalShowExamples] = useState(false);
  const showExamples = controlledShowExamples ?? localShowExamples;
  const setShowExamples = onSetShowExamples ?? setLocalShowExamples;
  const [localShowPaperTrades, setLocalShowPaperTrades] = useState(false);
  const showPaperTrades = controlledShowPaperTrades ?? localShowPaperTrades;
  const setShowPaperTrades = onSetShowPaperTrades ?? setLocalShowPaperTrades;
  const [expandedId, setExpandedId] = useState<number | null>(
    trades.find((t) => !t.is_demo && !t.is_paper)?.id ?? null
  );
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const demoCount = useMemo(() => trades.filter((t) => t.is_demo).length, [trades]);
  const paperCount = useMemo(() => trades.filter((t) => t.is_paper && !t.is_demo).length, [trades]);

  const reviewAttentionCount = useMemo(() => {
    const todayIso = getLocalTodayIso();
    const unratedClosed = trades.filter(
      (t) =>
        !t.is_demo &&
        !t.is_paper &&
        t.status === 'CLOSED' &&
        (t.plan_followed === null || t.plan_followed === undefined)
    ).length;
    const duePaper = trades.filter((t) => {
      if (t.is_demo || !t.is_paper || t.skip_verdict) return false;
      const due = t.review_due_date || addTradingDays(t.entry_date, 10);
      return Boolean(due && due <= todayIso);
    }).length;
    return unratedClosed + duePaper;
  }, [trades]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return trades.filter((t) => {
      if (!showExamples && t.is_demo) return false;
      if (!showPaperTrades && t.is_paper) return false;
      if (statusFilter !== 'ALL' && t.status !== statusFilter) return false;
      if (lineFilter !== 'ALL' && t.entry_line_type !== lineFilter) return false;
      if (ddFilter === 'HOLDABLE' && t.dd_score < 6) return false;
      if (ddFilter === 'MOMENTUM' && t.dd_score >= 6) return false;
      if (exitFilter !== 'ALL') {
        if (exitFilter === 'Stop Loss') {
          if (t.exit_reason !== 'Stop Loss' && t.exit_reason !== '-5% Stop Loss') return false;
        } else if (t.exit_reason !== exitFilter) {
          return false;
        }
      }
      if (q) {
        const hay = `${t.ticker} ${t.company_name} ${t.sector} ${t.dd_notes} ${t.lessons_learned} ${t.skip_reason}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [trades, search, statusFilter, lineFilter, ddFilter, exitFilter, showExamples, showPaperTrades]);

  const handleDelete = async (trade: Trade) => {
    if (deletingId !== null) return;
    if (!window.confirm(`Delete trade ${trade.ticker} (${formatDateEu(trade.entry_date)}) permanently?`)) return;
    setDeletingId(trade.id);
    setActionError(null);
    try {
      await api.deleteTrade(trade.id);
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete trade');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Filters Bar */}
      <div className="glass-panel flex flex-wrap items-center gap-2 rounded-xl p-3">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-2 h-4 w-4 text-[#636366]" />
          <input
            type="text"
            placeholder="Search ticker, sector, DD notes, lessons..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="glass-input w-full rounded-lg py-1.5 pl-9 pr-3 text-xs"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
          className="glass-input rounded-lg px-2.5 py-1.5 text-xs"
        >
          <option value="ALL">All Statuses</option>
          <option value="OPEN">Open</option>
          <option value="PARTIAL">Partial</option>
          <option value="CLOSED">Closed</option>
        </select>

        <select
          value={lineFilter}
          onChange={(e) => setLineFilter(e.target.value)}
          className="glass-input rounded-lg px-2.5 py-1.5 text-xs"
        >
          <option value="ALL">All Entry Lines</option>
          {Object.entries(ENTRY_LINE_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v.short}
            </option>
          ))}
        </select>

        <select
          value={ddFilter}
          onChange={(e) => setDdFilter(e.target.value as typeof ddFilter)}
          className="glass-input rounded-lg px-2.5 py-1.5 text-xs"
        >
          <option value="ALL">All DD Scores</option>
          <option value="HOLDABLE">DD ≥ 6 (Holdable)</option>
          <option value="MOMENTUM">DD &lt; 6 (Momentum)</option>
        </select>

        <select
          value={exitFilter}
          onChange={(e) => setExitFilter(e.target.value)}
          className="glass-input rounded-lg px-2.5 py-1.5 text-xs"
        >
          <option value="ALL">All Exit Reasons</option>
          {EXIT_REASONS.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>

        {paperCount > 0 && (
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#A78BFA]/25 bg-[#A78BFA]/[0.07] px-2.5 py-1.5 text-xs text-[#E9D5FF] hover:border-[#A78BFA]/45">
            <input
              type="checkbox"
              checked={showPaperTrades}
              onChange={(e) => setShowPaperTrades(e.target.checked)}
              className="accent-[#A78BFA]"
            />
            <span>Show Paper ({paperCount})</span>
          </label>
        )}

        {demoCount > 0 && (
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 py-1.5 text-xs text-[#D4D4D8] hover:border-white/20">
            <input
              type="checkbox"
              checked={showExamples}
              onChange={(e) => setShowExamples(e.target.checked)}
              className="accent-white"
            />
            <span>Show Examples ({demoCount})</span>
          </label>
        )}

        {onOpenMonthlyReview && (
          <button
            type="button"
            onClick={onOpenMonthlyReview}
            className="btn-pro-primary px-3 py-1.5 text-xs"
            title="Review closed trades, rate plan adherence, revisit 10-day paper setups, and set next month's rule"
          >
            <ClipboardCheck className="h-3.5 w-3.5" />
            <span>Monthly Review</span>
            {reviewAttentionCount > 0 && (
              <span className="ml-0.5 rounded-full bg-black/25 px-1.5 py-0.2 text-[10px] font-semibold tabular-nums">
                {reviewAttentionCount}
              </span>
            )}
          </button>
        )}

        {onOpenCsvImport && (
          <button
            type="button"
            onClick={onOpenCsvImport}
            className="btn-pro-ghost px-3 py-1.5 text-xs"
            title="Import trade history from IBKR, Trade Republic, or any broker CSV"
          >
            <Upload className="h-3.5 w-3.5 text-[#A1A1AA]" />
            <span>Import CSV</span>
          </button>
        )}
      </div>

      {actionError && (
        <div className="glass-panel flex items-center justify-between rounded-xl border-[#FF453A]/35 bg-[#FF453A]/10 px-4 py-2.5 text-xs text-[#FF6961]">
          <span>{actionError}</span>
          <button type="button" onClick={() => setActionError(null)} className="underline hover:text-white">
            Dismiss
          </button>
        </div>
      )}

      {/* Journal Table */}
      <div className="glass-panel overflow-hidden rounded-xl">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-white/[0.08] bg-white/[0.025] text-[11px] font-medium text-[#8E8E93]">
                <th className="px-4 py-3">Ticker</th>
                <th className="px-3 py-3">Status</th>
                <th className="px-3 py-3">Entry Line</th>
                <th className="px-3 py-3">Dates / Days</th>
                <th className="px-3 py-3 text-right">Entry → Exit/Curr</th>
                <th className="px-3 py-3 text-right">Size</th>
                <th className="px-3 py-3 text-center">DD</th>
                <th className="px-3 py-3 text-right">P&amp;L</th>
                <th className="px-3 py-3 text-right">Return / R</th>
                <th className="px-3 py-3">Exit Reason</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {filtered.map((t) => {
                const isExpanded = expandedId === t.id;
                const days = calcDaysHeld(t.entry_date, t.exit_date);
                const lineMeta = ENTRY_LINE_LABELS[t.entry_line_type];
                const displayPnl =
                  t.status === 'CLOSED'
                    ? t.realized_pnl_usd
                    : t.realized_pnl_usd + (t.current_price - t.entry_price) * t.remaining_shares;
                const displayPct =
                  t.status === 'CLOSED'
                    ? t.realized_pnl_pct
                    : t.position_size_usd > 0
                    ? (displayPnl / t.position_size_usd) * 100
                    : 0;

                return (
                  <FragmentRow
                    key={t.id}
                    trade={t}
                    baseCurrency={baseCurrency}
                    isExpanded={isExpanded}
                    days={days}
                    lineMeta={lineMeta}
                    displayPnl={displayPnl}
                    displayPct={displayPct}
                    onToggle={() => setExpandedId(isExpanded ? null : t.id)}
                    onEdit={() => onEditTrade(t)}
                    onDelete={() => void handleDelete(t)}
                    deleting={deletingId === t.id}
                    onPreviewChart={onPreviewChart}
                  />
                );
              })}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={11} className="px-4 py-10 text-center text-xs text-[#8E8E93]">
                    No trades match the current filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function FragmentRow({
  trade: t,
  baseCurrency,
  isExpanded,
  days,
  lineMeta,
  displayPnl,
  displayPct,
  onToggle,
  onEdit,
  onDelete,
  deleting,
  onPreviewChart,
}: {
  trade: Trade;
  baseCurrency: string;
  isExpanded: boolean;
  days: number;
  lineMeta: { label: string; short: string; color: string };
  displayPnl: number;
  displayPct: number;
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
  deleting: boolean;
  onPreviewChart: (path: string) => void;
}) {
  const { blurPnl } = usePrivacy();
  const tradeCur = t.currency || baseCurrency;
  const isCrossCurrency = tradeCur !== baseCurrency;
  return (
    <>
      <tr onClick={onToggle} className="cursor-pointer transition-colors hover:bg-white/[0.035]">
        <td className="px-4 py-3">
          <div className="flex items-center gap-2">
            {isExpanded ? (
              <ChevronDown className="h-3.5 w-3.5 text-[#F5F5F7]" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 text-[#636366]" />
            )}
            <div>
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-[#F5F5F7]">{t.ticker}</span>
                {t.is_paper && (
                  <span
                    className="rounded border border-[#A78BFA]/40 bg-[#A78BFA]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#C4B5FD]"
                    title="Paper Trade — excluded from real portfolio & analytics unless toggled"
                  >
                    Paper
                  </span>
                )}
                {t.is_demo && (
                  <span
                    className="rounded border border-white/[0.12] bg-white/[0.05] px-1.5 py-0.5 text-[10px] font-medium text-[#A1A1AA]"
                    title="Demonstrative example — excluded from portfolio & analytics"
                  >
                    Example
                  </span>
                )}
              </div>
              <div className="text-[11px] text-[#8E8E93]">{t.sector}</div>
            </div>
          </div>
        </td>
        <td className="px-3 py-3">
          <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] font-medium text-[#D4D4D8]">
            {t.status}
          </span>
        </td>
        <td className="px-3 py-3">
          <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] text-[#A1A1AA]">
            {lineMeta.short}
          </span>
        </td>
        <td className="px-3 py-3 tabular-nums">
          <div className="text-[#D4D4D8]">{formatDateEu(t.entry_date)}</div>
          <div className="text-[11px] text-[#636366]">
            {days}d {t.exit_date ? `→ ${formatDateEu(t.exit_date)}` : '(active)'}
          </div>
        </td>
        <td className="px-3 py-3 text-right tabular-nums">
          <span className="text-[#A1A1AA]">{formatPrice(t.entry_price, tradeCur)}</span>
          <span className="mx-1 text-[#636366]">→</span>
          <span className="font-semibold text-[#F5F5F7]">{formatPrice(t.exit_price ?? t.current_price, tradeCur)}</span>
        </td>
        <td className="px-3 py-3 text-right tabular-nums text-[#D4D4D8]">
          <div>
            {formatMoney(t.position_size_usd, tradeCur, false, 0)}
            {(t.fees_usd ?? 0) > 0 && (
              <span
                className="ml-1 text-[10px] font-normal text-[#C8A86B]/80"
                title={
                  t.fees_estimated
                    ? 'Estimated IBKR commission — IBKR Flex sync will override with actual fee'
                    : 'Recorded commission / fees'
                }
              >
                (+{Number(t.fees_usd).toFixed(2)})
              </span>
            )}
          </div>
          {isCrossCurrency && (
            <div className="text-[10px] text-[#636366]">
              ≈ {formatMoney(toBaseAmount(t.position_size_usd, t.fx_rate_to_base), baseCurrency, false, 0)}
            </div>
          )}
        </td>
        <td className="px-3 py-3 text-center tabular-nums">
          <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] text-[#D4D4D8]">
            {t.dd_score}/10
          </span>
        </td>
        <td
          className={`px-3 py-3 text-right font-semibold tabular-nums ${
            displayPnl >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
          }`}
        >
          <div>
            <span className={getBlurClass(blurPnl, 'md')}>{formatMoney(displayPnl, tradeCur, true)}</span>
          </div>
          {isCrossCurrency && (
            <div className="text-[10px] font-normal text-[#8E8E93]">
              ≈{' '}
              <span className={getBlurClass(blurPnl, 'sm')}>
                {formatMoney(toBaseAmount(displayPnl, t.fx_rate_to_base), baseCurrency, true)}
              </span>
            </div>
          )}
        </td>
        <td className="px-3 py-3 text-right tabular-nums">
          <div className={`font-semibold ${displayPct >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'}`}>
            {formatPct(displayPct, true)}
          </div>
          {t.status === 'CLOSED' && (
            <div className="text-[11px] text-[#8E8E93]">
              {t.r_multiple >= 0 ? `+${t.r_multiple.toFixed(2)}R` : `${t.r_multiple.toFixed(2)}R`}
            </div>
          )}
        </td>
        <td className="px-3 py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[#D4D4D8]">{t.exit_reason || '—'}</span>
            {t.status === 'CLOSED' && t.plan_followed === true && (
              <span className="rounded border border-[#30D158]/35 bg-[#30D158]/10 px-1.5 py-0.2 text-[10px] font-medium text-[#30D158]">
                Plan OK
              </span>
            )}
            {t.status === 'CLOSED' && t.plan_followed === false && (
              <span className="rounded border border-[#E5B84B]/35 bg-[#E5B84B]/10 px-1.5 py-0.2 text-[10px] font-medium text-[#E5B84B]">
                Broke Plan
              </span>
            )}
          </div>
          {t.reversed_after_exit && (
            <span className="text-[11px] text-[#FF453A]">Reversed after exit</span>
          )}
        </td>
        <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              onClick={onEdit}
              className="rounded-md p-1.5 text-[#8E8E93] transition-colors hover:bg-white/[0.08] hover:text-[#F5F5F7]"
              title="Edit Trade"
            >
              <Edit3 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={onDelete}
              className="rounded-md p-1.5 text-[#8E8E93] transition-colors hover:bg-[#FF453A]/15 hover:text-[#FF453A] disabled:opacity-40"
              title="Delete Trade"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </td>
      </tr>

      {isExpanded && (
        <tr className="bg-black/30">
          <td colSpan={11} className="p-4">
            {t.is_demo && (
              <div className="mb-3 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3.5 py-2 text-xs text-[#A1A1AA]">
                <strong className="text-[#F5F5F7]">Demonstrative Example Trade:</strong> Kept for strategy reference only — excluded from portfolio value, buying power, risk alerts, and analytics.
              </div>
            )}
            {t.is_paper && (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#A78BFA]/30 bg-[#A78BFA]/[0.07] px-3.5 py-2 text-xs text-[#D8B4FE]">
                <div>
                  <strong className="text-[#F5F5F7]">Paper Trade:</strong>{' '}
                  {t.skip_reason ? t.skip_reason : 'Tracked separately from real capital, open risk, and IBKR sync.'}
                  {t.skip_review_notes && (
                    <span className="ml-2 text-[#A1A1AA]">· Revisit note: {t.skip_review_notes}</span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-[11px]">
                  {t.review_due_date && (
                    <span className="tabular-nums text-[#C4B5FD]">
                      10d revisit: {formatDateEu(t.review_due_date)}
                    </span>
                  )}
                  {t.skip_verdict && (
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                        t.skip_verdict === 'GOOD_PASS'
                          ? 'border-[#30D158]/40 bg-[#30D158]/15 text-[#30D158]'
                          : 'border-[#E5B84B]/40 bg-[#E5B84B]/15 text-[#E5B84B]'
                      }`}
                    >
                      {t.skip_verdict === 'GOOD_PASS' ? 'Good Pass' : 'Missed Opportunity'}
                    </span>
                  )}
                </div>
              </div>
            )}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Checklist Audit */}
              <div className="glass-subcard space-y-2.5 rounded-lg p-3.5 lg:col-span-4">
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  Strategy Checklist Audit
                </h4>
                <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                  <AuditBadge ok={t.market_cap_m >= 600} label={`MCap $${t.market_cap_m}M`} />
                  <AuditBadge ok={t.beta_1y > 1.1} label={`Beta ${t.beta_1y.toFixed(2)}`} />
                  <AuditBadge ok={t.rsi_14 <= 45} label={`RSI ${t.rsi_14}`} />
                  <AuditBadge ok={t.analyst_rating === 'Strong Buy'} label={t.analyst_rating} />
                  <AuditBadge ok={t.bounce_5pct_confirmed} label="+5% Bounce" />
                  <AuditBadge ok={t.below_vrvp_poc} label={`Below POC ${t.vrvp_poc_price ? `(${formatPrice(t.vrvp_poc_price, tradeCur)})` : ''}`} />
                  <AuditBadge ok={t.below_3ema} label="Below 3-EMAs" />
                  <AuditBadge ok={t.historical_respects_count >= 3} label={`${t.historical_respects_count} Past Setups`} />
                  <AuditBadge ok={t.volume_absorption} label="Vol Absorption" />
                  <AuditBadge ok={t.ssl_sweep} label="SSL Sweep" />
                </div>
                {t.executions.length > 0 && (
                  <div className="mt-2 border-t border-white/[0.07] pt-2">
                    <div className="mb-1 text-[11px] font-medium text-[#8E8E93]">Executions</div>
                    {t.executions.map((ex) => (
                      <div key={ex.id} className="text-[11px] text-[#D4D4D8]">
                        {formatDateEu(ex.execution_date)}: {ex.execution_type} @ {formatPrice(ex.price, tradeCur)} ({ex.shares.toFixed(1)} sh){' '}
                        {ex.realized_pnl_usd !== 0 && (
                          <span
                            className={`${
                              ex.realized_pnl_usd >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                            } ${getBlurClass(blurPnl, 'sm')}`}
                          >
                            {formatMoney(ex.realized_pnl_usd, tradeCur, true)}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* DD & Lessons */}
              <div className="glass-subcard space-y-2.5 rounded-lg p-3.5 lg:col-span-4">
                <div>
                  <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                    Due Diligence ({t.dd_score}/10 · {t.dd_score >= 6 ? 'Holdable' : 'Momentum'})
                  </h4>
                  <p className="mt-1 text-xs text-[#D4D4D8]">{t.dd_notes || 'No DD notes recorded.'}</p>
                </div>
                {t.reddit_key_stats && (
                  <div>
                    <h5 className="text-[11px] font-medium text-[#8E8E93]">Key Stats &amp; Reddit</h5>
                    <p className="mt-0.5 text-xs text-[#A1A1AA]">{t.reddit_key_stats}</p>
                  </div>
                )}
                {t.lessons_learned && (
                  <div className="border-t border-white/[0.07] pt-2">
                    <h5 className="text-[11px] font-medium text-[#8E8E93]">
                      Post-Mortem &amp; Patience Check
                    </h5>
                    <p className="mt-0.5 text-xs text-[#D4D4D8]">{t.lessons_learned}</p>
                  </div>
                )}
              </div>

              {/* Chart Screenshots */}
              <div className="glass-subcard grid grid-cols-2 gap-2.5 rounded-lg p-3.5 lg:col-span-4">
                {[
                  { label: 'Entry Chart', path: t.entry_chart_path },
                  { label: 'Exit Chart', path: t.exit_chart_path },
                ].map((slot) => (
                  <div key={slot.label} className="space-y-1.5">
                    <div className="text-[11px] font-medium text-[#8E8E93]">{slot.label}</div>
                    {slot.path ? (
                      <img
                        src={slot.path}
                        alt={slot.label}
                        onClick={() => onPreviewChart(slot.path!)}
                        className="h-28 w-full cursor-pointer rounded-lg border border-white/10 object-cover transition-colors hover:border-white/30"
                      />
                    ) : (
                      <div className="flex h-28 flex-col items-center justify-center rounded-lg border border-dashed border-white/10 bg-black/30 text-[11px] text-[#636366]">
                        <ImageIcon className="mb-1 h-4 w-4 opacity-50" />
                        No chart attached
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function AuditBadge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <div
      className={`flex items-center gap-1.5 rounded-md border px-2 py-1 ${
        ok
          ? 'border-white/[0.08] bg-white/[0.03] text-[#D4D4D8]'
          : 'border-[#FF453A]/30 bg-[#FF453A]/[0.07] text-[#FF6961]'
      }`}
    >
      {ok ? <Check className="h-3 w-3 shrink-0 text-[#30D158]" /> : <X className="h-3 w-3 shrink-0 text-[#FF453A]" />}
      <span className="truncate">{label}</span>
    </div>
  );
}
