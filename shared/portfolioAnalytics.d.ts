export declare const DEFAULT_BENCHMARK_TICKER: string;
export declare const DEFAULT_MAX_OPEN_RISK_PCT: number;
export declare const MIN_RELIABLE_SAMPLE_SIZE: number;
export declare const PLACEHOLDER_SECTORS: Set<string>;

export declare function normalizeBenchmarkTicker(raw: string | null | undefined, fallback?: string): string;

export interface RiskExposureTradeInput {
  status?: string;
  is_demo?: boolean | number;
  remaining_shares: number;
  entry_price: number;
  stop_loss_price: number;
  beta_1y: number;
  fx_rate_to_base?: number | null;
}

export interface PortfolioRiskExposureResult {
  swingDeployedBase: number;
  weightedSwingBeta: number;
  totalPortfolioBeta: number;
  totalOpenRiskUsd: number;
  totalOpenRiskPct: number;
  maxOpenRiskPct: number;
  openRiskExceeded: boolean;
}

export declare function calcPortfolioRiskExposure(input: {
  activeTrades: RiskExposureTradeInput[];
  swingTargetUsd: number;
  totalCapital: number;
  etfActualUsd: number;
  maxOpenRiskPct?: number;
}): PortfolioRiskExposureResult;

export interface BenchmarkPoint {
  date: string;
  close: number;
}

export declare function findClosestPriorBenchmarkClose(
  sortedPoints: BenchmarkPoint[],
  isoDate: string,
  maxLookbackDays?: number
): number | null;

export interface TradeBenchmarkComparison {
  benchmarkReturnPct: number;
  activeReturnPct: number;
  betaAdjustedAlphaPct: number;
  benchmarkPnlBase: number;
}

export interface BenchmarkComparisonResult {
  byTradeId: Record<number, TradeBenchmarkComparison>;
  matchedCount: number;
  totalClosedCount: number;
  avgBenchmarkReturnPct: number;
  avgActiveReturnPct: number;
  avgAlphaPct: number;
  beatBenchmarkRatePct: number;
  positiveAlphaRatePct: number;
  tStat: number | null;
  informationRatio: number | null;
  irLabel: 'Top-Tier' | 'Solid Edge' | 'Modest Edge' | 'Trailing' | 'Insufficient Data';
  isSampleReliable: boolean;
  benchmarkEquityCurve: Array<number | null>;
}

export declare function calcBenchmarkComparison(
  closedTrades: Array<{
    id: number;
    entry_date: string;
    exit_date?: string | null;
    position_size_usd: number;
    realized_pnl_usd: number;
    realized_pnl_pct?: number;
    fees_usd?: number;
    beta_1y?: number;
    fx_rate_to_base?: number | null;
  }>,
  benchmarkPoints: BenchmarkPoint[],
  startEquity?: number
): BenchmarkComparisonResult;

export declare function calcPearsonCorrelation(xs: number[], ys: number[]): number | null;

export interface SignalScorecardRow {
  key: string;
  label: string;
  sampleSize: number;
  icR: number | null;
  icAlpha: number | null;
  highAvgR: number | null;
  lowAvgR: number | null;
  highWinRate: number | null;
  lowWinRate: number | null;
  verdict: 'Strong' | 'Helpful' | 'Neutral' | 'Drag' | 'Too Few Trades';
  reliable: boolean;
}

export interface AnalyticsTradeInput {
  id: number;
  status?: string;
  is_demo?: boolean | number;
  sector?: string;
  correlation_group?: string;
  entry_date: string;
  exit_date?: string | null;
  entry_price: number;
  planned_entry_price?: number | null;
  exit_price?: number | null;
  current_price?: number;
  currency?: string;
  position_size_usd: number;
  shares?: number;
  fees_usd?: number;
  fx_rate_to_base?: number | null;
  realized_pnl_usd: number;
  realized_pnl_pct?: number;
  r_multiple?: number;
  exit_reason?: string | null;
  dd_score?: number;
  rsi_14?: number;
  beta_1y?: number;
  historical_respects_count?: number;
  local_low_price?: number | null;
  l3_price?: number | null;
  vrvp_poc_price?: number | null;
  tp_safe_price?: number | null;
  tp_max_price?: number | null;
  executions?: Array<{
    execution_type: string;
    price: number;
  }>;
  htf_bounce_confirmed?: boolean | number;
  ltf_confluence?: boolean | number;
  no_body_cross_confirmed?: boolean | number;
  bounce_5pct_confirmed?: boolean | number;
  below_vrvp_poc?: boolean | number;
  below_3ema?: boolean | number;
  volume_absorption?: boolean | number;
  clear_low_vol_setup?: boolean | number;
}

