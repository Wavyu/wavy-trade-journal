export const DEFAULT_SWING_POOL_RISK_PCT = 3;
export const DEFAULT_TARGET_SIMULTANEOUS_STOCKS = 4;
export const MIN_STOP_LOSS_PCT = 5;
export const MAX_STOP_LOSS_PCT = 20;
export const MIN_BETA_STOP_LOSS_PCT = 8;
export const MAX_BETA_STOP_LOSS_PCT = 20;
export const DEFAULT_BASE_MAX_POS_PCT = 60;
export const POSITION_SIZE_TOLERANCE_PCT = 0.1;

export function calcStopLossPctFromPrices(
  entryPrice,
  stopLossPrice,
  fallbackStopLossPct = MIN_STOP_LOSS_PCT
) {
  const entry = Number(entryPrice);
  const stop = Number(stopLossPrice);
  if (Number.isFinite(entry) && entry > 0 && Number.isFinite(stop) && stop > 0) {
    return ((entry - stop) / entry) * 100;
  }
  const fallback = Number(fallbackStopLossPct);
  return Number.isFinite(fallback) ? fallback : MIN_STOP_LOSS_PCT;
}

export function calcBetaStopLossPct(beta) {
  const b = Number(beta) || 1.1;
  if (b <= 1.1) return MIN_BETA_STOP_LOSS_PCT;
  const raw = MIN_BETA_STOP_LOSS_PCT * (b / 1.1);
  const snapped = Math.round(raw * 2) / 2;
  return Math.min(MAX_BETA_STOP_LOSS_PCT, Math.max(MIN_BETA_STOP_LOSS_PCT, snapped));
}

export function calcBetaMaxPositionPct(
  beta,
  stopLossPct,
  baseMaxPct = DEFAULT_BASE_MAX_POS_PCT,
  riskPerTradePct = DEFAULT_SWING_POOL_RISK_PCT
) {
  const betaStopPct = calcBetaStopLossPct(beta);
  const parsedStop = Number(stopLossPct);
  const effectiveStopPct =
    stopLossPct !== undefined && stopLossPct !== null && Number.isFinite(parsedStop) && parsedStop > 0
      ? Math.max(betaStopPct, parsedStop)
      : betaStopPct;
  const cap = Math.max(5, Math.min(100, Number(baseMaxPct) || DEFAULT_BASE_MAX_POS_PCT));
  const riskPct = Math.max(0.25, Math.min(25, Number(riskPerTradePct) || DEFAULT_SWING_POOL_RISK_PCT));
  const scaled = (riskPct / effectiveStopPct) * 100;
  return Math.max(5, Math.min(cap, Number(scaled.toFixed(1))));
}

/**
 * Single source of truth for Pre-trade and Portfolio oversized-position checks.
 */
export function evaluatePositionSizeCap({
  positionSizeBaseUsd,
  swingTargetUsd,
  beta1y,
  entryPrice,
  stopLossPrice,
  fallbackStopLossPct = MIN_STOP_LOSS_PCT,
  baseMaxPosPct = DEFAULT_BASE_MAX_POS_PCT,
  riskPerTradePct = DEFAULT_SWING_POOL_RISK_PCT,
}) {
  const rawBaseUsd = Number(positionSizeBaseUsd);
  const deployedBaseUsd = Number((Number.isFinite(rawBaseUsd) ? rawBaseUsd : 0).toFixed(2));
  const parsedPool = Number(swingTargetUsd);
  const poolUsd = Number.isFinite(parsedPool) && parsedPool > 0 ? parsedPool : 0;

  const stopLossPct = calcStopLossPctFromPrices(entryPrice, stopLossPrice, fallbackStopLossPct);
  const betaStopPct = calcBetaStopLossPct(beta1y);
  const maxAllowedPct = calcBetaMaxPositionPct(
    beta1y,
    stopLossPct,
    baseMaxPosPct,
    riskPerTradePct
  );
  const maxAllowedUsd = Number(((poolUsd * maxAllowedPct) / 100).toFixed(0));
  const pctOfSwingPool = poolUsd > 0 ? (deployedBaseUsd / poolUsd) * 100 : 0;
  const isOversized = pctOfSwingPool > maxAllowedPct + POSITION_SIZE_TOLERANCE_PCT;

  return {
    deployedBaseUsd,
    stopLossPct,
    betaStopPct,
    maxAllowedPct,
    maxAllowedUsd,
    pctOfSwingPool,
    pctOfSwingPoolRounded: Number(pctOfSwingPool.toFixed(2)),
    tolerancePct: POSITION_SIZE_TOLERANCE_PCT,
    isOversized,
  };
}
