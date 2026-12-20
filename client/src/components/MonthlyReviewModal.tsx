import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookmarkCheck,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Compass,
  Edit3,
  Image as ImageIcon,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { getLocalTodayIso, getMonthLabel } from '../lib/calendar';
import { getBlurClass, usePrivacy } from '../lib/privacy';
import {
  addTradingDays,
  calcDaysHeld,
  calcLiveR,
  classifyProcessOutcome,
  formatDateEu,
  formatMoney,
  formatPct,
  formatPrice,
  summarizeProcessOutcomes,
  toBaseAmount,
} from '../lib/strategy';
import {
  ENTRY_LINE_LABELS,
  type MonthlyNote,
  type PortfolioSummary,
  type ProcessOutcomeCategory,
  type SkipVerdict,
  type Trade,
} from '../types/trading';

interface MonthlyReviewModalProps {
  trades: Trade[];
  portfolio: PortfolioSummary | null;
  monthlyNotes: MonthlyNote[];
  initialMonthKey?: string | null;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onPreviewChart: (path: string) => void;
  onEditTrade?: (trade: Trade) => void;
}

function parseMonthKey(monthKey: string): { year: number; monthIndex0: number } {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(monthKey);
  if (m) {
    return { year: Number(m[1]), monthIndex0: Number(m[2]) - 1 };
  }
  const today = getLocalTodayIso();
  const [y, mo] = today.split('-').map(Number);
  return { year: y, monthIndex0: mo - 1 };
}

