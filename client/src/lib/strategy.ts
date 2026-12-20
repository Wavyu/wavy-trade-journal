import type { EtfHolding, PortfolioSummary, ProcessOutcomeCategory, Trade, TradeFormData } from '../types/trading';
import {
  DEFAULT_BASE_MAX_POS_PCT,
  DEFAULT_SWING_POOL_RISK_PCT,
  DEFAULT_TARGET_SIMULTANEOUS_STOCKS,
  MAX_BETA_STOP_LOSS_PCT,
  MAX_STOP_LOSS_PCT,
  MIN_BETA_STOP_LOSS_PCT,
  MIN_STOP_LOSS_PCT,
  POSITION_SIZE_TOLERANCE_PCT,
  calcBetaMaxPositionPct,
  calcBetaStopLossPct,
  calcStopLossPctFromPrices,
  evaluatePositionSizeCap,
} from '../../../shared/positionSizing.js';
import {
  DEFAULT_BENCHMARK_TICKER,
  DEFAULT_MAX_OPEN_RISK_PCT,
  calcBenchmarkComparison,
  calcCostAndTurnoverStats,
  calcHoldingWindowBuckets,
  calcIndependentBreadth,
  calcPortfolioRiskExposure,
  calcSignalScorecard,
  calcZonePredictionAccuracy,
  normalizeBenchmarkTicker,
} from '../../../shared/portfolioAnalytics.js';
import type {
  TpZoneKey,
  TpZonePoint,
  L3ReboundPoint,
  BounceReboundPoint,
  ZonePredictionAccuracyResult,
} from '../../../shared/portfolioAnalytics.js';
import {
  DEFAULT_IBKR_FEE_PLAN,
  IBKR_FEE_PLAN_STORAGE_KEY,
  estimateIbkrCommission,
  normalizeIbkrFeePlan,
  type IbkrFeePlan,
} from '../../../shared/ibkrCommission.js';

export {
  DEFAULT_BASE_MAX_POS_PCT,
  DEFAULT_BENCHMARK_TICKER,
  DEFAULT_IBKR_FEE_PLAN,
  DEFAULT_MAX_OPEN_RISK_PCT,
  DEFAULT_SWING_POOL_RISK_PCT,
  DEFAULT_TARGET_SIMULTANEOUS_STOCKS,
  IBKR_FEE_PLAN_STORAGE_KEY,
  MAX_BETA_STOP_LOSS_PCT,
  MAX_STOP_LOSS_PCT,
  MIN_BETA_STOP_LOSS_PCT,
  MIN_STOP_LOSS_PCT,
  POSITION_SIZE_TOLERANCE_PCT,
  calcBenchmarkComparison,
  calcBetaMaxPositionPct,
  calcBetaStopLossPct,
  calcCostAndTurnoverStats,
  calcHoldingWindowBuckets,
  calcIndependentBreadth,
  calcPortfolioRiskExposure,
  calcSignalScorecard,
  calcStopLossPctFromPrices,
  calcZonePredictionAccuracy,
  estimateIbkrCommission,
  evaluatePositionSizeCap,
  normalizeBenchmarkTicker,
  normalizeIbkrFeePlan,
};

export type {
  IbkrFeePlan,
  TpZoneKey,
  TpZonePoint,
  L3ReboundPoint,
  BounceReboundPoint,
  ZonePredictionAccuracyResult,
};

export const SWING_POOL_RISK_PCT = DEFAULT_SWING_POOL_RISK_PCT;
export const MIN_REVERSAL_BOUNCE_PCT = 5;

export interface GuardrailItem {
  id: string;
  severity: 'error' | 'warning' | 'info' | 'pass';
  label: string;
  detail: string;
}

export interface PlannedTargetGain {
  usd: number;
  pct: number;
  poolPct: number;
}

export interface GuardrailResult {
  items: GuardrailItem[];
  readinessScore: number;
  errorCount: number;
  warningCount: number;
  baseCurrency: string;
  tradeCurrency: string;
  fxRateToBase: number;
  positionSizeBaseUsd: number;
  riskPerTradePct: number;
  targetSimultaneousStocks: number;
  activeRealCount: number;
  remainingSlots: number;
  slotsExceeded: boolean;
  slotTargetPct: number;
  slotTargetUsd: number;
  recommendedPct: number;
  recommendedUsd: number;
  recommendedNativeUsd: number;
  recommendedLimitedBy: 'beta' | 'slot' | 'cash';
  betaMaxPct: number;
  betaMaxUsd: number;
  betaMaxNativeUsd: number;
  betaStopPct: number;
  plannedRiskUsd: number;
  plannedRiskBaseUsd: number;
  plannedRiskPct: number;
  plannedPoolRiskPct: number;
  plannedGainPoc: PlannedTargetGain | null;
  plannedGainSafe: PlannedTargetGain | null;
  plannedGainMax: PlannedTargetGain | null;
  rrToPoc: number | null;
  rrToSafe: number | null;
  rrToMax: number | null;
  computedBouncePct: number | null;
  projectedSwingBeta: number;
  projectedTotalPortfolioBeta: number;
  projectedOpenRiskUsd: number;
  projectedOpenRiskPct: number;
  maxOpenRiskPct: number;
  projectedOpenRiskExceeded: boolean;
}

function getLocalTodayIsoString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function calcDaysHeld(entryDate: string, exitDate?: string | null): number {
  const startIso = String(entryDate || '').trim().slice(0, 10);
  if (!startIso) return 0;
  const start = new Date(`${startIso}T00:00:00Z`).getTime();
  const endStr = (exitDate ? String(exitDate).trim().slice(0, 10) : '') || getLocalTodayIsoString();
  const end = new Date(`${endStr}T00:00:00Z`).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.max(0, Math.round((end - start) / (1000 * 60 * 60 * 24)));
}

