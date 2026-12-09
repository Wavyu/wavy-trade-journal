import React, { useState } from 'react';
import { CheckCircle2, RefreshCw, Scissors, X } from 'lucide-react';
import { api } from '../lib/api';
import { formatPct, formatUsd } from '../lib/strategy';
import { EXIT_REASONS, type ExitReason, type Trade } from '../types/trading';
import { ChartDropzone } from './ChartDropzone';

export function PartialExitModal({
  trade,
  onClose,
  onDone,
}: {
  trade: Trade;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [price, setPrice] = useState(String(trade.tp_safe_price || trade.current_price || trade.entry_price));
  const [pct, setPct] = useState('50');
  const [notes, setNotes] = useState('Scaled out 50% near TP Safe / rapid spike; watching EMAs for buyback.');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const numPrice = Number(price) || 0;
  const numPct = Number(pct) || 0;
  const sharesSold = trade.remaining_shares * (numPct / 100);
  const estPnl = (numPrice - trade.entry_price) * sharesSold;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.partialExit(trade.id, {
        execution_date: date,
        price: numPrice,
        pct_of_remaining: numPct,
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-md">
      <div className="glass-modal w-full max-w-md rounded-xl p-5">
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
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="glass-input w-full rounded-lg px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="mb-1 block text-[#8E8E93]">Exit Price ($)</label>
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
          <div>
            <label className="mb-1 block text-[#8E8E93]">% of Remaining Shares to Sell (Default 50%)</label>
            <input
              type="number"
              min={1}
              max={100}
              value={pct}
              onChange={(e) => setPct(e.target.value)}
              className="glass-input w-full rounded-lg px-2.5 py-1.5 tabular-nums"
            />
          </div>
          <div className="glass-subcard rounded-lg px-3.5 py-2.5 tabular-nums">
            <div className="flex justify-between text-[#8E8E93]">
              <span>Shares Sold:</span>
              <span className="text-[#F5F5F7]">{sharesSold.toFixed(2)} sh</span>
            </div>
            <div className="mt-1 flex justify-between text-[#8E8E93]">
              <span>Projected Partial P&amp;L:</span>
              <span className={estPnl >= 0 ? 'font-semibold text-[#30D158]' : 'font-semibold text-[#FF453A]'}>
                {formatUsd(estPnl, true)}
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
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [price, setPrice] = useState(String(trade.current_price || trade.entry_price));
  const [amountUsd, setAmountUsd] = useState(String(Math.round(trade.position_size_usd * 0.5)));
  const [emaLevel, setEmaLevel] = useState('21 EMA');
  const [notes, setNotes] = useState('Rebound confirmed off EMA support after partial profit taking.');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.emaBuyback(trade.id, {
        execution_date: date,
        price: Number(price),
        amount_usd: Number(amountUsd),
        ema_level: emaLevel,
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-md">
      <div className="glass-modal w-full max-w-md rounded-xl p-5">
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
              <label className="mb-1 block text-[#8E8E93]">Buyback Price ($)</label>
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
              <label className="mb-1 block text-[#8E8E93]">Amount Added ($)</label>
              <input
                type="number"
                step="10"
                required
                value={amountUsd}
                onChange={(e) => setAmountUsd(e.target.value)}
                className="glass-input w-full rounded-lg px-2.5 py-1.5 tabular-nums"
              />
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

  const [exitDate, setExitDate] = useState(new Date().toISOString().slice(0, 10));
  const [exitPrice, setExitPrice] = useState(String(trade.current_price || trade.entry_price));
  const [exitReason, setExitReason] = useState<ExitReason>(defaultReason);
  const [soldTooEarly, setSoldTooEarly] = useState(false);
  const [reversedAfter, setReversedAfter] = useState(false);
  const [lessons, setLessons] = useState(trade.lessons_learned || '');
  const [exitChartPath, setExitChartPath] = useState<string | null>(trade.exit_chart_path);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const numExit = Number(exitPrice) || 0;
  const finalLegPnl = (numExit - trade.entry_price) * trade.remaining_shares;
  const totalRealized = trade.realized_pnl_usd + finalLegPnl;
  const totalPct = trade.position_size_usd > 0 ? (totalRealized / trade.position_size_usd) * 100 : 0;
  const plannedRiskUsd = Math.max(
    trade.position_size_usd * 0.01,
    Math.abs(trade.entry_price - trade.stop_loss_price) * trade.shares
  );
  const estR = totalRealized / plannedRiskUsd;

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
        lessons_learned: lessons,
        exit_chart_path: exitChartPath,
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-md">
      <div className="glass-modal max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-xl p-5">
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
                value={exitDate}
                onChange={(e) => setExitDate(e.target.value)}
                className="glass-input w-full rounded-lg px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="mb-1 block text-[#8E8E93]">Exit Price ($)</label>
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

          {/* Live Realized Summary */}
          <div className="glass-subcard grid grid-cols-3 gap-2 rounded-lg p-3 text-center tabular-nums">
            <div>
              <div className="text-[11px] text-[#8E8E93]">Total Realized P&amp;L</div>
              <div className={`text-sm font-semibold ${totalRealized >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'}`}>
                {formatUsd(totalRealized, true)}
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
