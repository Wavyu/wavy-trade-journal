import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Edit3,
  Eye,
  Flame,
  Plus,
  RefreshCw,
  Scissors,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import { api } from '../lib/api';
import { getLocalTodayIso } from '../lib/calendar';
import { getBlurClass, usePrivacy } from '../lib/privacy';
import {
  addTradingDays,
  calcDaysHeld,
  calcDistancePct,
  calcLiveR,
  calcUnrealizedPnl,
  formatDateEu,
  formatMoney,
  formatPct,
  formatPrice,
  getCurrencyShortLabel,
  toBaseAmount,
} from '../lib/strategy';
import { ENTRY_LINE_LABELS, type PortfolioSummary, type Trade } from '../types/trading';

interface ActiveTradesViewProps {
  trades: Trade[];
  portfolio?: PortfolioSummary | null;
  showExamples?: boolean;
  onToggleExamples?: () => void;
  showPaperTrades?: boolean;
  onTogglePaperTrades?: () => void;
  onRefresh: () => Promise<void>;
  onNewTrade: () => void;
  onEditTrade: (trade: Trade) => void;
  onPartialExit: (trade: Trade) => void;
  onBuyback: (trade: Trade) => void;
  onCloseTrade: (trade: Trade) => void;
  onPreviewChart: (path: string) => void;
}