export function calcUnrealizedPnl(trade: Trade): { usd: number; pct: number; totalProjectedUsd: number } {
  const remainingCost = trade.remaining_shares * trade.entry_price;
  const currentVal = trade.remaining_shares * trade.current_price;
  const unrealizedUsd = currentVal - remainingCost;
  const pct = trade.entry_price > 0 ? ((trade.current_price - trade.entry_price) / trade.entry_price) * 100 : 0;
  return {
    usd: Number(unrealizedUsd.toFixed(2)),
    pct: Number(pct.toFixed(2)),
    totalProjectedUsd: Number((unrealizedUsd + trade.realized_pnl_usd).toFixed(2)),
  };
}

export function calcPlannedRiskUsd(entryPrice: number, stopLossPrice: number, positionSizeUsd: number): number {
  const floor = Math.max(1, Number.isFinite(positionSizeUsd) && positionSizeUsd > 0 ? positionSizeUsd * 0.01 : 1);
  if (!Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(positionSizeUsd) || positionSizeUsd <= 0) {
    return floor;
  }
  const rawRisk =
    Number.isFinite(stopLossPrice) && stopLossPrice > 0 && entryPrice > stopLossPrice
      ? ((entryPrice - stopLossPrice) / entryPrice) * positionSizeUsd
      : 0;
  return Math.max(floor, rawRisk);
}

export function calcLiveR(trade: Trade): number {
  if (trade.status === 'CLOSED') {
    return Number(trade.r_multiple || 0);
  }
  const unreal = calcUnrealizedPnl(trade);
  const plannedRiskUsd = calcPlannedRiskUsd(
    trade.entry_price,
    trade.stop_loss_price,
    trade.position_size_usd
  );
  return Number((unreal.totalProjectedUsd / plannedRiskUsd).toFixed(2));
}

export function calcBouncePct(
  entryPrice: number,
  localLowPrice: number | null | undefined
): number | null {
  if (
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    localLowPrice === null ||
    localLowPrice === undefined ||
    !Number.isFinite(localLowPrice) ||
    localLowPrice <= 0
  ) {
    return null;
  }
  return Number((((entryPrice - localLowPrice) / localLowPrice) * 100).toFixed(2));
}

export function calcDistancePct(fromPrice: number, toPrice: number | null | undefined): number | null {
  if (!fromPrice || !toPrice || toPrice <= 0) return null;
  return Number((((toPrice - fromPrice) / fromPrice) * 100).toFixed(2));
}

export function calcPlannedR(entry: number, stop: number, target: number | null | undefined): number | null {
  if (!entry || !stop || !target) return null;
  const risk = entry - stop;
  if (risk <= 0) return null;
  return Number(((target - entry) / risk).toFixed(2));
}

export function calcPlannedGain(
  entry: number,
  positionSizeUsd: number,
  target: number | null | undefined,
  swingTargetUsd = 0,
  fxRateToBase = 1
): PlannedTargetGain | null {
  if (!entry || entry <= 0 || !positionSizeUsd || positionSizeUsd <= 0 || !target || target <= 0) {
    return null;
  }
  const fx = Number.isFinite(fxRateToBase) && fxRateToBase > 0 ? fxRateToBase : 1;
  const pct = ((target - entry) / entry) * 100;
  const usd = (pct / 100) * positionSizeUsd;
  const poolPct = swingTargetUsd > 0 ? ((usd * fx) / swingTargetUsd) * 100 : 0;
  return {
    usd: Number(usd.toFixed(2)),
    pct: Number(pct.toFixed(1)),
    poolPct: Number(poolPct.toFixed(2)),
  };
}

export function getCurrencyPrefix(currency = 'USD'): string {
  const code = String(currency || 'USD').trim().toUpperCase() || 'USD';
  if (code === 'USD') return '$';
  if (code === 'EUR') return '€';
  if (code === 'GBP') return '£';
  if (code === 'JPY') return '¥';
  return `${code} `;
}

export function getCurrencyShortLabel(currency = 'USD'): string {
  const code = String(currency || 'USD').trim().toUpperCase() || 'USD';
  if (code === 'USD') return '$';
  if (code === 'EUR') return '€';
  if (code === 'GBP') return '£';
  if (code === 'JPY') return '¥';
  return code;
}

export function toBaseAmount(amount: number, fxRateToBase?: number | null): number {
  const fx = Number(fxRateToBase);
  const mult = Number.isFinite(fx) && fx > 0 ? fx : 1;
  return Number((amount * mult).toFixed(2));
}

export function formatMoney(
  val: number,
  currency = 'USD',
  signed = false,
  decimals = 2
): string {
  const abs = Math.abs(val);
  const prefix = getCurrencyPrefix(currency);
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  if (val < 0) return `-${prefix}${formatted}`;
  if (signed && val > 0) return `+${prefix}${formatted}`;
  return `${prefix}${formatted}`;
}

export function formatPrice(val: number, currency = 'USD'): string {
  return formatMoney(val, currency, false, 2);
}

export function formatUsd(val: number, signed = false, currency = 'USD'): string {
  return formatMoney(val, currency, signed, 2);
}

export function formatPct(val: number, signed = false): string {
  const fixed = Math.abs(val).toFixed(2);
  if (val < 0) return `-${fixed}%`;
  if (signed && val > 0) return `+${fixed}%`;
  return `${fixed}%`;
}

export function formatDateEu(iso: string | null | undefined): string {
  const trimmed = (iso || '').trim();
  if (!trimmed) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (!match) return trimmed;
  return `${match[3]}.${match[2]}.${match[1]}`;
}

