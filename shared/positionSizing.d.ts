export declare const DEFAULT_SWING_POOL_RISK_PCT: number;
export declare const DEFAULT_TARGET_SIMULTANEOUS_STOCKS: number;
export declare const MIN_STOP_LOSS_PCT: number;
export declare const MAX_STOP_LOSS_PCT: number;
export declare const MIN_BETA_STOP_LOSS_PCT: number;
export declare const MAX_BETA_STOP_LOSS_PCT: number;
export declare const DEFAULT_BASE_MAX_POS_PCT: number;
export declare const POSITION_SIZE_TOLERANCE_PCT: number;

export declare function calcStopLossPctFromPrices(
  entryPrice: number,
  stopLossPrice: number,
  fallbackStopLossPct?: number
): number;

export declare function calcBetaStopLossPct(beta: number): number;

export declare function calcBetaMaxPositionPct(
  beta: number,
  stopLossPct?: number,
  baseMaxPct?: number,
  riskPerTradePct?: number
): number;

export interface PositionSizeCapInput {
  positionSizeBaseUsd: number;
  swingTargetUsd: number;
  beta1y: number;
  entryPrice: number;
  stopLossPrice: number;
  fallbackStopLossPct?: number;
  baseMaxPosPct?: number;
  riskPerTradePct?: number;
}

export interface PositionSizeCapEvaluation {
  deployedBaseUsd: number;
  stopLossPct: number;
  betaStopPct: number;
  maxAllowedPct: number;
  maxAllowedUsd: number;
  pctOfSwingPool: number;
  pctOfSwingPoolRounded: number;
  tolerancePct: number;
  isOversized: boolean;
}

export declare function evaluatePositionSizeCap(
  input: PositionSizeCapInput
): PositionSizeCapEvaluation;