function formatMonthKey(year: number, monthIndex0: number): string {
  const dt = new Date(Date.UTC(year, monthIndex0, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const { year, monthIndex0 } = parseMonthKey(monthKey);
  return formatMonthKey(year, monthIndex0 + deltaMonths);
}

function getMonthEndIso(monthKey: string): string {
  const { year, monthIndex0 } = parseMonthKey(monthKey);
  const dt = new Date(Date.UTC(year, monthIndex0 + 1, 0));
  return dt.toISOString().slice(0, 10);
}

function getDefaultMonthKey(trades: Trade[], initialMonthKey?: string | null): string {
  if (initialMonthKey && /^\d{4}-(0[1-9]|1[0-2])$/.test(initialMonthKey)) {
    return initialMonthKey;
  }
  const currentMonthKey = getLocalTodayIso().slice(0, 7);
  const hasCurrentActivity = trades.some(
    (t) =>
      !t.is_demo &&
      ((t.status === 'CLOSED' && (t.exit_date || '').slice(0, 7) === currentMonthKey) ||
        (t.is_paper &&
          (t.review_due_date || addTradingDays(t.entry_date, 10)).slice(0, 7) === currentMonthKey))
  );
  if (hasCurrentActivity) return currentMonthKey;

  const closedMonths = trades
    .filter((t) => !t.is_demo && !t.is_paper && t.status === 'CLOSED' && Boolean(t.exit_date))
    .map((t) => (t.exit_date || '').slice(0, 7))
    .filter((mk) => /^\d{4}-(0[1-9]|1[0-2])$/.test(mk))
    .sort()
    .reverse();

  return closedMonths[0] || currentMonthKey;
}

const OUTCOME_BADGE_STYLES: Record<
  ProcessOutcomeCategory,
  { label: string; cls: string }
> = {
  DISCIPLINED_WIN: {
    label: 'Disciplined Win',
    cls: 'border-[#30D158]/35 bg-[#30D158]/12 text-[#30D158]',
  },
  DISCIPLINED_LOSS: {
    label: 'Disciplined Loss',
    cls: 'border-[#64D2FF]/35 bg-[#64D2FF]/12 text-[#64D2FF]',
  },
  LUCKY_WIN: {
    label: 'Lucky Win',
    cls: 'border-[#E5B84B]/40 bg-[#E5B84B]/12 text-[#E5B84B]',
  },
  UNFORCED_ERROR: {
    label: 'Unforced Error',
    cls: 'border-[#FF453A]/40 bg-[#FF453A]/12 text-[#FF6961]',
  },
  UNREVIEWED: {
    label: 'Needs Rating',
    cls: 'border-white/15 bg-white/[0.05] text-[#A1A1AA]',
  },
};

export function MonthlyReviewModal({
  trades,
  portfolio,
  monthlyNotes,
  initialMonthKey,
  onClose,
  onRefresh,
  onPreviewChart,
  onEditTrade,
}: MonthlyReviewModalProps) {
  const { blurPnl } = usePrivacy();
  const baseCurrency = portfolio?.metrics.baseCurrency || portfolio?.config.base_currency || 'USD';
  const todayIso = useMemo(() => getLocalTodayIso(), []);
  const [monthKey, setMonthKey] = useState<string>(() =>
    getDefaultMonthKey(trades, initialMonthKey)
  );
  const [includePaperClosed, setIncludePaperClosed] = useState(false);
  const [savingTradeId, setSavingTradeId] = useState<number | null>(null);
  const [refreshingPrices, setRefreshingPrices] = useState(false);
  const [ruleDraft, setRuleDraft] = useState('');
  const [savingRule, setSavingRule] = useState(false);
  const [ruleSavedAt, setRuleSavedAt] = useState<string | null>(null);
  const [skipNoteDrafts, setSkipNoteDrafts] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);

  const noteByMonth = useMemo(() => {
    const map = new Map<string, MonthlyNote>();
    for (const n of monthlyNotes) {
      map.set(n.month_key, n);
    }
    return map;
  }, [monthlyNotes]);

  const currentMonthNote = noteByMonth.get(monthKey) || null;

  const priorRuleEntry = useMemo(() => {
    const candidates = monthlyNotes
      .filter((n) => n.month_key < monthKey && (n.rule_to_carry_forward || '').trim().length > 0)
      .sort((a, b) => b.month_key.localeCompare(a.month_key));
    return candidates[0] || null;
  }, [monthlyNotes, monthKey]);

  useEffect(() => {
    setRuleDraft(currentMonthNote?.rule_to_carry_forward || '');
    setRuleSavedAt(currentMonthNote?.review_completed_at || null);
  }, [monthKey, currentMonthNote?.rule_to_carry_forward, currentMonthNote?.review_completed_at]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const { year, monthIndex0 } = parseMonthKey(monthKey);
  const monthLabel = getMonthLabel(year, monthIndex0);
  const monthEndIso = getMonthEndIso(monthKey);
  const effectiveCutoffIso = monthEndIso < todayIso ? monthEndIso : todayIso;

  const paperClosedInMonthCount = useMemo(
    () =>
      trades.filter(
        (t) =>
          !t.is_demo &&
          t.is_paper &&
          t.status === 'CLOSED' &&
          (t.exit_date || '').slice(0, 7) === monthKey
      ).length,
    [trades, monthKey]
  );

  const closedTradesInMonth = useMemo(
    () =>
      trades
        .filter((t) => {
          if (t.is_demo) return false;
          if (!includePaperClosed && t.is_paper) return false;
          if (t.status !== 'CLOSED' || !t.exit_date) return false;
          return t.exit_date.slice(0, 7) === monthKey;
        })
        .sort((a, b) => (b.exit_date || '').localeCompare(a.exit_date || '') || b.id - a.id),
    [trades, monthKey, includePaperClosed]
  );

  const processSummary = useMemo(
    () => summarizeProcessOutcomes(closedTradesInMonth),
    [closedTradesInMonth]
  );

  const monthNetPnlBase = useMemo(
    () =>
      Number(
        closedTradesInMonth
          .reduce((sum, t) => sum + toBaseAmount(t.realized_pnl_usd, t.fx_rate_to_base), 0)
          .toFixed(2)
      ),
    [closedTradesInMonth]
  );

  const monthNetR = useMemo(
    () =>
      Number(
        closedTradesInMonth.reduce((sum, t) => sum + (Number(t.r_multiple) || 0), 0).toFixed(2)
      ),
    [closedTradesInMonth]
  );

  const paperSetupsForRevisit = useMemo(() => {
    return trades
      .filter((t) => {
        if (t.is_demo || !t.is_paper) return false;
        const dueDate = t.review_due_date || addTradingDays(t.entry_date, 10);
        if (!dueDate) return false;
        const dueInSelectedMonth = dueDate.slice(0, 7) === monthKey && dueDate <= effectiveCutoffIso;
        const overdueUnreviewed = dueDate <= effectiveCutoffIso && !t.skip_verdict;
        return dueInSelectedMonth || overdueUnreviewed;
      })
      .sort((a, b) => {
        const aUnrev = a.skip_verdict ? 1 : 0;
        const bUnrev = b.skip_verdict ? 1 : 0;
        if (aUnrev !== bUnrev) return aUnrev - bUnrev;
        const aDue = a.review_due_date || addTradingDays(a.entry_date, 10);
        const bDue = b.review_due_date || addTradingDays(b.entry_date, 10);
        return bDue.localeCompare(aDue) || b.id - a.id;
      });
  }, [trades, monthKey, effectiveCutoffIso]);

  const upcomingPaperCount = useMemo(() => {
    return trades.filter((t) => {
      if (t.is_demo || !t.is_paper) return false;
      const dueDate = t.review_due_date || addTradingDays(t.entry_date, 10);
      return Boolean(dueDate && dueDate > effectiveCutoffIso && dueDate.slice(0, 7) === monthKey);
    }).length;
  }, [trades, monthKey, effectiveCutoffIso]);

  const handleSetPlanFollowed = async (trade: Trade, nextVal: boolean) => {
    if (savingTradeId !== null) return;
    setSavingTradeId(trade.id);
    setError(null);
    try {
      const valueToSave = trade.plan_followed === nextVal ? null : nextVal;
      await api.updateTrade(trade.id, { plan_followed: valueToSave });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save plan adherence rating');
    } finally {
      setSavingTradeId(null);
    }
  };

  const handleSetSkipVerdict = async (trade: Trade, verdict: SkipVerdict) => {
    if (savingTradeId !== null) return;
    setSavingTradeId(trade.id);
    setError(null);
    try {
      const valueToSave = trade.skip_verdict === verdict ? null : verdict;
      await api.updateTrade(trade.id, { skip_verdict: valueToSave });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save paper setup verdict');
    } finally {
      setSavingTradeId(null);
    }
  };

  const handleSaveSkipNotes = async (trade: Trade) => {
    const draft = skipNoteDrafts[trade.id];
    if (draft === undefined || draft.trim() === (trade.skip_review_notes || '').trim()) return;
    setSavingTradeId(trade.id);
    setError(null);
    try {
      await api.updateTrade(trade.id, { skip_review_notes: draft.trim() });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save review note');
    } finally {
      setSavingTradeId(null);
    }
  };

  const handleRefreshLivePrices = async () => {
    if (refreshingPrices) return;
    setRefreshingPrices(true);
    setError(null);
    try {
      await api.refreshActivePrices();
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refresh live prices');
    } finally {
      setRefreshingPrices(false);
    }
  };

  const handleSaveMonthlyRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingRule) return;
    setSavingRule(true);
    setError(null);
    try {
      const nowIso = new Date().toISOString();
      const saved = await api.saveMonthlyReview(monthKey, {
        rule_to_carry_forward: ruleDraft.trim(),
        review_completed_at: nowIso,
      });
      setRuleSavedAt(saved.review_completed_at);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save monthly review');
    } finally {
      setSavingRule(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 px-3 pb-3 pt-[calc(0.75rem+var(--titlebar-height,0px))] backdrop-blur-md sm:px-5 sm:pb-5 sm:pt-[calc(1.25rem+var(--titlebar-height,0px))]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="glass-modal flex max-h-[calc(100vh-1.5rem-var(--titlebar-height,0px))] w-full max-w-6xl flex-col overflow-hidden rounded-xl sm:max-h-[calc(100vh-2.5rem-var(--titlebar-height,0px))]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/12 bg-white/[0.05] text-[#F5F5F7]">
              <ClipboardCheck className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-base font-semibold tracking-tight text-[#F5F5F7]">
                Monthly Review
              </h2>
              <p className="text-xs text-[#8E8E93]">
                Separate process from outcome, revisit 10-day paper setups, and carry one rule into next month
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex items-center rounded-lg border border-white/[0.1] bg-white/[0.03] p-0.5">
              <button
                type="button"
                onClick={() => setMonthKey((mk) => shiftMonthKey(mk, -1))}
                className="rounded-md p-1.5 text-[#A1A1AA] transition-colors hover:bg-white/10 hover:text-white"
                title="Previous Month"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="min-w-[128px] px-2 text-center text-xs font-semibold text-[#F5F5F7]">
                {monthLabel}
              </span>
              <button
                type="button"
                onClick={() => setMonthKey((mk) => shiftMonthKey(mk, 1))}
                className="rounded-md p-1.5 text-[#A1A1AA] transition-colors hover:bg-white/10 hover:text-white"
                title="Next Month"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[#8E8E93] transition-colors hover:bg-white/10 hover:text-[#F5F5F7]"
              title="Close"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-6 overflow-y-auto p-6">
          {error && (
            <div className="flex items-center justify-between rounded-lg border border-[#FF453A]/35 bg-[#FF453A]/10 px-3.5 py-2.5 text-xs text-[#FF6961]">
              <span>{error}</span>
              <button type="button" onClick={() => setError(null)} className="underline hover:text-white">
                Dismiss
              </button>
            </div>
          )}

          {/* Previous Month Rule Accountability Banner */}
          {priorRuleEntry && (
            <div className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-[#C8A86B]/30 bg-[#C8A86B]/[0.07] px-4 py-3 text-xs">
              <div className="flex items-start gap-2.5">
                <Compass className="mt-0.5 h-4 w-4 shrink-0 text-[#E5B84B]" />
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#E5B84B]">
                    Rule Carried Into {monthLabel} (from {priorRuleEntry.month_key})
                  </div>
                  <p className="mt-0.5 text-xs font-medium text-[#F5F5F7]">
                    “{priorRuleEntry.rule_to_carry_forward}”
                  </p>
                </div>
              </div>
              <span className="text-[11px] text-[#A1A1AA]">Did you stick to it this month?</span>
            </div>
          )}

          {/* 2x2 Process vs Outcome Scorecard */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  Process vs. Outcome Matrix — {monthLabel}
                </h3>
                {processSummary.unreviewed > 0 && (
                  <span className="rounded-full border border-[#E5B84B]/35 bg-[#E5B84B]/12 px-2 py-0.5 text-[10px] font-medium text-[#E5B84B]">
                    {processSummary.unreviewed} unrated
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
                <span className="text-[#8E8E93]">
                  Closed: <strong className="text-[#F5F5F7]">{closedTradesInMonth.length}</strong>
                </span>
                <span className="text-[#8E8E93]">
                  Net R:{' '}
                  <strong className={monthNetR >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'}>
                    {monthNetR >= 0 ? `+${monthNetR.toFixed(2)}R` : `${monthNetR.toFixed(2)}R`}
                  </strong>
                </span>
                <span className="text-[#8E8E93]">
                  Net P&amp;L:{' '}
                  <strong
                    className={`${monthNetPnlBase >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'} ${getBlurClass(blurPnl, 'sm')}`}
                  >
                    {formatMoney(monthNetPnlBase, baseCurrency, true)}
                  </strong>
                </span>
                {paperClosedInMonthCount > 0 && (
                  <label className="flex cursor-pointer items-center gap-1.5 rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-1 text-[11px] text-[#D4D4D8]">
                    <input
                      type="checkbox"
                      checked={includePaperClosed}
                      onChange={(e) => setIncludePaperClosed(e.target.checked)}
                      className="accent-[#A78BFA]"
                    />
                    <span>Include Paper ({paperClosedInMonthCount})</span>
                  </label>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              <div className="glass-subcard rounded-lg border-[#30D158]/25 bg-[#30D158]/[0.05] p-3">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#30D158]">
                  Disciplined Win
                </div>
                <div className="mt-1 text-xl font-semibold tabular-nums text-[#F5F5F7]">
                  {processSummary.disciplinedWins}
                </div>
                <div className="mt-0.5 text-[10px] text-[#8E8E93]">Followed plan + profit</div>
              </div>

              <div className="glass-subcard rounded-lg border-[#64D2FF]/25 bg-[#64D2FF]/[0.05] p-3">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#64D2FF]">
                  Disciplined Loss
                </div>
                <div className="mt-1 text-xl font-semibold tabular-nums text-[#F5F5F7]">
                  {processSummary.disciplinedLosses}
                </div>
                <div className="mt-0.5 text-[10px] text-[#8E8E93]">Followed plan · good loss</div>
              </div>

              <div className="glass-subcard rounded-lg border-[#E5B84B]/30 bg-[#E5B84B]/[0.06] p-3">
                <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[#E5B84B]">
                  <AlertTriangle className="h-3 w-3" />
                  Lucky Win
                </div>
                <div className="mt-1 text-xl font-semibold tabular-nums text-[#F5F5F7]">
                  {processSummary.luckyWins}
                </div>
                <div className="mt-0.5 text-[10px] text-[#8E8E93]">Broke plan · don&apos;t repeat</div>
              </div>

              <div className="glass-subcard rounded-lg border-[#FF453A]/30 bg-[#FF453A]/[0.06] p-3">
                <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[#FF6961]">
                  <ShieldAlert className="h-3 w-3" />
                  Unforced Error
                </div>
                <div className="mt-1 text-xl font-semibold tabular-nums text-[#F5F5F7]">
                  {processSummary.unforcedErrors}
                </div>
                <div className="mt-0.5 text-[10px] text-[#8E8E93]">Broke plan + loss</div>
              </div>

              <div className="glass-subcard col-span-2 rounded-lg p-3 lg:col-span-1">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  Process Score
                </div>
                <div className="mt-1 text-xl font-semibold tabular-nums text-[#F5F5F7]">
                  {processSummary.processScorePct !== null ? `${processSummary.processScorePct}%` : '—'}
                </div>
                <div className="mt-0.5 space-y-0.5 text-[10px] tabular-nums text-[#8E8E93]">
                  <div>
                    Followed:{' '}
                    <span className="text-[#D4D4D8]">
                      {processSummary.avgRFollowed !== null
                        ? `${processSummary.avgRFollowed >= 0 ? '+' : ''}${processSummary.avgRFollowed.toFixed(2)}R`
                        : '—'}
                    </span>
                  </div>
                  <div>
                    Broke:{' '}
                    <span className="text-[#D4D4D8]">
                      {processSummary.avgRBroke !== null
                        ? `${processSummary.avgRBroke >= 0 ? '+' : ''}${processSummary.avgRBroke.toFixed(2)}R`
                        : '—'}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Section 1: Closed Trades Review */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
                1. Closed Trades in {monthLabel} ({closedTradesInMonth.length})
              </h3>
              <span className="text-[11px] text-[#8E8E93]">
                Rate &ldquo;Did I follow my plan?&rdquo; separately from P&amp;L
              </span>
            </div>

            {closedTradesInMonth.length === 0 ? (
              <div className="glass-subcard rounded-xl p-6 text-center text-xs text-[#8E8E93]">
                No closed trades recorded in {monthLabel}. Use the month arrows above to review another month.
              </div>
            ) : (
              <div className="space-y-3">
                {closedTradesInMonth.map((t) => {
                  const tradeCur = t.currency || baseCurrency;
                  const days = calcDaysHeld(t.entry_date, t.exit_date);
                  const lineMeta = ENTRY_LINE_LABELS[t.entry_line_type];
                  const outcome = classifyProcessOutcome(t);
                  const badge = OUTCOME_BADGE_STYLES[outcome];
                  const isBusy = savingTradeId === t.id;

                  return (
                    <article
                      key={t.id}
                      className="glass-subcard rounded-xl p-4"
                    >
                      {/* Trade Header */}
                      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.07] pb-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-[#F5F5F7]">{t.ticker}</span>
                            {t.is_paper && (
                              <span className="rounded border border-[#A78BFA]/35 bg-[#A78BFA]/12 px-1.5 py-0.5 text-[10px] font-medium text-[#C4B5FD]">
                                Paper
                              </span>
                            )}
                            <span className={`rounded-md border px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}>
                              {badge.label}
                            </span>
                            <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[10px] text-[#A1A1AA]">
                              {lineMeta.short} · DD {t.dd_score}/10
                            </span>
                            <span className="text-[11px] text-[#8E8E93] tabular-nums">
                              {formatDateEu(t.entry_date)} → {t.exit_date ? formatDateEu(t.exit_date) : '—'} ({days}d)
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#8E8E93] tabular-nums">
                            <span>
                              Entry:{' '}
                              <strong className="text-[#D4D4D8]">{formatPrice(t.entry_price, tradeCur)}</strong>
                              {t.planned_entry_price && (
                                <span className="ml-1 text-[#636366]">
                                  (planned {formatPrice(t.planned_entry_price, tradeCur)})
                                </span>
                              )}
                            </span>
                            <span>
                              Exit:{' '}
                              <strong className="text-[#D4D4D8]">
                                {formatPrice(t.exit_price ?? t.current_price, tradeCur)}
                              </strong>
                            </span>
                            <span>
                              Stop: <strong className="text-[#D4D4D8]">{formatPrice(t.stop_loss_price, tradeCur)}</strong>
                            </span>
                            {t.tp_safe_price && (
                              <span>
                                TP Safe: <strong className="text-[#D4D4D8]">{formatPrice(t.tp_safe_price, tradeCur)}</strong>
                              </span>
                            )}
                            {t.exit_reason && (
                              <span>
                                Exit Reason: <strong className="text-[#D4D4D8]">{t.exit_reason}</strong>
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-3">
                          <div className="text-right tabular-nums">
                            <div
                              className={`text-sm font-semibold ${
                                t.r_multiple >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                              }`}
                            >
                              {t.r_multiple >= 0 ? `+${t.r_multiple.toFixed(2)}R` : `${t.r_multiple.toFixed(2)}R`}
                              <span className="ml-1.5 text-xs font-medium">
                                ({formatPct(t.realized_pnl_pct, true)})
                              </span>
                            </div>
                            <div
                              className={`text-[11px] ${
                                t.realized_pnl_usd >= 0 ? 'text-[#30D158]/85' : 'text-[#FF453A]/85'
                              } ${getBlurClass(blurPnl, 'sm')}`}
                            >
                              {formatMoney(t.realized_pnl_usd, tradeCur, true)}
                            </div>
                          </div>

                          {onEditTrade && (
                            <button
                              type="button"
                              onClick={() => onEditTrade(t)}
                              className="rounded-md p-1.5 text-[#8E8E93] transition-colors hover:bg-white/[0.08] hover:text-[#F5F5F7]"
                              title="Edit trade details"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Trade Details + Charts + Plan Toggle */}
                      <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-12">
                        {/* Original Plan & Post-Mortem */}
                        <div className="space-y-2.5 lg:col-span-5">
                          <div className="flex flex-wrap gap-1.5 text-[10px]">
                            <MiniCheck ok={t.bounce_5pct_confirmed} label="+5% Bounce" />
                            <MiniCheck ok={t.below_vrvp_poc} label="Below POC" />
                            <MiniCheck ok={t.below_3ema} label="Below 3-EMA" />
                            <MiniCheck ok={t.rsi_14 <= 45} label={`RSI ${t.rsi_14}`} />
                            <MiniCheck ok={t.market_structure === 'BULLISH_ACCUM'} label="Bullish Accum" />
                            <MiniCheck ok={t.historical_respects_count >= 3} label={`${t.historical_respects_count} Setups`} />
                          </div>

                          {(t.sold_too_early || t.reversed_after_exit) && (
                            <div className="flex flex-wrap gap-1.5 text-[10px]">
                              {t.sold_too_early && (
                                <span className="rounded border border-[#E5B84B]/30 bg-[#E5B84B]/10 px-2 py-0.5 text-[#E5B84B]">
                                  Sold too early
                                </span>
                              )}
                              {t.reversed_after_exit && (
                                <span className="rounded border border-[#FF453A]/30 bg-[#FF453A]/10 px-2 py-0.5 text-[#FF6961]">
                                  Reversed after exit
                                </span>
                              )}
                            </div>
                          )}

                          {t.dd_notes && (
                            <div className="text-[11px] text-[#A1A1AA]">
                              <span className="font-medium text-[#8E8E93]">Original Plan / DD: </span>
                              {t.dd_notes}
                            </div>
                          )}
                          {t.lessons_learned && (
                            <div className="text-[11px] text-[#D4D4D8]">
                              <span className="font-medium text-[#8E8E93]">Post-Mortem: </span>
                              {t.lessons_learned}
                            </div>
                          )}

                          {/* Plan Followed Toggle */}
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-black/30 px-3 py-2">
                            <span className="text-xs font-medium text-[#F5F5F7]">
                              Did I follow my plan?
                            </span>
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleSetPlanFollowed(t, true)}
                                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                                  t.plan_followed === true
                                    ? 'border-[#30D158]/50 bg-[#30D158]/20 text-[#30D158]'
                                    : 'border-white/10 bg-white/[0.03] text-[#A1A1AA] hover:border-white/25 hover:text-white'
                                }`}
                              >
                                <Check className="h-3 w-3" />
                                Yes
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleSetPlanFollowed(t, false)}
                                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                                  t.plan_followed === false
                                    ? 'border-[#FF453A]/50 bg-[#FF453A]/20 text-[#FF6961]'
                                    : 'border-white/10 bg-white/[0.03] text-[#A1A1AA] hover:border-white/25 hover:text-white'
                                }`}
                              >
                                <X className="h-3 w-3" />
                                No
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Entry & Exit Charts Side-by-Side */}
                        <div className="grid grid-cols-2 gap-2.5 lg:col-span-7">
                          {[
                            { label: 'Entry Chart', path: t.entry_chart_path },
                            { label: 'Exit Chart', path: t.exit_chart_path },
                          ].map((slot) => (
                            <div key={slot.label} className="space-y-1">
                              <div className="text-[10px] font-medium text-[#8E8E93]">{slot.label}</div>
                              {slot.path ? (
                                <img
                                  src={slot.path}
                                  alt={`${t.ticker} ${slot.label}`}
                                  onClick={() => onPreviewChart(slot.path!)}
                                  className="h-32 w-full cursor-pointer rounded-lg border border-white/10 object-cover transition-colors hover:border-white/30"
                                />
                              ) : (
                                <div className="flex h-32 flex-col items-center justify-center rounded-lg border border-dashed border-white/10 bg-black/30 text-[11px] text-[#636366]">
                                  <ImageIcon className="mb-1 h-4 w-4 opacity-50" />
                                  No chart
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 2: Paper Trades / Skipped Setups Revisit (10 Trading Days Later) */}
          <section className="space-y-3 border-t border-white/[0.08] pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#C4B5FD]">
                  <Clock className="h-3.5 w-3.5" />
                  2. Paper Trades — 10-Trading-Day Revisit ({paperSetupsForRevisit.length})
                </h3>
                <p className="mt-0.5 text-[11px] text-[#8E8E93]">
                  Review what your filters kept you out of. Judge each pass against what you knew at the time, not just hindsight.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {upcomingPaperCount > 0 && (
                  <span className="text-[11px] text-[#8E8E93]">
                    {upcomingPaperCount} more due later in {monthLabel}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => void handleRefreshLivePrices()}
                  disabled={refreshingPrices}
                  className="btn-pro-ghost px-2.5 py-1.5 text-[11px]"
                >
                  <RefreshCw className={`h-3 w-3 ${refreshingPrices ? 'animate-spin' : ''}`} />
                  {refreshingPrices ? 'Refreshing...' : 'Refresh Live Prices'}
                </button>
              </div>
            </div>

            {paperSetupsForRevisit.length === 0 ? (
              <div className="glass-subcard rounded-xl p-5 text-center text-xs text-[#8E8E93]">
                No paper trades are due for 10-trading-day revisit in {monthLabel}. Toggle <strong className="text-[#D4D4D8]">Paper Trade</strong> in the New Trade Logger to track setups you pass on or want to test.
              </div>
            ) : (
              <div className="space-y-3">
                {paperSetupsForRevisit.map((t) => {
                  const tradeCur = t.currency || baseCurrency;
                  const dueDate = t.review_due_date || addTradingDays(t.entry_date, 10);
                  const comparePrice = t.status === 'CLOSED' && t.exit_price ? t.exit_price : t.current_price;
                  const movePct =
                    t.entry_price > 0 ? ((comparePrice - t.entry_price) / t.entry_price) * 100 : 0;
                  const hypoR = t.status === 'CLOSED' ? t.r_multiple : calcLiveR(t);
                  const draftNotes =
                    skipNoteDrafts[t.id] !== undefined ? skipNoteDrafts[t.id] : t.skip_review_notes || '';
                  const isBusy = savingTradeId === t.id;

                  return (
                    <article
                      key={t.id}
                      className="glass-subcard rounded-xl border-[#A78BFA]/20 p-4"
                    >
                      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                        <div className="space-y-2.5 lg:col-span-8">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-[#F5F5F7]">{t.ticker}</span>
                              <span className="rounded border border-[#A78BFA]/35 bg-[#A78BFA]/12 px-1.5 py-0.5 text-[10px] font-medium text-[#C4B5FD]">
                                Paper Trade
                              </span>
                              <span className="text-[11px] text-[#8E8E93] tabular-nums">
                                Logged {formatDateEu(t.entry_date)} · Revisit {formatDateEu(dueDate)}
                              </span>
                            </div>

                            <div className="flex items-center gap-2 text-xs tabular-nums">
                              <span className="text-[#8E8E93]">
                                {formatPrice(t.entry_price, tradeCur)} →{' '}
                                <strong className="text-[#F5F5F7]">{formatPrice(comparePrice, tradeCur)}</strong>
                              </span>
                              <span
                                className={`font-semibold ${
                                  movePct >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                                }`}
                              >
                                {formatPct(movePct, true)}
                              </span>
                              <span className="text-[11px] text-[#A1A1AA]">
                                ({hypoR >= 0 ? `+${hypoR.toFixed(2)}R` : `${hypoR.toFixed(2)}R`})
                              </span>
                            </div>
                          </div>

                          <div className="rounded-lg border border-white/[0.07] bg-black/25 px-3 py-2 text-xs">
                            <span className="font-medium text-[#8E8E93]">Why I logged / passed: </span>
                            <span className="text-[#F5F5F7]">
                              {t.skip_reason || t.dd_notes || 'No reason recorded.'}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-medium text-[#A1A1AA]">
                              Was passing the right call based on what you knew then?
                            </span>
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleSetSkipVerdict(t, 'GOOD_PASS')}
                                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                                  t.skip_verdict === 'GOOD_PASS'
                                    ? 'border-[#30D158]/50 bg-[#30D158]/20 text-[#30D158]'
                                    : 'border-white/10 bg-white/[0.03] text-[#A1A1AA] hover:border-white/25 hover:text-white'
                                }`}
                              >
                                <ThumbsUp className="h-3 w-3" />
                                Good Pass
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleSetSkipVerdict(t, 'MISSED_OPPORTUNITY')}
                                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                                  t.skip_verdict === 'MISSED_OPPORTUNITY'
                                    ? 'border-[#E5B84B]/50 bg-[#E5B84B]/20 text-[#E5B84B]'
                                    : 'border-white/10 bg-white/[0.03] text-[#A1A1AA] hover:border-white/25 hover:text-white'
                                }`}
                              >
                                <ThumbsDown className="h-3 w-3" />
                                Missed Opportunity
                              </button>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              placeholder="10-day takeaway (e.g., Filter saved me from a -8% drop / RSI cap was too strict)..."
                              value={draftNotes}
                              onChange={(e) =>
                                setSkipNoteDrafts((prev) => ({ ...prev, [t.id]: e.target.value }))
                              }
                              onBlur={() => void handleSaveSkipNotes(t)}
                              className="glass-input flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                            />
                            <button
                              type="button"
                              disabled={
                                isBusy ||
                                skipNoteDrafts[t.id] === undefined ||
                                draftNotes.trim() === (t.skip_review_notes || '').trim()
                              }
                              onClick={() => void handleSaveSkipNotes(t)}
                              className="btn-pro-ghost px-2.5 py-1.5 text-[11px] disabled:opacity-40"
                            >
                              Save Note
                            </button>
                          </div>
                        </div>

                        <div className="lg:col-span-4">
                          <div className="mb-1 text-[10px] font-medium text-[#8E8E93]">Entry Chart</div>
                          {t.entry_chart_path ? (
                            <img
                              src={t.entry_chart_path}
                              alt={`${t.ticker} Entry Chart`}
                              onClick={() => onPreviewChart(t.entry_chart_path!)}
                              className="h-32 w-full cursor-pointer rounded-lg border border-white/10 object-cover transition-colors hover:border-white/30"
                            />
                          ) : (
                            <div className="flex h-32 flex-col items-center justify-center rounded-lg border border-dashed border-white/10 bg-black/30 text-[11px] text-[#636366]">
                              <ImageIcon className="mb-1 h-4 w-4 opacity-50" />
                              No chart attached
                            </div>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 3: One Rule to Carry Forward */}
          <form
            onSubmit={handleSaveMonthlyRule}
            className="glass-subcard space-y-3 rounded-xl border-white/[0.12] p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[#E5B84B]" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#F5F5F7]">
                  3. One Rule to Carry Forward From {monthLabel}
                </h3>
              </div>
              {ruleSavedAt && (
                <span className="inline-flex items-center gap-1 text-[11px] text-[#30D158]">
                  <BookmarkCheck className="h-3.5 w-3.5" />
                  Saved {formatDateEu(ruleSavedAt.slice(0, 10))}
                </span>
              )}
            </div>
            <p className="text-[11px] text-[#8E8E93]">
              Turn this month&apos;s trades into one specific habit for next month. It will appear as a subtle reminder in the New Trade Logger and Calendar sidebar.
            </p>
            <div className="flex flex-col gap-2.5 sm:flex-row">
              <input
                type="text"
                placeholder="e.g. Wait for a full +5% reversal candle close before entering; never buy RSI > 45."
                value={ruleDraft}
                onChange={(e) => setRuleDraft(e.target.value)}
                className="glass-input flex-1 rounded-lg px-3 py-2 text-xs"
              />
              <button
                type="submit"
                disabled={savingRule}
                className="btn-pro-primary shrink-0 px-4 py-2 text-xs"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {savingRule ? 'Saving...' : 'Save Monthly Review'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

function MiniCheck({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 ${
        ok
          ? 'border-white/[0.08] bg-white/[0.03] text-[#D4D4D8]'
          : 'border-[#FF453A]/30 bg-[#FF453A]/[0.07] text-[#FF6961]'
      }`}
    >
      {ok ? <Check className="h-2.5 w-2.5 text-[#30D158]" /> : <X className="h-2.5 w-2.5 text-[#FF453A]" />}
      {label}
    </span>
  );
}