export function formatDateTimeEu(iso: string | null | undefined): string {
  const trimmed = (iso || '').trim();
  if (!trimmed) return '—';
  const dt = new Date(trimmed);
  if (!Number.isFinite(dt.getTime())) return trimmed;
  return dt.toLocaleString('de-CH', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function evaluatePreTradeGuardrails(
  form: TradeFormData,
  portfolio: PortfolioSummary | null,
  activeTrades: Trade[],
  editingTradeId?: number | null,
  fallbackStopLossPct?: number
): GuardrailResult {
  const items: GuardrailItem[] = [];
  const baseCurrency = String(
    portfolio?.metrics.baseCurrency || portfolio?.config.base_currency || 'USD'
  ).toUpperCase();
  const tradeCurrency = String(form.currency || baseCurrency).trim().toUpperCase() || baseCurrency;
  const rawFx = Number(form.fx_rate_to_base);
  const fxRateToBase =
    tradeCurrency === baseCurrency ? 1 : Number.isFinite(rawFx) && rawFx > 0 ? rawFx : 1;

  const swingTargetUsd = portfolio?.metrics.swingTargetUsd ?? 27500;
  const swingAvailableUsd = portfolio?.metrics.swingAvailableUsd ?? swingTargetUsd;
  const baseMaxPosPct = portfolio?.config.base_max_pos_pct ?? DEFAULT_BASE_MAX_POS_PCT;
  const riskPerTradePct = Math.max(
    0.25,
    Math.min(
      25,
      Number(portfolio?.config.swing_risk_per_trade_pct ?? DEFAULT_SWING_POOL_RISK_PCT) ||
        DEFAULT_SWING_POOL_RISK_PCT
    )
  );
  const targetSimultaneousStocks = Math.max(
    1,
    Math.min(
      20,
      Math.round(
        Number(portfolio?.config.target_simultaneous_stocks ?? DEFAULT_TARGET_SIMULTANEOUS_STOCKS) ||
          DEFAULT_TARGET_SIMULTANEOUS_STOCKS
      )
    )
  );

  const sizeEvaluation = evaluatePositionSizeCap({
    positionSizeBaseUsd: form.position_size_usd * fxRateToBase,
    swingTargetUsd,
    beta1y: form.beta_1y,
    entryPrice: form.entry_price,
    stopLossPrice: form.stop_loss_price,
    fallbackStopLossPct: fallbackStopLossPct ?? MIN_STOP_LOSS_PCT,
    baseMaxPosPct,
    riskPerTradePct,
  });

  const stopLossCheckPct = sizeEvaluation.stopLossPct;
  const plannedRiskPct = Number(stopLossCheckPct.toFixed(2));
  const betaStopPct = sizeEvaluation.betaStopPct;
  const betaMaxPct = sizeEvaluation.maxAllowedPct;
  const betaMaxUsd = sizeEvaluation.maxAllowedUsd;
  const betaMaxNativeUsd = Number((betaMaxUsd / fxRateToBase).toFixed(0));

  const isSimulated = Boolean(form.is_demo || form.is_paper);
  const otherRealActive = activeTrades.filter((t) => !t.is_demo && !t.is_paper && t.id !== editingTradeId);
  const activeRealCount = otherRealActive.length;
  const otherDeployedUsd = otherRealActive.reduce(
    (sum, t) =>
      sum + Number(t.remaining_shares) * Number(t.entry_price) * (Number(t.fx_rate_to_base) > 0 ? Number(t.fx_rate_to_base) : 1),
    0
  );
  const availablePoolForSlots = isSimulated
    ? swingTargetUsd
    : Math.max(0, swingTargetUsd - otherDeployedUsd);
  const remainingSlots = isSimulated
    ? targetSimultaneousStocks
    : Math.max(0, targetSimultaneousStocks - activeRealCount);
  const slotsExceeded = !isSimulated && activeRealCount >= targetSimultaneousStocks;
  const slotDivisor = Math.max(1, remainingSlots);
  const slotTargetUsd = Number((availablePoolForSlots / slotDivisor).toFixed(0));
  const slotTargetPct =
    swingTargetUsd > 0 ? Number(((slotTargetUsd / swingTargetUsd) * 100).toFixed(1)) : 0;
  const recommendedUsd = Math.max(0, Math.min(slotTargetUsd, betaMaxUsd));
  const recommendedNativeUsd = Math.max(0, Number((recommendedUsd / fxRateToBase).toFixed(0)));
  const recommendedPct =
    swingTargetUsd > 0 ? Number(((recommendedUsd / swingTargetUsd) * 100).toFixed(1)) : 0;
  const recommendedLimitedBy: 'beta' | 'slot' | 'cash' =
    availablePoolForSlots <= 0 ? 'cash' : betaMaxUsd < slotTargetUsd ? 'beta' : 'slot';

  const positionSizeBaseUsd = sizeEvaluation.deployedBaseUsd;
  const plannedRiskUsd =
    form.entry_price > 0 && form.stop_loss_price > 0 && form.position_size_usd > 0
      ? Number(((Math.max(0, form.entry_price - form.stop_loss_price) / form.entry_price) * form.position_size_usd).toFixed(2))
      : form.position_size_usd > 0
      ? Number(((Math.max(0, stopLossCheckPct) / 100) * form.position_size_usd).toFixed(2))
      : 0;
  const plannedRiskBaseUsd = Number((plannedRiskUsd * fxRateToBase).toFixed(2));
  const plannedPoolRiskPct =
    swingTargetUsd > 0 ? Number(((plannedRiskBaseUsd / swingTargetUsd) * 100).toFixed(2)) : 0;

  if (form.is_demo) {
    items.push({
      id: 'demo_mode',
      severity: 'info',
      label: 'Demonstrative Example Trade',
      detail: 'Excluded from portfolio capital, buying power, risk alerts, and analytics.',
    });
  } else if (form.is_paper) {
    items.push({
      id: 'paper_mode',
      severity: 'info',
      label: 'Paper Trade Mode',
      detail: 'Excluded from real portfolio capital, buying power, open risk, and IBKR sync. Technical guardrails stay active so you can test your filters.',
    });
  }

  if (form.entry_price > 0 && form.stop_loss_price > 0 && form.stop_loss_price >= form.entry_price) {
    items.push({
      id: 'stop_loss_inverted',
      severity: editingTradeId ? 'info' : 'error',
      label: editingTradeId
        ? 'Stop-Loss At or Above Entry (Trailing Lock)'
        : 'Invalid Stop-Loss (At or Above Entry)',
      detail: editingTradeId
        ? `Stop ($${form.stop_loss_price}) is at/above entry ($${form.entry_price}), locking in breakeven or profit.`
        : `Stop-loss ($${form.stop_loss_price}) must be strictly below entry price ($${form.entry_price}) on a new long trade.`,
    });
  } else if (stopLossCheckPct > 15) {
    items.push({
      id: 'stop_loss_wide',
      severity: 'warning',
      label: `Wide Stop-Loss (-${Number(stopLossCheckPct.toFixed(1))}% > -15%)`,
      detail: 'Stop exceeds -15% threshold — higher downside risk. Consider smaller position sizing or confirm a lower LTF catch line.',
    });
  }

  // 1. Market Cap >= $600M
  if (form.market_cap_m >= 600) {
    items.push({
      id: 'mcap',
      severity: 'pass',
      label: 'Market Cap ≥ $600M',
      detail: `$${form.market_cap_m.toLocaleString()}M passes TradingView screener minimum.`,
    });
  } else {
    items.push({
      id: 'mcap',
      severity: 'warning',
      label: 'Market Cap Below $600M',
      detail: `$${form.market_cap_m || 0}M is below your $600M screener filter (higher slippage/liquidity risk).`,
    });
  }

  // 2. Beta > 1.1
  if (form.beta_1y > 1.1) {
    items.push({
      id: 'beta',
      severity: 'pass',
      label: '1-Year Beta > 1.1',
      detail: `Beta ${form.beta_1y.toFixed(2)} provides swing volatility. Beta Stop: -${betaStopPct}%. Max size (${riskPerTradePct}% pool risk): ${betaMaxPct}% (${formatMoney(betaMaxUsd, baseCurrency, false, 0)}).`,
    });
  } else {
    items.push({
      id: 'beta',
      severity: 'warning',
      label: '1-Year Beta ≤ 1.1',
      detail: `Beta ${form.beta_1y.toFixed(2)} is sluggish for 3d–6w swing moves.`,
    });
  }

  // 3. Analyst Rating
  if (form.analyst_rating === 'Strong Buy') {
    items.push({
      id: 'analyst',
      severity: 'pass',
      label: 'Analyst Rating: Strong Buy',
      detail: 'Matches screener consensus requirement.',
    });
  } else {
    items.push({
      id: 'analyst',
      severity: 'warning',
      label: `Analyst Rating: ${form.analyst_rating}`,
      detail: 'Strategy screener targets "Strong Buy" analyst consensus.',
    });
  }

  // 4. RSI <= 45 (ideal <= 40)
  if (form.rsi_14 <= 40) {
    items.push({
      id: 'rsi',
      severity: 'pass',
      label: `RSI(14) Oversold (${form.rsi_14})`,
      detail: 'Under 40 ideal oversold swing zone.',
    });
  } else if (form.rsi_14 <= 45) {
    items.push({
      id: 'rsi',
      severity: 'pass',
      label: `RSI(14) Within Filter (${form.rsi_14})`,
      detail: 'At or below 45 screener cap.',
    });
  } else {
    items.push({
      id: 'rsi',
      severity: 'warning',
      label: `RSI(14) Extended (${form.rsi_14} > 45)`,
      detail: 'Entry RSI is above 45 — risk of chasing above demand zone.',
    });
  }

  // 5. Market Structure
  if (form.market_structure === 'BEARISH_ACCUM') {
    items.push({
      id: 'structure',
      severity: 'error',
      label: 'Bearish Accumulation — DO NOT BUY',
      detail: 'Strategy rule #5: Never enter during bearish accumulation.',
    });
  } else if (form.market_structure === 'BULLISH_ACCUM') {
    items.push({
      id: 'structure',
      severity: 'pass',
      label: 'Bullish Accumulation Phase',
      detail: 'Structure supports absorption and reversal.',
    });
  } else {
    items.push({
      id: 'structure',
      severity: 'warning',
      label: 'Neutral Structure',
      detail: 'Confirm bullish accumulation before sizing up.',
    });
  }

  // 6. +5% Reversal Bounce
  const computedBouncePct = calcBouncePct(form.entry_price, form.local_low_price);

  if (!form.bounce_5pct_confirmed) {
    items.push({
      id: 'bounce5',
      severity: 'error',
      label: '+5% Reversal Bounce Unconfirmed',
      detail:
        computedBouncePct !== null
          ? `Entry is ${computedBouncePct}% off local low ($${form.local_low_price}). Wait for +5% reversal confirmation.`
          : 'Confirm price bounced +5% from the bearish local low to prove buyers won.',
    });
  } else if (computedBouncePct !== null && computedBouncePct < MIN_REVERSAL_BOUNCE_PCT) {
    items.push({
      id: 'bounce5',
      severity: 'warning',
      label: `Computed Bounce Only ${computedBouncePct >= 0 ? '+' : ''}${computedBouncePct}%`,
      detail: `Local low ($${form.local_low_price}) to entry ($${form.entry_price}) is under 5%.`,
    });
  } else {
    items.push({
      id: 'bounce5',
      severity: 'pass',
      label: '+5% Reversal Confirmed',
      detail:
        computedBouncePct !== null
          ? `+${computedBouncePct}% bounce from local low ($${form.local_low_price}) confirms bullish shift.`
          : 'Buyer conviction confirmed above trendline.',
    });
  }

  // 7. Entry Line Type
  if (form.entry_line_type === 'SAFE_LINE') {
    items.push({
      id: 'entry_line',
      severity: 'warning',
      label: 'Safe Line Entry — Riskier When Buying',
      detail: 'Remember: "riskier when buying, safer when selling". Price often drops to lower HTF/LTF lines.',
    });
  } else if (form.entry_line_type === 'LTF_ONLY') {
    items.push({
      id: 'entry_line',
      severity: 'warning',
      label: 'LTF-Only Trendline — Lower Conviction',
      detail: 'Quick LTF setups lack full HTF L1-L2-L3 buyer pressure.',
    });
  } else {
    items.push({
      id: 'entry_line',
      severity: 'pass',
      label: form.entry_line_type === 'HTF_LTF_CONFLUENCE' ? 'HTF + LTF Confluence' : 'HTF Min Line',
      detail: 'High-conviction buy zone.',
    });
  }

  // 8. Historical respects >= 3
  if (form.historical_respects_count >= 3) {
    items.push({
      id: 'respects',
      severity: 'pass',
      label: `${form.historical_respects_count} Past Setups Validated`,
      detail: 'Chart reliably respects L1-L2-L3 trendlines (3+ historical setups).',
    });
  } else {
    items.push({
      id: 'respects',
      severity: 'warning',
      label: `Only ${form.historical_respects_count} Historical Respects`,
      detail: 'Strategy recommends verifying 3+ past trendline setups on this ticker.',
    });
  }

  // 9. VRVP POC & 3-EMA checks
  if (!form.below_vrvp_poc || !form.below_3ema) {
    items.push({
      id: 'indicators',
      severity: 'warning',
      label: 'Check VRVP POC & 3-EMA Position',
      detail: `Make sure price enters below VRVP POC (${form.below_vrvp_poc ? 'OK' : 'No'}) and below {10}/{21}/{50} EMAs (${form.below_3ema ? 'OK' : 'No'}).`,
    });
  } else {
    items.push({
      id: 'indicators',
      severity: 'pass',
      label: 'Below VRVP POC & 3-EMAs',
      detail: 'Price has room to magnetize upward toward POC & EMAs.',
    });
  }

  // 10. DD Score (Option A: >= 6 Long-Term Holdable, < 6 Momentum only)
  if (form.dd_score >= 6) {
    items.push({
      id: 'dd',
      severity: 'pass',
      label: `DD Score ${form.dd_score}/10 — Long-Term Holdable`,
      detail: 'Fundamentals (≥ 6) support holding confidently through swings.',
    });
  } else {
    items.push({
      id: 'dd',
      severity: 'info',
      label: `DD Score ${form.dd_score}/10 — Momentum Play Only`,
      detail: 'Fundamentals < 6: price action can work, but do NOT hold long-term — exit fast on reversal signs.',
    });
  }

  // 11. Position sizing vs Beta cap & Swing Pool (converted to baseCurrency via fxRateToBase)
  const swingTargetPctLabel = portfolio?.config.swing_target_pct ?? 55;
  const posPctOfSwing = sizeEvaluation.pctOfSwingPool;
  const posBaseFormatted = formatMoney(positionSizeBaseUsd, baseCurrency, false, 0);
  const betaMaxFormatted = formatMoney(betaMaxUsd, baseCurrency, false, 0);
  const recFormatted = formatMoney(recommendedUsd, baseCurrency, false, 0);
  if (sizeEvaluation.isOversized) {
    items.push({
      id: 'sizing',
      severity: 'warning',
      label: `Oversized for Beta ${form.beta_1y.toFixed(2)}`,
      detail: `${posBaseFormatted} (${posPctOfSwing.toFixed(1)}% of swing pool, ${plannedPoolRiskPct}% pool risk) exceeds ${riskPerTradePct}% risk Beta cap ${betaMaxPct}% (${betaMaxFormatted}). Target for ${targetSimultaneousStocks} stocks: ${recFormatted}.`,
    });
  } else {
    items.push({
      id: 'sizing',
      severity: 'pass',
      label: `Beta-Adjusted Size OK (${posPctOfSwing.toFixed(1)}%)`,
      detail: `Within ${betaMaxPct}% (${betaMaxFormatted}) cap for Beta ${form.beta_1y.toFixed(2)} (${plannedPoolRiskPct}% of ${riskPerTradePct}% pool risk limit). ${targetSimultaneousStocks}-stock target: ${recFormatted}.`,
    });
  }

  if (slotsExceeded) {
    items.push({
      id: 'simultaneous_slots',
      severity: 'warning',
      label: `Target Simultaneous Stocks Reached (${activeRealCount}/${targetSimultaneousStocks})`,
      detail: `You already hold ${activeRealCount} active swing position(s), at or above your ${targetSimultaneousStocks}-stock target.`,
    });
  }

  const effectiveAvailableCash = editingTradeId ? availablePoolForSlots : swingAvailableUsd;
  if (!isSimulated && positionSizeBaseUsd > effectiveAvailableCash + 0.01) {
    items.push({
      id: 'buying_power',
      severity: 'error',
      label: `Exceeds ${swingTargetPctLabel}% Swing Pool Available Cash`,
      detail: `Needs ${posBaseFormatted}, only ${formatMoney(Math.round(effectiveAvailableCash), baseCurrency, false, 0)} available in ${swingTargetPctLabel}% swing pool.`,
    });
  }

  // Combined portfolio open stop risk & weighted swing beta projection
  const projectedTrades = isSimulated
    ? otherRealActive
    : [
        ...otherRealActive,
        ...(form.position_size_usd > 0 && form.entry_price > 0
          ? [
              {
                status: 'OPEN' as const,
                is_demo: false,
                is_paper: false,
                remaining_shares: form.position_size_usd / form.entry_price,
                entry_price: form.entry_price,
                stop_loss_price: form.stop_loss_price,
                beta_1y: form.beta_1y,
                fx_rate_to_base: fxRateToBase,
              },
            ]
          : []),
      ];

  const projectedRisk = calcPortfolioRiskExposure({
    activeTrades: projectedTrades,
    swingTargetUsd,
    totalCapital: portfolio?.metrics.totalCapital ?? swingTargetUsd,
    etfActualUsd: portfolio?.metrics.etfActualUsd ?? 0,
    maxOpenRiskPct: portfolio?.config.max_open_risk_pct ?? DEFAULT_MAX_OPEN_RISK_PCT,
  });

  if (!isSimulated && projectedRisk.openRiskExceeded) {
    items.push({
      id: 'portfolio_open_risk',
      severity: 'warning',
      label: `Combined Open Stop Risk High (${projectedRisk.totalOpenRiskPct}% > ${projectedRisk.maxOpenRiskPct}%)`,
      detail: `If all open stops hit together, combined loss is ${formatMoney(projectedRisk.totalOpenRiskUsd, baseCurrency, false, 0)} (${projectedRisk.totalOpenRiskPct}% of swing pool). Projected Swing Beta: ${projectedRisk.weightedSwingBeta.toFixed(2)}x.`,
    });
  } else {
    items.push({
      id: 'portfolio_open_risk',
      severity: 'pass',
      label: `Combined Open Stop Risk OK (${projectedRisk.totalOpenRiskPct}% / ${projectedRisk.maxOpenRiskPct}%)`,
      detail: `Total open risk at stops: ${formatMoney(projectedRisk.totalOpenRiskUsd, baseCurrency, false, 0)}. Projected Swing Beta: ${projectedRisk.weightedSwingBeta.toFixed(2)}x (Portfolio Beta: ${projectedRisk.totalPortfolioBeta.toFixed(2)}x).`,
    });
  }

  // 12. Correlation Check (case-insensitive, ignoring generic placeholders)
  const PLACEHOLDER_SECTORS = new Set(['general', 'uncategorized', 'unassigned']);
  const formSectorLower = form.sector.trim().toLowerCase();
  const others = activeTrades.filter((t) => t.id !== editingTradeId && !t.is_demo && !t.is_paper);
  const sectorMatches = others.filter(
    (t) =>
      formSectorLower &&
      !PLACEHOLDER_SECTORS.has(formSectorLower) &&
      t.sector.trim().toLowerCase() === formSectorLower
  );
  const groupMatches = others.filter(
    (t) =>
      form.correlation_group.trim() &&
      t.correlation_group.trim().toLowerCase() === form.correlation_group.trim().toLowerCase()
  );
  if (sectorMatches.length > 0 || groupMatches.length > 0) {
    const tickers = Array.from(new Set([...sectorMatches, ...groupMatches].map((t) => t.ticker)));
    items.push({
      id: 'correlation',
      severity: 'warning',
      label: 'Correlation Guardrail Triggered',
      detail: `Already holding correlated open position(s): ${tickers.join(', ')}. Avoid stacked sector risk.`,
    });
  } else {
    items.push({
      id: 'correlation',
      severity: 'pass',
      label: 'No Open Correlation Conflict',
      detail: 'Diversified relative to active swing positions.',
    });
  }

  const errorCount = items.filter((i) => i.severity === 'error').length;
  const warningCount = items.filter((i) => i.severity === 'warning').length;
  const passCount = items.filter((i) => i.severity === 'pass').length;
  const totalScored = Math.max(1, passCount + warningCount + errorCount);
  const rawScore = ((passCount * 1.0 + warningCount * 0.4) / totalScored) * 100;
  const readinessScore = Math.max(0, Math.min(100, Math.round(rawScore - errorCount * 10)));

  return {
    items,
    readinessScore,
    errorCount,
    warningCount,
    baseCurrency,
    tradeCurrency,
    fxRateToBase,
    positionSizeBaseUsd,
    riskPerTradePct,
    targetSimultaneousStocks,
    activeRealCount,
    remainingSlots,
    slotsExceeded,
    slotTargetPct,
    slotTargetUsd,
    recommendedPct,
    recommendedUsd,
    recommendedNativeUsd,
    recommendedLimitedBy,
    betaMaxPct,
    betaMaxUsd,
    betaMaxNativeUsd,
    betaStopPct,
    plannedRiskUsd,
    plannedRiskBaseUsd,
    plannedRiskPct,
    plannedPoolRiskPct,
    plannedGainPoc: calcPlannedGain(form.entry_price, form.position_size_usd, form.vrvp_poc_price, swingTargetUsd, fxRateToBase),
    plannedGainSafe: calcPlannedGain(form.entry_price, form.position_size_usd, form.tp_safe_price, swingTargetUsd, fxRateToBase),
    plannedGainMax: calcPlannedGain(form.entry_price, form.position_size_usd, form.tp_max_price, swingTargetUsd, fxRateToBase),
    rrToPoc: calcPlannedR(form.entry_price, form.stop_loss_price, form.vrvp_poc_price),
    rrToSafe: calcPlannedR(form.entry_price, form.stop_loss_price, form.tp_safe_price),
    rrToMax: calcPlannedR(form.entry_price, form.stop_loss_price, form.tp_max_price),
    computedBouncePct,
    projectedSwingBeta: projectedRisk.weightedSwingBeta,
    projectedTotalPortfolioBeta: projectedRisk.totalPortfolioBeta,
    projectedOpenRiskUsd: projectedRisk.totalOpenRiskUsd,
    projectedOpenRiskPct: projectedRisk.totalOpenRiskPct,
    maxOpenRiskPct: projectedRisk.maxOpenRiskPct,
    projectedOpenRiskExceeded: projectedRisk.openRiskExceeded,
  };
}

export const SWING_STOCK_SLICE_COLORS = [
  '#30D158',
  '#38BDF8',
  '#2DD4BF',
  '#A78BFA',
  '#FBBF24',
  '#34D399',
  '#60A5FA',
  '#FB7185',
  '#84CC16',
  '#22D3EE',
] as const;

export const ETF_SLICE_COLORS = [
  '#E4E4E7',
  '#94A3B8',
  '#CBD5E1',
  '#64748B',
  '#BAE6FD',
  '#71717A',
  '#D4D4D8',
  '#A1A1AA',
] as const;

export interface KellyAllocationSlice {
  key: string;
  name: string;
  value: number;
  color: string;
  kind: 'swing_group' | 'swing_stock' | 'etf' | 'etf_holding' | 'cash';
  companyName?: string;
  sector?: string;
  positionCount?: number;
  swingSharePct?: number;
  etfSharePct?: number;
}

const ALLOCATION_PLACEHOLDER_SECTORS = new Set(['general', 'uncategorized', 'unassigned']);

/**
 * Aggregates active real swing positions by ticker (in base currency)
 * so the Kelly allocation donut can subdivide Active Swings into individual stocks.
 */
export function buildActiveSwingStockSlices(
  trades: Trade[],
  options: { includeDemo?: boolean; includePaper?: boolean } = {}
): KellyAllocationSlice[] {
  const includeDemo = Boolean(options.includeDemo);
  const includePaper = Boolean(options.includePaper);
  const grouped = new Map<
    string,
    {
      ticker: string;
      value: number;
      companyName: string;
      sector: string;
      positionCount: number;
    }
  >();

  for (const t of trades) {
    if (
      (t.status !== 'OPEN' && t.status !== 'PARTIAL') ||
      (!includeDemo && t.is_demo) ||
      (!includePaper && t.is_paper)
    ) {
      continue;
    }
    const fx = Number(t.fx_rate_to_base) > 0 ? Number(t.fx_rate_to_base) : 1;
    const deployedBase = Math.max(0, Number(t.remaining_shares) * Number(t.entry_price) * fx);
    if (!(deployedBase > 0)) continue;

    const ticker = (t.ticker || '').trim().toUpperCase() || `TRADE-${t.id}`;
    const sectorRaw = (t.sector || '').trim();
    const sector =
      sectorRaw && !ALLOCATION_PLACEHOLDER_SECTORS.has(sectorRaw.toLowerCase()) ? sectorRaw : '';
    const companyName = (t.company_name || '').trim();

    const existing = grouped.get(ticker);
    if (existing) {
      existing.value += deployedBase;
      existing.positionCount += 1;
      if (!existing.companyName && companyName) existing.companyName = companyName;
      if (!existing.sector && sector) existing.sector = sector;
    } else {
      grouped.set(ticker, {
        ticker,
        value: deployedBase,
        companyName,
        sector,
        positionCount: 1,
      });
    }
  }

  const rows = Array.from(grouped.values())
    .map((r) => ({ ...r, value: Number(r.value.toFixed(2)) }))
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value || a.ticker.localeCompare(b.ticker));

  const totalSwings = rows.reduce((sum, r) => sum + r.value, 0);

  return rows.map((r, idx) => ({
    key: `swing-${r.ticker}`,
    name: r.ticker,
    value: r.value,
    color: SWING_STOCK_SLICE_COLORS[idx % SWING_STOCK_SLICE_COLORS.length],
    kind: 'swing_stock' as const,
    companyName: r.companyName || undefined,
    sector: r.sector || undefined,
    positionCount: r.positionCount,
    swingSharePct: totalSwings > 0 ? Number(((r.value / totalSwings) * 100).toFixed(1)) : 0,
  }));
}

/**
 * Aggregates Core ETF holdings by ticker (in base currency)
 * so the Kelly allocation donut can subdivide Core ETFs into individual ETFs.
 */
export function buildCoreEtfSlices(etfs: EtfHolding[]): KellyAllocationSlice[] {
  const grouped = new Map<
    string,
    {
      ticker: string;
      name: string;
      value: number;
    }
  >();

  for (const e of etfs) {
    const fx = Number(e.fx_rate_to_base) > 0 ? Number(e.fx_rate_to_base) : 1;
    const rawBase =
      e.value_base !== undefined && e.value_base !== null
        ? Number(e.value_base)
        : Number(e.value_usd) * fx;
    const valueBase = Math.max(0, Number.isFinite(rawBase) ? rawBase : 0);
    if (!(valueBase > 0)) continue;

    const ticker = (e.ticker || '').trim().toUpperCase() || `ETF-${e.id}`;
    const name = (e.name || '').trim();
    const existing = grouped.get(ticker);
    if (existing) {
      existing.value += valueBase;
      if (!existing.name && name) existing.name = name;
    } else {
      grouped.set(ticker, { ticker, name, value: valueBase });
    }
  }

  const rows = Array.from(grouped.values())
    .map((r) => ({ ...r, value: Number(r.value.toFixed(2)) }))
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value || a.ticker.localeCompare(b.ticker));

  const totalEtfs = rows.reduce((sum, r) => sum + r.value, 0);

  return rows.map((r, idx) => ({
    key: `etf-${r.ticker}`,
    name: r.ticker,
    value: r.value,
    color: ETF_SLICE_COLORS[idx % ETF_SLICE_COLORS.length],
    kind: 'etf_holding' as const,
    companyName: r.name || undefined,
    etfSharePct: totalEtfs > 0 ? Number(((r.value / totalEtfs) * 100).toFixed(1)) : 0,
  }));
}