export declare function calcSignalScorecard(
  closedTrades: AnalyticsTradeInput[],
  alphaByTradeId?: Record<number, TradeBenchmarkComparison>
): SignalScorecardRow[];

export interface HoldingWindowBucket {
  key: string;
  label: string;
  trades: number;
  wins: number;
  winRate: number;
  avgReturnPct: number;
  avgR: number;
  avgAlphaPct: number | null;
}

export declare function calcHoldingWindowBuckets(
  closedTrades: AnalyticsTradeInput[],
  alphaByTradeId?: Record<number, TradeBenchmarkComparison>
): HoldingWindowBucket[];

export interface IndependentBreadthResult {
  totalTrades: number;
  independentBets: number;
  overlapCount: number;
  overlapPct: number;
  annualizedBreadth: number;
}

export declare function calcIndependentBreadth(
  trades: AnalyticsTradeInput[]
): IndependentBreadthResult;

export interface CostAndTurnoverStats {
  totalGrossPnlBase: number;
  totalFeesBase: number;
  allOpenAndClosedFeesBase: number;
  totalNetPnlBase: number;
  feeDragPct: number | null;
  slippageSampleCount: number;
  avgSlippagePct: number | null;
  totalSlippageBase: number;
  closedCapitalRotatedBase: number;
  annualizedTurnoverX: number;
}

export declare function calcCostAndTurnoverStats(
  closedTrades: AnalyticsTradeInput[],
  allEligibleTrades?: AnalyticsTradeInput[],
  swingTargetUsd?: number
): CostAndTurnoverStats;

export type TpZoneKey = 'poc' | 'safe' | 'max';

export interface TpZonePoint {
  id: number;
  ticker: string;
  label: string;
  currency: string;
  entryDate: string;
  exitDate: string;
  entryPrice: number;
  targetPrice: number;
  exitPrice: number;
  predictedUpsidePct: number;
  actualReturnPct: number;
  capturePct: number;
  hit: boolean;
  statusBucket: 'hit' | 'partial' | 'loss';
  exitReason: string;
}

export interface TpZoneSummary {
  key: TpZoneKey;
  label: string;
  count: number;
  hitCount: number;
  hitRatePct: number | null;
  avgPredictedPct: number | null;
  avgActualPct: number | null;
  avgCapturePct: number | null;
  forecastIc: number | null;
  points: TpZonePoint[];
}

export interface L3ReboundPoint {
  id: number;
  ticker: string;
  label: string;
  currency: string;
  entryDate: string;
  l3Price: number;
  localLowPrice: number;
  entryPrice: number;
  errorPct: number;
  bucket: 'nailed' | 'early' | 'overshot';
}

export interface BounceReboundPoint {
  id: number;
  ticker: string;
  label: string;
  currency: string;
  entryDate: string;
  localLowPrice: number;
  entryPrice: number;
  bouncePct: number;
  bucket: 'sweet_spot' | 'early' | 'chased';
}

export interface ZonePredictionAccuracyResult {
  tpZones: Record<TpZoneKey, TpZoneSummary>;
  rebound: {
    l3: {
      count: number;
      within3PctCount: number;
      within3PctRate: number | null;
      avgAbsErrorPct: number | null;
      avgBiasPct: number | null;
      biasLabel: string;
      points: L3ReboundPoint[];
    };
    bounce: {
      count: number;
      confirmedCount: number;
      confirmedRatePct: number | null;
      sweetSpotCount: number;
      sweetSpotRatePct: number | null;
      avgBouncePct: number | null;
      points: BounceReboundPoint[];
    };
  };
}

export declare function calcZonePredictionAccuracy(
  allEligibleTrades: AnalyticsTradeInput[],
  closedTrades: AnalyticsTradeInput[]
): ZonePredictionAccuracyResult;
