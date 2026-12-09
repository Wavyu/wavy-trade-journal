import type { PortfolioSummary, Trade, TradeFormData } from '../types/trading';

export interface GuardrailItem {
  id: string;
  severity: 'error' | 'warning' | 'info' | 'pass';
  label: string;
  detail: string;
}

export interface GuardrailResult {
  items: GuardrailItem[];
  readinessScore: number;
  errorCount: number;
  warningCount: number;
  betaMaxPct: number;
  betaMaxUsd: number;
  plannedRiskUsd: number;
  plannedRiskPct: number;
  rrToPoc: number | null;
  rrToSafe: number | null;
  rrToMax: number | null;
  computedBouncePct: number | null;
}

export function calcBetaMaxPositionPct(beta: number, baseMaxPct = 20): number {
  const b = Number(beta) || 1;
  const base = Number(baseMaxPct) || 20;
  if (b <= 1.1) return Math.min(25, Math.max(5, base));
  const scaled = base * (1.1 / b);
  return Math.max(5, Math.min(25, Number(scaled.toFixed(1))));
}

export function calcDaysHeld(entryDate: string, exitDate?: string | null): number {
  if (!entryDate) return 0;
  const start = new Date(`${entryDate}T00:00:00Z`).getTime();
  const endStr = exitDate || new Date().toISOString().slice(0, 10);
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

export function formatUsd(val: number, signed = false): string {
  const abs = Math.abs(val);
  const formatted = abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (val < 0) return `-$${formatted}`;
  if (signed && val > 0) return `+$${formatted}`;
  return `$${formatted}`;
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
  editingTradeId?: number | null
): GuardrailResult {
  const items: GuardrailItem[] = [];
  const swingTargetUsd = portfolio?.metrics.swingTargetUsd ?? 27500;
  const swingAvailableUsd = portfolio?.metrics.swingAvailableUsd ?? swingTargetUsd;
  const baseMaxPosPct = portfolio?.config.base_max_pos_pct ?? 20;

  const betaMaxPct = calcBetaMaxPositionPct(form.beta_1y, baseMaxPosPct);
  const betaMaxUsd = Number(((swingTargetUsd * betaMaxPct) / 100).toFixed(0));

  if (form.is_demo) {
    items.push({
      id: 'demo_mode',
      severity: 'info',
      label: 'Demonstrative Example Trade',
      detail: 'Excluded from portfolio capital, buying power, risk alerts, and analytics.',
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
      detail: `Beta ${form.beta_1y.toFixed(2)} provides swing volatility. Max recommended size: ${betaMaxPct}% ($${betaMaxUsd.toLocaleString()}).`,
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
  const computedBouncePct =
    form.local_low_price && form.local_low_price > 0 && form.entry_price > 0
      ? Number((((form.entry_price - form.local_low_price) / form.local_low_price) * 100).toFixed(2))
      : null;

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
  } else if (computedBouncePct !== null && computedBouncePct < 5) {
    items.push({
      id: 'bounce5',
      severity: 'warning',
      label: `Computed Bounce Only +${computedBouncePct}%`,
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
      label: 'Red Safe Line Entry — Riskier When Buying',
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
      label: form.entry_line_type === 'HTF_LTF_CONFLUENCE' ? 'HTF + LTF Green Confluence' : 'HTF Yellow Min Line',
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

  // 11. Position sizing vs Beta cap & Swing Pool
  const posPctOfSwing = swingTargetUsd > 0 ? (form.position_size_usd / swingTargetUsd) * 100 : 0;
  if (form.position_size_usd > betaMaxUsd * 1.01) {
    items.push({
      id: 'sizing',
      severity: 'warning',
      label: `Oversized for Beta ${form.beta_1y.toFixed(2)}`,
      detail: `$${form.position_size_usd.toLocaleString()} (${posPctOfSwing.toFixed(1)}% of swing pool) exceeds Beta cap ${betaMaxPct}% ($${betaMaxUsd.toLocaleString()}).`,
    });
  } else {
    items.push({
      id: 'sizing',
      severity: 'pass',
      label: `Beta-Adjusted Size OK (${posPctOfSwing.toFixed(1)}%)`,
      detail: `Within ${betaMaxPct}% ($${betaMaxUsd.toLocaleString()}) cap for Beta ${form.beta_1y.toFixed(2)}.`,
    });
  }

  if (!editingTradeId && !form.is_demo && form.position_size_usd > swingAvailableUsd) {
    items.push({
      id: 'buying_power',
      severity: 'error',
      label: 'Exceeds 55% Swing Pool Available Cash',
      detail: `Needs $${form.position_size_usd.toLocaleString()}, only $${swingAvailableUsd.toLocaleString()} available in 55% swing pool.`,
    });
  }

  // 12. Correlation Check
  const others = activeTrades.filter((t) => t.id !== editingTradeId && !t.is_demo);
  const sectorMatches = others.filter(
    (t) => form.sector.trim() && t.sector.trim().toLowerCase() === form.sector.trim().toLowerCase()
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

  const plannedRiskPct =
    form.entry_price > 0 && form.stop_loss_price > 0
      ? Number((((form.entry_price - form.stop_loss_price) / form.entry_price) * 100).toFixed(2))
      : 5;
  const plannedRiskUsd =
    form.entry_price > 0 && form.position_size_usd > 0
      ? Number(((Math.max(0, form.entry_price - form.stop_loss_price) / form.entry_price) * form.position_size_usd).toFixed(2))
      : 0;

  return {
    items,
    readinessScore,
    errorCount,
    warningCount,
    betaMaxPct,
    betaMaxUsd,
    plannedRiskUsd,
    plannedRiskPct,
    rrToPoc: calcPlannedR(form.entry_price, form.stop_loss_price, form.vrvp_poc_price),
    rrToSafe: calcPlannedR(form.entry_price, form.stop_loss_price, form.tp_safe_price),
    rrToMax: calcPlannedR(form.entry_price, form.stop_loss_price, form.tp_max_price),
    computedBouncePct,
  };
}