/**
 * Builds the Kelly allocation pie slices, optionally subdividing Active Swings
 * and/or Core ETFs into individual holdings while keeping Cash / Reserve intact.
 */
export function buildKellyAllocationData(
  metrics: PortfolioSummary['metrics'] | null | undefined,
  stockSlices: KellyAllocationSlice[],
  splitSwings: boolean,
  etfSlices: KellyAllocationSlice[] = [],
  splitEtfs = false
): KellyAllocationSlice[] {
  if (!metrics) return [];
  const swingPart: KellyAllocationSlice[] =
    splitSwings && stockSlices.length > 0
      ? stockSlices
      : [
          {
            key: 'active-swings',
            name: 'Active Swings',
            value: Math.max(0, metrics.swingDeployedUsd),
            color: '#30D158',
            kind: 'swing_group',
          },
        ];

  const etfPart: KellyAllocationSlice[] =
    splitEtfs && etfSlices.length > 0
      ? etfSlices
      : [
          {
            key: 'core-etfs',
            name: 'Core ETFs',
            value: Math.max(0, metrics.etfActualUsd),
            color: '#A1A1AA',
            kind: 'etf',
          },
        ];

  const cashSlice: KellyAllocationSlice = {
    key: 'cash-reserve',
    name: 'Cash / Reserve',
    value: Math.max(0, metrics.cashActualUsd),
    color: '#52525B',
    kind: 'cash',
  };

  return [...swingPart, ...etfPart, cashSlice];
}

