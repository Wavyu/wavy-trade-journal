import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, Scissors, X } from 'lucide-react';
import { api } from '../lib/api';
import { getLocalTodayIso } from '../lib/calendar';
import {
  calcPlannedRiskUsd,
  DEFAULT_IBKR_FEE_PLAN,
  estimateIbkrCommission,
  formatMoney,
  formatPct,
  formatPrice,
  getCurrencyShortLabel,
  IBKR_FEE_PLAN_STORAGE_KEY,
  normalizeIbkrFeePlan,
  type IbkrFeePlan,
} from '../lib/strategy';
import { EXIT_REASONS, type ExitReason, type Trade } from '../types/trading';
import { ChartDropzone } from './ChartDropzone';

function useEscapeToClose(onClose: () => void, disabled = false) {
  useEffect(() => {
    if (disabled) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, disabled]);
}

export function PartialExitModal({
  trade,
  onClose,
  onDone,
}: {
  trade: Trade;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [date, setDate] = useState(() => getLocalTodayIso());
  const [price, setPrice] = useState(String(trade.tp_safe_price || trade.current_price || trade.entry_price));
  const [pct, setPct] = useState('50');
  const [feesUsd, setFeesUsd] = useState('');
  const [feesManuallyEdited, setFeesManuallyEdited] = useState(false);
  const [ibkrPlan, setIbkrPlan] = useState<IbkrFeePlan>(() => {
    try {
      return normalizeIbkrFeePlan(window.localStorage.getItem(IBKR_FEE_PLAN_STORAGE_KEY));
    } catch {
      return DEFAULT_IBKR_FEE_PLAN;
    }
  });
  const [notes, setNotes] = useState('Scaled out 50% near TP Safe / rapid spike; watching EMAs for buyback.');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEscapeToClose(onClose, busy);

  const tradeCur = trade.currency || 'USD';
  const curLabel = getCurrencyShortLabel(tradeCur);
  const numPrice = Number(price) || 0;
  const numPct = Number(pct) || 0;
  const sharesSold = trade.remaining_shares * (numPct / 100);
  const estPnl = (numPrice - trade.entry_price) * sharesSold;
  const willClosePosition = numPct >= 99.9;
  const ibkrEstimate = estimateIbkrCommission({
    shares: sharesSold,
    tradeValue: sharesSold * numPrice,
    currency: tradeCur,
    ticker: trade.ticker,
    plan: ibkrPlan,
  });

  useEffect(() => {
    if (feesManuallyEdited) return;
    setFeesUsd(ibkrEstimate.fee > 0 ? String(ibkrEstimate.fee) : '');
  }, [ibkrEstimate.fee, feesManuallyEdited]);

  const handlePlanChange = (nextPlan: IbkrFeePlan) => {
    setIbkrPlan(nextPlan);
    setFeesManuallyEdited(false);
    try {
      window.localStorage.setItem(IBKR_FEE_PLAN_STORAGE_KEY, nextPlan);
    } catch {
      // Ignore storage error
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const submittedFee = Math.max(0, Number(feesUsd) || 0);
    try {
      await api.partialExit(trade.id, {
        execution_date: date,
        price: numPrice,
        pct_of_remaining: numPct,
        fees_usd: submittedFee,
        fees_estimated: !feesManuallyEdited && submittedFee > 0,
        notes,
      });
      await onDone();
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to log partial exit');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-md"
      onClick={() => !busy && onClose()}
    >
      <div
        className="glass-modal w-full max-w-md rounded-xl p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] pb-3.5">
          <div className="flex items-center gap-2">
            <Scissors className="h-4 w-4 text-[#A1A1AA]" />
            <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
              Partial Scale-Out — {trade.ticker}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[#8E8E93] transition-colors hover:bg-white/10 hover:text-[#F5F5F7]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <form onSubmit={submit} className="mt-4 space-y-3 text-xs">
          {err && (
            <div className="rounded-lg border border-[#FF453A]/35 bg-[#FF453A]/10 p-2.5 text-[#FF6961]">
              {err}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[#8E8E93]">Execution Date</label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="glass-input w-full rounded-lg px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="mb-1 block text-[#8E8E93]">Exit Price ({curLabel})</label>
              <input
                type="number"
                step="any"
                required
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                className="glass-input w-full rounded-lg px-2.5 py-1.5 tabular-nums"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[#8E8E93]">% of Remaining Shares to Sell (Default 50%)</label>
              <input
                type="number"
                step="any"
                min={1}
                max={100}
                required
                value={pct}
                onChange={(e) => setPct(e.target.value)}
                className="glass-input w-full rounded-lg px-2.5 py-1.5 tabular-nums"
              />
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between gap-1">
                <label className="text-[#8E8E93]">
                  Commission ({curLabel})
                  {!feesManuallyEdited && ibkrEstimate.fee > 0 && (
                    <span className="ml-1 text-[10px] text-[#C8A86B]/80">est.</span>
                  )}
                </label>
                <div className="inline-flex rounded border border-white/[0.08] bg-white/[0.03] p-0.5 text-[10px]">
                  {(['tiered', 'fixed'] as const).map((plan) => (
                    <button
                      key={plan}
                      type="button"
                      onClick={() => handlePlanChange(plan)}
                      className={`rounded px-1.5 py-0.2 capitalize ${
                        ibkrPlan === plan ? 'bg-white/[0.12] text-[#F5F5F7]' : 'text-[#8E8E93]'
                      }`}
                    >
                      {plan}
                    </button>
                  ))}
                </div>
              </div>
              <input
                type="number"
                step="any"
                min={0}
                placeholder="0.00"
                value={feesUsd}
                onChange={(e) => {
                  setFeesManuallyEdited(true);
                  setFeesUsd(e.target.value);
                }}
                className="glass-input w-full rounded-lg px-2.5 py-1.5 tabular-nums"
              />
            </div>
          </div>
          {willClosePosition && (
            <div className="flex items-start gap-2 rounded-lg border border-[#E5B84B]/35 bg-[#E5B84B]/10 p-2.5 text-[11px] text-[#E5B84B]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                Selling 100% will fully close this trade. Use <strong>Close Trade</strong> instead if you want to log an exit reason, patience flags, and post-mortem chart.
              </span>
            </div>
          )}
          <div className="glass-subcard rounded-lg px-3.5 py-2.5 tabular-nums">
            <div className="flex justify-between text-[#8E8E93]">
              <span>Shares Sold:</span>
              <span className="text-[#F5F5F7]">
                {sharesSold.toFixed(2)} sh
                {(Number(feesUsd) || 0) > 0 && (
                  <span className="ml-1 text-[11px] font-normal text-[#C8A86B]/80">
                    (+{(Number(feesUsd) || 0).toFixed(2)})
                  </span>
                )}
              </span>
            </div>
            <div className="mt-1 flex justify-between text-[#8E8E93]">
              <span>Projected Partial P&amp;L:</span>
              <span className={estPnl >= 0 ? 'font-semibold text-[#30D158]' : 'font-semibold text-[#FF453A]'}>
                {formatMoney(estPnl, tradeCur, true)}
              </span>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-[#8E8E93]">Notes</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="glass-input w-full rounded-lg px-2.5 py-1.5"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="btn-pro-ghost px-3.5 py-1.5">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="btn-pro-primary px-4 py-1.5">
              {busy ? 'Logging...' : 'Confirm Partial Exit'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function BuybackModal({
  trade,
  onClose,
  onDone,
}: {
  trade: Trade;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [date, setDate] = useState(() => getLocalTodayIso());
  const [price, setPrice] = useState(String(trade.current_price || trade.entry_price));
  const [amountUsd, setAmountUsd] = useState(String(Math.round(trade.position_size_usd * 0.5)));
  const [emaLevel, setEmaLevel] = useState('21 EMA');
  const [feesUsd, setFeesUsd] = useState('');
  const [feesManuallyEdited, setFeesManuallyEdited] = useState(false);
  const [ibkrPlan, setIbkrPlan] = useState<IbkrFeePlan>(() => {
    try {
      return normalizeIbkrFeePlan(window.localStorage.getItem(IBKR_FEE_PLAN_STORAGE_KEY));
    } catch {
      return DEFAULT_IBKR_FEE_PLAN;
    }
  });
  const [notes, setNotes] = useState('Rebound confirmed off EMA support after partial profit taking.');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEscapeToClose(onClose, busy);

  const tradeCur = trade.currency || 'USD';
  const curLabel = getCurrencyShortLabel(tradeCur);
  const numPrice = Number(price) || 0;
  const numAddUsd = Number(amountUsd) || 0;
  const addedShares = numPrice > 0 && numAddUsd > 0 ? numAddUsd / numPrice : 0;
  const nextRemaining = trade.remaining_shares + addedShares;
  const blendedEntry =
    nextRemaining > 0
      ? (trade.remaining_shares * trade.entry_price + numAddUsd) / nextRemaining
      : trade.entry_price;
  const nextTotalPosition = trade.position_size_usd + numAddUsd;
  const ibkrEstimate = estimateIbkrCommission({
    shares: addedShares,
    tradeValue: numAddUsd,
    currency: tradeCur,
    ticker: trade.ticker,
    plan: ibkrPlan,
  });

  useEffect(() => {
    if (feesManuallyEdited) return;
    setFeesUsd(ibkrEstimate.fee > 0 ? String(ibkrEstimate.fee) : '');
  }, [ibkrEstimate.fee, feesManuallyEdited]);

  const handlePlanChange = (nextPlan: IbkrFeePlan) => {
    setIbkrPlan(nextPlan);
    setFeesManuallyEdited(false);
    try {
      window.localStorage.setItem(IBKR_FEE_PLAN_STORAGE_KEY, nextPlan);
    } catch {
      // Ignore storage error
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const submittedFee = Math.max(0, Number(feesUsd) || 0);
    try {
      await api.emaBuyback(trade.id, {
        execution_date: date,
        price: Number(price),
        amount_usd: Number(amountUsd),
        ema_level: emaLevel,
        fees_usd: submittedFee,
        fees_estimated: !feesManuallyEdited && submittedFee > 0,
        notes,
      });
      await onDone();
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to log buyback');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-md"
      onClick={() => !busy && onClose()}
    >
      <div
        className="glass-modal w-full max-w-md rounded-xl p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] pb-3.5">
          <div className="flex items-center gap-2">
            <RefreshCw className="h-4 w-4 text-[#A1A1AA]" />
            <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
              EMA Rebound Buyback — {trade.ticker}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[#8E8E93] transition-colors hover:bg-white/10 hover:text-[#F5F5F7]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <form onSubmit={submit} className="mt-4 space-y-3 text-xs">
          {err && (
            <div className="rounded-lg border border-[#FF453A]/35 bg-[#FF453A]/10 p-2.5 text-[#FF6961]">
              {err}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[#8E8E93]">Buyback Date</label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="glass-input w-full rounded-lg px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="mb-1 block text-[#8E8E93]">EMA Support Bounced</label>
              <select
                value={emaLevel}
                onChange={(e) => setEmaLevel(e.target.value)}
                className="glass-input w-full rounded-lg px-2.5 py-1.5"
              >
                <option value="10 EMA">{'{10}'} EMA</option>
                <option value="21 EMA">{'{21}'} EMA</option>
                <option value="50 EMA">{'{50}'} EMA</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[#8E8E93]">Buyback Price ({curLabel})</label>
              <input
                type="number"
                step="any"
                required
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                className="glass-input w-full rounded-lg px-2.5 py-1.5 tabular-nums"
              />
            </div>
            <div>
              <label className="mb-1 block text-[#8E8E93]">Amount Added ({curLabel})</label>
              <input
                type="number"
                step="any"
                min="0.01"
                required
                value={amountUsd}
                onChange={(e) => setAmountUsd(e.target.value)}
                className="glass-input w-full rounded-lg px-2.5 py-1.5 tabular-nums"
              />
            </div>
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between gap-1">
              <label className="text-[#8E8E93]">
                Commission / Fee ({curLabel})
                {!feesManuallyEdited && ibkrEstimate.fee > 0 && (
                  <span className="ml-1 text-[10px] text-[#C8A86B]/80">est.</span>
                )}
              </label>
              <div className="inline-flex rounded border border-white/[0.08] bg-white/[0.03] p-0.5 text-[10px]">
                {(['tiered', 'fixed'] as const).map((plan) => (
                  <button
                    key={plan}
                    type="button"
                    onClick={() => handlePlanChange(plan)}
                    className={`rounded px-1.5 py-0.2 capitalize ${
                      ibkrPlan === plan ? 'bg-white/[0.12] text-[#F5F5F7]' : 'text-[#8E8E93]'
                    }`}
                  >
                    {plan}
                  </button>
                ))}
              </div>
            </div>
            <input
              type="number"
              step="any"
              min="0"
              placeholder="0.00"
              value={feesUsd}
              onChange={(e) => {
                setFeesManuallyEdited(true);
                setFeesUsd(e.target.value);
              }}
              className="glass-input w-full rounded-lg px-2.5 py-1.5 tabular-nums"
            />
          </div>
          <div className="glass-subcard rounded-lg px-3.5 py-2.5 tabular-nums">
            <div className="flex justify-between text-[#8E8E93]">
              <span>Shares Added:</span>
              <span className="text-[#F5F5F7]">+{addedShares.toFixed(2)} sh</span>
            </div>
            <div className="mt-1 flex justify-between text-[#8E8E93]">
              <span>Blended Avg Entry:</span>
              <span className="font-medium text-[#F5F5F7]">{formatPrice(blendedEntry, tradeCur)}</span>
            </div>
            <div className="mt-1 flex justify-between text-[#8E8E93]">
              <span>New Total Position:</span>
              <span className="font-semibold text-[#F5F5F7]">{formatMoney(nextTotalPosition, tradeCur)}</span>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-[#8E8E93]">Notes</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="glass-input w-full rounded-lg px-2.5 py-1.5"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="btn-pro-ghost px-3.5 py-1.5">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="btn-pro-primary px-4 py-1.5">
              {busy ? 'Saving...' : 'Confirm Buyback'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function CloseTradeModal({
  trade,
  onClose,
  onDone,
  onPreviewChart,
}: {
  trade: Trade;
  onClose: () => void;
  onDone: () => Promise<void>;
  onPreviewChart: (path: string) => void;
}) {
  const defaultReason: ExitReason = trade.ema50_hit_magnet
    ? '50 EMA Rule'
    : trade.ema21_failed_close
    ? '21 EMA Rule'
    : trade.ema10_under_2days
    ? '10 EMA Rule'
    : 'Reversal Warning Sign';

  const [exitDate, setExitDate] = useState(() => getLocalTodayIso());
  const [exitPrice, setExitPrice] = useState(String(trade.current_price || trade.entry_price));
  const [exitReason, setExitReason] = useState<ExitReason>(defaultReason);
  const [exitFeesUsd, setExitFeesUsd] = useState('');
  const [feesManuallyEdited, setFeesManuallyEdited] = useState(false);
  const [ibkrPlan, setIbkrPlan] = useState<IbkrFeePlan>(() => {
    try {
      return normalizeIbkrFeePlan(window.localStorage.getItem(IBKR_FEE_PLAN_STORAGE_KEY));
    } catch {
      return DEFAULT_IBKR_FEE_PLAN;
    }
  });
  const [soldTooEarly, setSoldTooEarly] = useState(Boolean(trade.sold_too_early));
  const [reversedAfter, setReversedAfter] = useState(Boolean(trade.reversed_after_exit));
  const [planFollowed, setPlanFollowed] = useState<boolean | null>(trade.plan_followed ?? null);
  const [lessons, setLessons] = useState(trade.lessons_learned || '');
  const [exitChartPath, setExitChartPath] = useState<string | null>(trade.exit_chart_path);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEscapeToClose(onClose, busy);

  const tradeCur = trade.currency || 'USD';
  const curLabel = getCurrencyShortLabel(tradeCur);
  const numExit = Number(exitPrice) || 0;
  const ibkrEstimate = estimateIbkrCommission({
    shares: trade.remaining_shares,
    tradeValue: trade.remaining_shares * numExit,
    currency: tradeCur,
    ticker: trade.ticker,
    plan: ibkrPlan,
  });

  useEffect(() => {
    if (feesManuallyEdited) return;
    setExitFeesUsd(ibkrEstimate.fee > 0 ? String(ibkrEstimate.fee) : '');
  }, [ibkrEstimate.fee, feesManuallyEdited]);

  const handlePlanChange = (nextPlan: IbkrFeePlan) => {
    setIbkrPlan(nextPlan);
    setFeesManuallyEdited(false);
    try {
      window.localStorage.setItem(IBKR_FEE_PLAN_STORAGE_KEY, nextPlan);
    } catch {
      // Ignore storage error
    }
  };

  const numExitFees = Math.max(0, Number(exitFeesUsd) || 0);
  const totalFees = Number(((trade.fees_usd || 0) + numExitFees).toFixed(2));
  const finalLegPnl = (numExit - trade.entry_price) * trade.remaining_shares;
  const totalRealized = Number((trade.realized_pnl_usd + finalLegPnl).toFixed(2));
  const totalNet = Number((totalRealized - totalFees).toFixed(2));
  const totalPct = trade.position_size_usd > 0 ? Number(((totalRealized / trade.position_size_usd) * 100).toFixed(2)) : 0;
  const plannedRiskUsd = calcPlannedRiskUsd(
    trade.entry_price,
    trade.stop_loss_price,
    trade.position_size_usd
  );
  const estR = Number((totalRealized / plannedRiskUsd).toFixed(2));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.closeTrade(trade.id, {
        exit_date: exitDate,
        exit_price: numExit,
        exit_reason: exitReason,
        sold_too_early: soldTooEarly,
        reversed_after_exit: reversedAfter,
        plan_followed: planFollowed,
        lessons_learned: lessons,
        exit_chart_path: exitChartPath,
        exit_fees_usd: numExitFees,
        fees_estimated: !feesManuallyEdited && numExitFees > 0,
      });
      await onDone();
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to close trade');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-md"
      onClick={() => !busy && onClose()}
    >
      <div
        className="glass-modal max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-xl p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] pb-3.5">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-[#A1A1AA]" />
            <h3 className="text-base font-semibold tracking-tight text-[#F5F5F7]">
              Close &amp; Post-Mortem — {trade.ticker}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[#8E8E93] transition-colors hover:bg-white/10 hover:text-[#F5F5F7]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={submit} className="mt-4 space-y-3.5 text-xs">
          {err && (
            <div className="rounded-lg border border-[#FF453A]/35 bg-[#FF453A]/10 p-2.5 text-[#FF6961]">
              {err}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[#8E8E93]">Exit Date</label>
              <input
                type="date"
                required
                value={exitDate}
                onChange={(e) => setExitDate(e.target.value)}
                className="glass-input w-full rounded-lg px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="mb-1 block text-[#8E8E93]">Exit Price ({curLabel})</label>
              <input
                type="number"
                step="any"
                required
                value={exitPrice}
                onChange={(e) => setExitPrice(e.target.value)}
                className="glass-input w-full rounded-lg px-2.5 py-1.5 tabular-nums"
              />
            </div>
            <div>
              <label className="mb-1 block text-[#8E8E93]">Exit Trigger / Reason</label>
              <select
                value={exitReason}
                onChange={(e) => setExitReason(e.target.value as ExitReason)}
                className="glass-input w-full rounded-lg px-2.5 py-1.5"
              >
                {EXIT_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <div className="mb-1 flex items-center justify-between gap-1">
                <label className="text-[#8E8E93]">
                  Exit Commission ({curLabel})
                  {!feesManuallyEdited && ibkrEstimate.fee > 0 && (
                    <span className="ml-1 text-[10px] text-[#C8A86B]/80">est.</span>
                  )}
                </label>
                <div className="inline-flex rounded border border-white/[0.08] bg-white/[0.03] p-0.5 text-[10px]">
                  {(['tiered', 'fixed'] as const).map((plan) => (
                    <button
                      key={plan}
                      type="button"
                      onClick={() => handlePlanChange(plan)}
                      className={`rounded px-1.5 py-0.2 capitalize ${
                        ibkrPlan === plan ? 'bg-white/[0.12] text-[#F5F5F7]' : 'text-[#8E8E93]'
                      }`}
                    >
                      {plan}
                    </button>
                  ))}
                </div>
              </div>
              <input
                type="number"
                step="any"
                min="0"
                placeholder="0.00"
                value={exitFeesUsd}
                onChange={(e) => {
                  setFeesManuallyEdited(true);
                  setExitFeesUsd(e.target.value);
                }}
                className="glass-input w-full rounded-lg px-2.5 py-1.5 tabular-nums"
              />
            </div>
            <div className="flex items-end pb-1.5 text-[11px] text-[#8E8E93] tabular-nums">
              Prior fees: {formatMoney(trade.fees_usd || 0, tradeCur)}
              {trade.fees_estimated && (
                <span className="ml-1 text-[10px] text-[#C8A86B]/80">(est.)</span>
              )}
            </div>
          </div>

          {/* Live Realized Summary */}
          <div className="glass-subcard space-y-2 rounded-lg p-3 text-center tabular-nums">
            <div className="grid grid-cols-3 gap-2">
              <div>
                <div className="text-[11px] text-[#8E8E93]">Gross Realized P&amp;L</div>
                <div className={`text-sm font-semibold ${totalRealized >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'}`}>
                  {formatMoney(totalRealized, tradeCur, true)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#8E8E93]">Return %</div>
                <div className={`text-sm font-semibold ${totalPct >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'}`}>
                  {formatPct(totalPct, true)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#8E8E93]">R-Multiple</div>
                <div className={`text-sm font-semibold ${estR >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'}`}>
                  {estR >= 0 ? `+${estR.toFixed(2)}R` : `${estR.toFixed(2)}R`}
                </div>
              </div>
            </div>
            {totalFees > 0 && (
              <div className="flex items-center justify-between border-t border-white/[0.08] pt-2 text-[11px]">
                <span className="text-[#8E8E93]">Total Fees: {formatMoney(totalFees, tradeCur)}</span>
                <span className="font-semibold text-[#F5F5F7]">
                  Net P&amp;L:{' '}
                  <span className={totalNet >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'}>
                    {formatMoney(totalNet, tradeCur, true)}
                  </span>
                </span>
              </div>
            )}
          </div>

          {/* Plan Adherence Check */}
          <div className="glass-subcard flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2.5">
            <div>
              <div className="font-medium text-[#F5F5F7]">Did I follow my plan?</div>
              <div className="text-[10px] text-[#8E8E93]">
                Rate process separately from P&amp;L (editable anytime in Monthly Review)
              </div>
            </div>
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPlanFollowed((cur) => (cur === true ? null : true))}
                className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  planFollowed === true
                    ? 'border-[#30D158]/50 bg-[#30D158]/20 text-[#30D158]'
                    : 'border-white/10 bg-white/[0.03] text-[#A1A1AA] hover:border-white/25 hover:text-white'
                }`}
              >
                Yes
              </button>
              <button
                type="button"
                onClick={() => setPlanFollowed((cur) => (cur === false ? null : false))}
                className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  planFollowed === false
                    ? 'border-[#FF453A]/50 bg-[#FF453A]/20 text-[#FF6961]'
                    : 'border-white/10 bg-white/[0.03] text-[#A1A1AA] hover:border-white/25 hover:text-white'
                }`}
              >
                No
              </button>
            </div>
          </div>

          {/* Patience Check */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="glass-subcard flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2.5 text-[#D4D4D8]">
              <input
                type="checkbox"
                checked={soldTooEarly}
                onChange={(e) => setSoldTooEarly(e.target.checked)}
                className="accent-white"
              />
              <span>Sold too early? (Patience check)</span>
            </label>
            <label className="glass-subcard flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2.5 text-[#D4D4D8]">
              <input
                type="checkbox"
                checked={reversedAfter}
                onChange={(e) => setReversedAfter(e.target.checked)}
                className="accent-[#FF453A]"
              />
              <span>Price later reversed without me?</span>
            </label>
          </div>

          <div>
            <label className="mb-1 block text-[#8E8E93]">Lessons Learned / Reversal Warning Sign Notes</label>
            <textarea
              rows={3}
              placeholder="Did reversal signs match the 10/21/50 EMA rules? Would holding longer have hit H3?"
              value={lessons}
              onChange={(e) => setLessons(e.target.value)}
              className="glass-input w-full rounded-lg px-2.5 py-1.5"
            />
          </div>

          <ChartDropzone
            label="Exit Chart Screenshot (Optional — Ctrl+V)"
            value={exitChartPath}
            onChange={setExitChartPath}
            onPreview={onPreviewChart}
          />

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="btn-pro-ghost px-3.5 py-1.5">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="btn-pro-primary px-4 py-1.5">
              {busy ? 'Closing...' : 'Close Position & Log Review'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