function ActiveTradeCard({
  trade,
  baseCurrency,
  onRefresh,
  onEditTrade,
  onPartialExit,
  onBuyback,
  onCloseTrade,
  onPreviewChart,
}: {
  trade: Trade;
  baseCurrency: string;
  onRefresh: () => Promise<void>;
  onEditTrade: (trade: Trade) => void;
  onPartialExit: (trade: Trade) => void;
  onBuyback: (trade: Trade) => void;
  onCloseTrade: (trade: Trade) => void;
  onPreviewChart: (path: string) => void;
}) {
  const { blurPnl } = usePrivacy();
  const tradeCur = trade.currency || baseCurrency;
  const tradeCurLabel = getCurrencyShortLabel(tradeCur);
  const isCrossCurrency = tradeCur !== baseCurrency;
  const [priceInput, setPriceInput] = useState(String(trade.current_price));
  const [savingPrice, setSavingPrice] = useState(false);
  const [togglingEma, setTogglingEma] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);

  useEffect(() => {
    setPriceInput(String(trade.current_price));
  }, [trade.current_price]);

  const daysHeld = calcDaysHeld(trade.entry_date);
  const windowPct = Math.min(100, Math.round((daysHeld / 45) * 100));
  const pnl = calcUnrealizedPnl(trade);
  const liveR = calcLiveR(trade);

  const hasEmaTrigger = trade.ema10_under_2days || trade.ema21_failed_close || trade.ema50_hit_magnet;
  const hitStop = trade.current_price <= trade.stop_loss_price;
  const lineMeta = ENTRY_LINE_LABELS[trade.entry_line_type];

  const saveCurrentPrice = async () => {
    if (savingPrice) return;
    const num = Number(priceInput);
    if (!Number.isFinite(num) || num <= 0) {
      setPriceInput(String(trade.current_price));
      return;
    }
    if (num === trade.current_price) return;
    setSavingPrice(true);
    setCardError(null);
    try {
      await api.updateTrade(trade.id, { current_price: num });
      await onRefresh();
    } catch (err) {
      setPriceInput(String(trade.current_price));
      setCardError(err instanceof Error ? err.message : 'Failed to update price');
    } finally {
      setSavingPrice(false);
    }
  };

  const toggleEmaRule = async (
    field: 'ema10_under_2days' | 'ema21_failed_close' | 'ema50_hit_magnet',
    nextVal: boolean
  ) => {
    if (togglingEma) return;
    setTogglingEma(true);
    setCardError(null);
    try {
      await api.updateTrade(trade.id, { [field]: nextVal });
      await onRefresh();
    } catch (err) {
      setCardError(err instanceof Error ? err.message : 'Failed to update EMA rule');
    } finally {
      setTogglingEma(false);
    }
  };

  const pocDist = calcDistancePct(trade.current_price, trade.vrvp_poc_price);
  const safeDist = calcDistancePct(trade.current_price, trade.tp_safe_price);
  const maxDist = calcDistancePct(trade.current_price, trade.tp_max_price);
  const stopDist = calcDistancePct(trade.current_price, trade.stop_loss_price);
  const stopLossPct =
    trade.entry_price > 0 && trade.stop_loss_price > 0
      ? Number((((trade.entry_price - trade.stop_loss_price) / trade.entry_price) * 100).toFixed(1))
      : 5;

  return (
    <article
      className={`glass-panel glass-panel-hover rounded-xl p-5 ${
        hasEmaTrigger || hitStop
          ? '!border-[#FF453A]/50'
          : trade.is_paper
          ? '!border-dashed !border-[#A78BFA]/35'
          : trade.is_demo
          ? '!border-dashed !border-white/15'
          : ''
      }`}
    >
      {/* Top Banner Alerts */}
      {hasEmaTrigger && (
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#FF453A]/35 bg-[#FF453A]/10 px-3.5 py-2 text-xs text-[#FF6961]">
          <div className="flex items-center gap-2 font-medium">
            <Flame className="h-4 w-4 shrink-0 text-[#FF453A]" />
            <span>Reversal warning sign triggered — strategy calls for selling position</span>
          </div>
          <button
            type="button"
            onClick={() => onCloseTrade(trade)}
            className="rounded-md bg-[#FF453A] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#FF6961]"
          >
            Close Trade Now
          </button>
        </div>
      )}

      {cardError && (
        <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-[#FF453A]/35 bg-[#FF453A]/10 px-3 py-1.5 text-[11px] text-[#FF6961]">
          <span>{cardError}</span>
          <button
            type="button"
            onClick={() => setCardError(null)}
            className="text-[10px] underline hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}

      {hitStop && (
        <div className="mb-3.5 flex items-center gap-2 rounded-lg border border-[#E5B84B]/35 bg-[#E5B84B]/10 px-3.5 py-2 text-xs text-[#E5B84B]">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>
            Price ({formatPrice(trade.current_price, tradeCur)}) is at/below{' '}
            {stopLossPct >= 0
              ? `hard -${stopLossPct}% stop`
              : `trailing +${Math.abs(stopLossPct)}% stop`}{' '}
            ({formatPrice(trade.stop_loss_price, tradeCur)}). Check for a
            lower LTF catch line{trade.secondary_ltf_stop_price ? ` (${formatPrice(trade.secondary_ltf_stop_price, tradeCur)})` : ''} or exit
            per stop rule.
          </span>
        </div>
      )}

      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-semibold tracking-tight text-[#F5F5F7]">{trade.ticker}</h3>
            {isCrossCurrency && (
              <span
                className="rounded-md border border-white/[0.12] bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-medium text-[#D4D4D8]"
                title={`Traded in ${tradeCur} (1 ${tradeCur} = ${trade.fx_rate_to_base.toFixed(4)} ${baseCurrency})`}
              >
                {tradeCur}
              </span>
            )}
            <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] font-medium text-[#A1A1AA]">
              {lineMeta.short}
            </span>
            <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] font-medium text-[#A1A1AA]">
              {trade.status === 'PARTIAL' ? 'Partial' : 'Open'}
            </span>
            <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] font-medium text-[#A1A1AA]">
              DD {trade.dd_score}/10 · {trade.dd_score >= 6 ? 'Holdable' : 'Momentum'}
            </span>
            {trade.is_paper && (
              <span
                className="rounded-md border border-[#A78BFA]/40 bg-[#A78BFA]/15 px-2 py-0.5 text-[11px] font-medium text-[#C4B5FD]"
                title="Paper Trade — excluded from real portfolio capital, buying power, open risk, and IBKR sync"
              >
                Paper Trade
              </span>
            )}
            {trade.is_demo && (
              <span
                className="rounded-md border border-white/[0.12] bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium text-[#F5F5F7]"
                title="Purely demonstrative — excluded from portfolio capital, buying power, and risk alerts"
              >
                Example · Excluded
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-[#8E8E93]">
            {trade.company_name || trade.ticker} · {trade.sector} · {trade.timeframe} · Beta{' '}
            <span className="text-[#D4D4D8] tabular-nums">{trade.beta_1y.toFixed(2)}</span>
          </p>
          {trade.is_paper && (trade.skip_reason || trade.review_due_date) && (
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
              {trade.skip_reason && (
                <span className="rounded border border-[#A78BFA]/25 bg-[#A78BFA]/[0.08] px-2 py-0.5 text-[#D8B4FE]">
                  {trade.skip_reason}
                </span>
              )}
              {(() => {
                const due = trade.review_due_date || addTradingDays(trade.entry_date, 10);
                if (!due) return null;
                const isDue = due <= getLocalTodayIso();
                return (
                  <span
                    className={`tabular-nums ${
                      isDue && !trade.skip_verdict ? 'font-medium text-[#E5B84B]' : 'text-[#8E8E93]'
                    }`}
                  >
                    {isDue && !trade.skip_verdict
                      ? `10d revisit due (${formatDateEu(due)})`
                      : `Revisit ${formatDateEu(due)}`}
                  </span>
                );
              })()}
            </div>
          )}
        </div>

        {/* Live P&L + Inline Current Price */}
        <div className="flex flex-wrap items-center gap-4">
          <div className="text-right">
            <label className="block text-[11px] text-[#8E8E93]">Current Price ({tradeCurLabel})</label>
            <div className="mt-1 flex items-center gap-1">
              <input
                type="number"
                step="any"
                value={priceInput}
                onChange={(e) => setPriceInput(e.target.value)}
                onBlur={saveCurrentPrice}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') saveCurrentPrice();
                }}
                className="glass-input w-24 rounded-lg px-2.5 py-1 text-right text-sm font-semibold tabular-nums"
              />
              {savingPrice && <span className="text-[11px] text-[#8E8E93]">...</span>}
            </div>
          </div>

          <div className="text-right tabular-nums">
            <div className="text-[11px] text-[#8E8E93]">Unrealized P&amp;L</div>
            <div className={`text-base font-semibold ${pnl.usd >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'}`}>
              <span className={getBlurClass(blurPnl, 'md')}>{formatMoney(pnl.usd, tradeCur, true)}</span>{' '}
              <span className="text-xs font-medium">({formatPct(pnl.pct, true)})</span>
            </div>
            <div className="text-[11px] text-[#8E8E93]">
              {liveR >= 0 ? `+${liveR.toFixed(2)}R` : `${liveR.toFixed(2)}R`} ·{' '}
              {formatMoney(trade.remaining_shares * trade.entry_price, tradeCur, false, 0)}
              {(trade.fees_usd ?? 0) > 0 && (
                <span
                  className="ml-0.5 text-[10px] text-[#C8A86B]/80"
                  title={
                    trade.fees_estimated
                      ? 'Estimated IBKR commission — IBKR Flex sync will override with actual fee'
                      : 'Recorded commission / fees'
                  }
                >
                  (+{Number(trade.fees_usd).toFixed(2)})
                </span>
              )}
              {isCrossCurrency && (
                <span>
                  {' '}
                  (≈ {formatMoney(toBaseAmount(trade.remaining_shares * trade.entry_price, trade.fx_rate_to_base), baseCurrency, false, 0)})
                </span>
              )}{' '}
              {trade.is_demo ? '(demo)' : trade.is_paper ? '(paper)' : 'deployed'}
            </div>
          </div>
        </div>
      </div>

      {/* Days Held Swing Window Bar (3 Days – 6 Weeks / 45 Days) */}
      <div className="glass-subcard mt-4 rounded-lg px-3.5 py-2.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="flex items-center gap-1.5 text-[#A1A1AA]">
            <Clock className="h-3.5 w-3.5 text-[#8E8E93]" />
            Swing Window: <strong className="font-medium text-[#F5F5F7] tabular-nums">{daysHeld}d held</strong>
            <span className="text-[#636366]">(3d – 45d)</span>
          </span>
          <span
            className={`font-medium ${
              daysHeld > 45 ? 'text-[#FF453A]' : daysHeld >= 35 ? 'text-[#E5B84B]' : 'text-[#8E8E93]'
            }`}
          >
            {daysHeld > 45
              ? 'Past 6-Week Cap'
              : daysHeld >= 35
              ? 'Near 6-Week Limit'
              : daysHeld < 3
              ? 'Early (<3d)'
              : 'In Window'}
          </span>
        </div>
        <div className="relative mt-2 h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
          <div className="absolute bottom-0 top-0 left-[6.6%] z-10 w-px bg-white/30" title="3-Day Min" />
          <div
            className={`h-full rounded-full transition-all ${
              daysHeld > 45 ? 'bg-[#FF453A]' : daysHeld >= 35 ? 'bg-[#E5B84B]' : 'bg-white/75'
            }`}
            style={{ width: `${windowPct}%` }}
          />
        </div>
      </div>

      {/* Price Ladder: Hard Stop -> Entry -> VRVP POC -> Indicative TP Safe -> Indicative TP Max */}
      <div className="mt-3 grid grid-cols-2 gap-2 text-xs tabular-nums sm:grid-cols-5">
        <div className="glass-subcard rounded-lg px-3 py-2">
          <div className="text-[11px] text-[#8E8E93]">
            {stopLossPct >= 0
              ? `Hard Stop (-${stopLossPct}%)`
              : `Trail Stop (+${Math.abs(stopLossPct)}%)`}
          </div>
          <div className="mt-0.5 font-semibold text-[#F5F5F7]">{formatPrice(trade.stop_loss_price, tradeCur)}</div>
          <div className="text-[11px] text-[#FF453A]">{stopDist !== null ? formatPct(stopDist, true) : '—'}</div>
        </div>
        <div className="glass-subcard rounded-lg px-3 py-2">
          <div className="text-[11px] text-[#8E8E93]">Avg Entry</div>
          <div className="mt-0.5 font-semibold text-[#F5F5F7]">{formatPrice(trade.entry_price, tradeCur)}</div>
          <div className="text-[11px] text-[#636366]">{trade.remaining_shares.toFixed(1)} sh left</div>
        </div>
        <div className="glass-subcard rounded-lg px-3 py-2">
          <div className="text-[11px] text-[#8E8E93]">VRVP POC</div>
          <div className="mt-0.5 font-semibold text-[#F5F5F7]">
            {trade.vrvp_poc_price ? formatPrice(trade.vrvp_poc_price, tradeCur) : '—'}
          </div>
          <div className="text-[11px] text-[#A1A1AA]">{pocDist !== null ? formatPct(pocDist, true) : 'Not set'}</div>
        </div>
        <div className="glass-subcard rounded-lg px-3 py-2">
          <div className="text-[11px] text-[#8E8E93]">Ind. TP Safe</div>
          <div className="mt-0.5 font-semibold text-[#F5F5F7]">
            {trade.tp_safe_price ? formatPrice(trade.tp_safe_price, tradeCur) : '—'}
          </div>
          <div className="text-[11px] text-[#30D158]">{safeDist !== null ? formatPct(safeDist, true) : 'Upside ref'}</div>
        </div>
        <div className="glass-subcard rounded-lg px-3 py-2">
          <div className="text-[11px] text-[#8E8E93]">Ind. TP Max</div>
          <div className="mt-0.5 font-semibold text-[#F5F5F7]">
            {trade.tp_max_price ? formatPrice(trade.tp_max_price, tradeCur) : '—'}
          </div>
          <div className="text-[11px] text-[#30D158]">{maxDist !== null ? formatPct(maxDist, true) : 'Max ref'}</div>
        </div>
      </div>

      {/* 3-EMA Reversal Warning Sign Quick-Check Toggles */}
      <div className="glass-subcard mt-3 rounded-lg p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[11px] font-medium text-[#A1A1AA]">
            <AlertTriangle className="h-3.5 w-3.5 text-[#8E8E93]" />
            Reversal Warning Signs — 3-EMA Exit Rules
          </span>
          <span className="text-[11px] text-[#636366]">Primary sell triggers</span>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <button
            type="button"
            disabled={togglingEma}
            onClick={() => void toggleEmaRule('ema10_under_2days', !trade.ema10_under_2days)}
            className={`flex items-center justify-between rounded-lg border px-2.5 py-2 text-left text-[11px] font-medium transition-colors disabled:opacity-60 ${
              trade.ema10_under_2days
                ? 'border-[#FF453A]/50 bg-[#FF453A]/12 text-[#F5F5F7]'
                : 'border-white/[0.08] bg-white/[0.025] text-[#A1A1AA] hover:border-white/20 hover:text-[#F5F5F7]'
            }`}
          >
            <span>&gt; 2 days under {'{10}'} EMA</span>
            <span className={`font-semibold ${trade.ema10_under_2days ? 'text-[#FF453A]' : 'text-[#636366]'}`}>
              {trade.ema10_under_2days ? 'SELL' : 'OK'}
            </span>
          </button>

          <button
            type="button"
            disabled={togglingEma}
            onClick={() => void toggleEmaRule('ema21_failed_close', !trade.ema21_failed_close)}
            className={`flex items-center justify-between rounded-lg border px-2.5 py-2 text-left text-[11px] font-medium transition-colors disabled:opacity-60 ${
              trade.ema21_failed_close
                ? 'border-[#FF453A]/50 bg-[#FF453A]/12 text-[#F5F5F7]'
                : 'border-white/[0.08] bg-white/[0.025] text-[#A1A1AA] hover:border-white/20 hover:text-[#F5F5F7]'
            }`}
          >
            <span>4H/1D failed close &gt; {'{21}'} EMA</span>
            <span className={`font-semibold ${trade.ema21_failed_close ? 'text-[#FF453A]' : 'text-[#636366]'}`}>
              {trade.ema21_failed_close ? 'SELL' : 'OK'}
            </span>
          </button>

          <button
            type="button"
            disabled={togglingEma}
            onClick={() => void toggleEmaRule('ema50_hit_magnet', !trade.ema50_hit_magnet)}
            className={`flex items-center justify-between rounded-lg border px-2.5 py-2 text-left text-[11px] font-medium transition-colors disabled:opacity-60 ${
              trade.ema50_hit_magnet
                ? 'border-[#FF453A]/50 bg-[#FF453A]/12 text-[#F5F5F7]'
                : 'border-white/[0.08] bg-white/[0.025] text-[#A1A1AA] hover:border-white/20 hover:text-[#F5F5F7]'
            }`}
          >
            <span>Hit / passed {'{50}'} EMA magnet</span>
            <span className={`font-semibold ${trade.ema50_hit_magnet ? 'text-[#FF453A]' : 'text-[#636366]'}`}>
              {trade.ema50_hit_magnet ? 'SELL' : 'OK'}
            </span>
          </button>
        </div>
      </div>

      {/* Executions / Partial Realized Note */}
      {trade.executions.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-[#A1A1AA]">
          <span
            className={`font-medium ${
              trade.realized_pnl_usd >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
            }`}
          >
            Realized Partial:{' '}
            <span className={getBlurClass(blurPnl, 'sm')}>
              {formatMoney(trade.realized_pnl_usd, tradeCur, true)}
            </span>
          </span>
          <span className="text-[#636366]">·</span>
          {trade.executions.map((ex) => (
            <span
              key={ex.id}
              className="rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[11px]"
            >
              {ex.execution_type === 'PARTIAL_EXIT'
                ? `Scaled ${ex.pct_of_position}% @ ${formatPrice(ex.price, tradeCur)}`
                : `Rebuy ${ex.ema_level} @ ${formatPrice(ex.price, tradeCur)}`}
            </span>
          ))}
        </div>
      )}

      {/* Action Buttons */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onEditTrade(trade)}
            className="btn-pro-ghost px-3 py-1.5 text-xs"
          >
            <Edit3 className="h-3.5 w-3.5 text-[#8E8E93]" /> Edit
          </button>
          {trade.entry_chart_path && (
            <button
              type="button"
              onClick={() => onPreviewChart(trade.entry_chart_path!)}
              className="btn-pro-ghost px-3 py-1.5 text-xs"
            >
              <Eye className="h-3.5 w-3.5 text-[#8E8E93]" /> Entry Chart
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onPartialExit(trade)}
            className="btn-pro-ghost px-3 py-1.5 text-xs"
          >
            <Scissors className="h-3.5 w-3.5 text-[#8E8E93]" /> 50% Partial Exit
          </button>
          {trade.status === 'PARTIAL' && (
            <button
              type="button"
              onClick={() => onBuyback(trade)}
              className="btn-pro-ghost px-3 py-1.5 text-xs"
            >
              <RefreshCw className="h-3.5 w-3.5 text-[#8E8E93]" /> EMA Buyback
            </button>
          )}
          <button
            type="button"
            onClick={() => onCloseTrade(trade)}
            className="btn-pro-primary px-3.5 py-1.5 text-xs"
          >
            <CheckCircle2 className="h-3.5 w-3.5" /> Close &amp; Post-Mortem
          </button>
        </div>
      </div>
    </article>
  );
}

export function ActiveTradesView({
  trades,
  portfolio,
  showExamples: controlledShowExamples,
  onToggleExamples,
  showPaperTrades: controlledShowPaperTrades,
  onTogglePaperTrades,
  onRefresh,
  onNewTrade,
  onEditTrade,
  onPartialExit,
  onBuyback,
  onCloseTrade,
  onPreviewChart,
}: ActiveTradesViewProps) {
  const baseCurrency = portfolio?.metrics.baseCurrency || portfolio?.config.base_currency || 'USD';
  const [localShowExamples, setLocalShowExamples] = useState(false);
  const showExamples = controlledShowExamples ?? localShowExamples;
  const toggleShowExamples = onToggleExamples ?? (() => setLocalShowExamples((v) => !v));
  const [localShowPaperTrades, setLocalShowPaperTrades] = useState(false);
  const showPaperTrades = controlledShowPaperTrades ?? localShowPaperTrades;
  const toggleShowPaperTrades = onTogglePaperTrades ?? (() => setLocalShowPaperTrades((v) => !v));
  const [refreshingPrices, setRefreshingPrices] = useState(false);
  const [refreshStatus, setRefreshStatus] = useState<string | null>(null);
  const allActiveTrades = trades.filter((t) => t.status === 'OPEN' || t.status === 'PARTIAL');
  const realActiveTrades = allActiveTrades.filter((t) => !t.is_demo && !t.is_paper);
  const paperActiveTrades = allActiveTrades.filter((t) => t.is_paper && !t.is_demo);
  const demoActiveTrades = allActiveTrades.filter((t) => t.is_demo);

  const handleRefreshLivePrices = async () => {
    setRefreshingPrices(true);
    setRefreshStatus(null);
    try {
      const res = await api.refreshActivePrices();
      await onRefresh();
      const updatedCount = res.updated.length;
      const failedCount = res.failed.length;
      if (updatedCount > 0 && failedCount === 0) {
        setRefreshStatus(`Updated ${updatedCount} live price${updatedCount === 1 ? '' : 's'}`);
      } else if (updatedCount > 0) {
        setRefreshStatus(`Updated ${updatedCount}, failed ${failedCount}`);
      } else if (failedCount > 0) {
        setRefreshStatus(`Failed to refresh ${failedCount} ticker${failedCount === 1 ? '' : 's'}`);
      } else {
        setRefreshStatus('No active tickers to refresh');
      }
    } catch (err) {
      setRefreshStatus(err instanceof Error ? err.message : 'Refresh failed');
    } finally {
      setRefreshingPrices(false);
    }
  };

  if (realActiveTrades.length === 0 && paperActiveTrades.length === 0 && demoActiveTrades.length === 0) {
    return (
      <div className="glass-panel rounded-xl p-12 text-center">
        <TrendingUp className="mx-auto h-9 w-9 text-[#8E8E93]" />
        <h2 className="mt-3 text-base font-semibold tracking-tight text-[#F5F5F7]">No Active Swing Positions</h2>
        <p className="mx-auto mt-1.5 max-w-md text-xs text-[#8E8E93]">
          Wait for an L1–L2–L3 bounce +5% reversal confirmation below VRVP POC and the 3-EMAs before opening a new trade.
        </p>
        <button
          type="button"
          onClick={onNewTrade}
          className="btn-pro-primary mt-5 px-4 py-2 text-xs"
        >
          <Plus className="h-4 w-4" /> Log New Swing Setup
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-[#F5F5F7]">
              Active Swing Positions ({realActiveTrades.length})
            </h2>
            <p className="text-xs text-[#8E8E93]">
              Click Current Price to update live P&amp;L. Toggle 3-EMA reversal warning signs whenever price weakens.
            </p>
          </div>
          {allActiveTrades.length > 0 && (
            <div className="flex items-center gap-2.5">
              {refreshStatus && <span className="text-xs text-[#8E8E93]">{refreshStatus}</span>}
              <button
                type="button"
                onClick={handleRefreshLivePrices}
                disabled={refreshingPrices}
                className="btn-pro-ghost px-3 py-1.5 text-xs"
              >
                <RefreshCw className={`h-3.5 w-3.5 text-[#8E8E93] ${refreshingPrices ? 'animate-spin' : ''}`} />
                {refreshingPrices ? 'Refreshing...' : 'Refresh Live Prices'}
              </button>
            </div>
          )}
        </div>

        {realActiveTrades.length === 0 ? (
          <div className="glass-panel flex flex-wrap items-center justify-between gap-4 rounded-xl p-5">
            <div className="flex items-center gap-3.5">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-[#A1A1AA]">
                <TrendingUp className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[#F5F5F7]">No Active Real Swing Positions</h3>
                <p className="mt-0.5 text-xs text-[#8E8E93]">
                  Your {portfolio?.metrics.swingTargetPct ?? 55}% swing pool is 100% available. Example trades below are purely demonstrative and do not affect portfolio value.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onNewTrade}
              className="btn-pro-primary px-4 py-2 text-xs"
            >
              <Plus className="h-4 w-4" /> Log New Swing Setup
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {realActiveTrades.map((trade) => (
              <ActiveTradeCard
                key={trade.id}
                trade={trade}
                baseCurrency={baseCurrency}
                onRefresh={onRefresh}
                onEditTrade={onEditTrade}
                onPartialExit={onPartialExit}
                onBuyback={onBuyback}
                onCloseTrade={onCloseTrade}
                onPreviewChart={onPreviewChart}
              />
            ))}
          </div>
        )}
      </div>

      {paperActiveTrades.length > 0 && (
        <div className="space-y-3 border-t border-white/[0.08] pt-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-[#C4B5FD]">
                Paper Trades ({paperActiveTrades.length})
              </h2>
              <p className="text-xs text-[#8E8E93]">
                Simulated setups &amp; passed trades tracked for 10-trading-day revisit — excluded from real portfolio capital, open risk, and IBKR sync.
              </p>
            </div>
            <button
              type="button"
              onClick={toggleShowPaperTrades}
              className="btn-pro-ghost px-3 py-1.5 text-xs"
            >
              {showPaperTrades ? 'Hide Paper Trades' : 'Show Paper Trades'}
            </button>
          </div>

          {showPaperTrades && (
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              {paperActiveTrades.map((trade) => (
                <ActiveTradeCard
                  key={trade.id}
                  trade={trade}
                  baseCurrency={baseCurrency}
                  onRefresh={onRefresh}
                  onEditTrade={onEditTrade}
                  onPartialExit={onPartialExit}
                  onBuyback={onBuyback}
                  onCloseTrade={onCloseTrade}
                  onPreviewChart={onPreviewChart}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {demoActiveTrades.length > 0 && (
        <div className="space-y-3 border-t border-white/[0.08] pt-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-[#D4D4D8]">
                Example / Demonstrative Trades ({demoActiveTrades.length})
              </h2>
              <p className="text-xs text-[#8E8E93]">
                Purely demonstrative reference setups — excluded from portfolio capital, buying power, beta sizing, and correlation guardrails.
              </p>
            </div>
            <button
              type="button"
              onClick={toggleShowExamples}
              className="btn-pro-ghost px-3 py-1.5 text-xs"
            >
              {showExamples ? 'Hide Examples' : 'Show Examples'}
            </button>
          </div>

          {showExamples && (
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              {demoActiveTrades.map((trade) => (
                <ActiveTradeCard
                  key={trade.id}
                  trade={trade}
                  baseCurrency={baseCurrency}
                  onRefresh={onRefresh}
                  onEditTrade={onEditTrade}
                  onPartialExit={onPartialExit}
                  onBuyback={onBuyback}
                  onCloseTrade={onCloseTrade}
                  onPreviewChart={onPreviewChart}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