/**
 * Computes the exact Recharts clockwise startAngle and endAngle for any slice in a base Pie
 * (mirroring Recharts Pie.getComposedData) so outer breakdown rings align 1:1 with inner slices.
 */
export function calcBaseSliceArc(
  slices: ReadonlyArray<{ value: number }>,
  targetIndex: number,
  paddingAngle = 2,
  startAngle = 90
): { startAngle: number; endAngle: number } {
  const target = slices[targetIndex];
  if (!target || !(target.value > 0)) {
    return { startAngle, endAngle: startAngle };
  }
  const sum = slices.reduce((acc, s) => acc + (Number.isFinite(s.value) ? Math.max(0, s.value) : 0), 0);
  if (!(sum > 0)) {
    return { startAngle, endAngle: startAngle };
  }
  const nonZeroCount = slices.filter((s) => s.value !== 0).length;
  const realTotalAngle = Math.max(0, 360 - nonZeroCount * paddingAngle);

  let prevEnd = startAngle;
  for (let i = 0; i < slices.length; i += 1) {
    const val = Math.max(0, slices[i].value);
    const pct = val / sum;
    const sStart = i > 0 ? prevEnd - paddingAngle * (val !== 0 ? 1 : 0) : startAngle;
    const sEnd = sStart - pct * realTotalAngle;
    if (i === targetIndex) {
      return {
        startAngle: Number(sStart.toFixed(4)),
        endAngle: Number(sEnd.toFixed(4)),
      };
    }
    prevEnd = sEnd;
  }

  return { startAngle, endAngle: startAngle };
}

/**
 * Computes the exact Recharts endAngle for the Active Swings wedge (index 0)
 * so an outer developing stock-breakdown ring aligns 1:1 with the Swing Pool arc.
 */
export function calcSwingArcEndAngle(
  swingValue: number,
  totalValue: number,
  nonZeroBaseSlices: number,
  paddingAngle = 2,
  startAngle = 90
): number {
  if (!(swingValue > 0) || !(totalValue > 0)) return startAngle;
  const fraction = Math.min(1, Math.max(0, swingValue / totalValue));
  const realTotalAngle = Math.max(0, 360 - Math.max(0, nonZeroBaseSlices) * paddingAngle);
  return Number((startAngle - fraction * realTotalAngle).toFixed(4));
}

export function addTradingDays(isoDate: string, tradingDays = 10): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!match) return '';
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(dt.getTime())) return '';
  let remaining = Math.max(0, Math.round(tradingDays));
  while (remaining > 0) {
    dt.setUTCDate(dt.getUTCDate() + 1);
    const day = dt.getUTCDay();
    if (day !== 0 && day !== 6) remaining -= 1;
  }
  return dt.toISOString().slice(0, 10);
}

export function classifyProcessOutcome(trade: Pick<Trade, 'plan_followed' | 'realized_pnl_usd'>): ProcessOutcomeCategory {
  if (trade.plan_followed === null || trade.plan_followed === undefined) return 'UNREVIEWED';
  const isWin = Number(trade.realized_pnl_usd) >= 0;
  if (trade.plan_followed) {
    return isWin ? 'DISCIPLINED_WIN' : 'DISCIPLINED_LOSS';
  }
  return isWin ? 'LUCKY_WIN' : 'UNFORCED_ERROR';
}

export interface ProcessOutcomeSummary {
  total: number;
  reviewed: number;
  unreviewed: number;
  followedCount: number;
  brokeCount: number;
  processScorePct: number | null;
  disciplinedWins: number;
  disciplinedLosses: number;
  luckyWins: number;
  unforcedErrors: number;
  avgRFollowed: number | null;
  avgRBroke: number | null;
}

export function summarizeProcessOutcomes(trades: Trade[]): ProcessOutcomeSummary {
  let disciplinedWins = 0;
  let disciplinedLosses = 0;
  let luckyWins = 0;
  let unforcedErrors = 0;
  let unreviewed = 0;
  let followedRSum = 0;
  let brokeRSum = 0;

  for (const t of trades) {
    const cat = classifyProcessOutcome(t);
    const r = Number(t.r_multiple) || 0;
    if (cat === 'DISCIPLINED_WIN') {
      disciplinedWins += 1;
      followedRSum += r;
    } else if (cat === 'DISCIPLINED_LOSS') {
      disciplinedLosses += 1;
      followedRSum += r;
    } else if (cat === 'LUCKY_WIN') {
      luckyWins += 1;
      brokeRSum += r;
    } else if (cat === 'UNFORCED_ERROR') {
      unforcedErrors += 1;
      brokeRSum += r;
    } else {
      unreviewed += 1;
    }
  }

  const followedCount = disciplinedWins + disciplinedLosses;
  const brokeCount = luckyWins + unforcedErrors;
  const reviewed = followedCount + brokeCount;

  return {
    total: trades.length,
    reviewed,
    unreviewed,
    followedCount,
    brokeCount,
    processScorePct: reviewed > 0 ? Math.round((followedCount / reviewed) * 100) : null,
    disciplinedWins,
    disciplinedLosses,
    luckyWins,
    unforcedErrors,
    avgRFollowed: followedCount > 0 ? Number((followedRSum / followedCount).toFixed(2)) : null,
    avgRBroke: brokeCount > 0 ? Number((brokeRSum / brokeCount).toFixed(2)) : null,
  };
}
