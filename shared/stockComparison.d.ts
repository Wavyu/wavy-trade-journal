export type CorrelationWindowId = '5d' | '1m' | '3m' | '6m' | '1y';
export type CompareRiskProfile = 'risk_off' | 'balanced' | 'growth';

export interface CorrelationWindowDef {
  id: CorrelationWindowId;
  label: string;
  sessions: number;
  minOverlap: number;
}

export interface CorrelationCell {
  r: number | null;
  overlapDays: number;
}

export interface CorrelationMatrix {
  window: CorrelationWindowId;
  tickers: string[];
  cells: Record<string, Record<string, CorrelationCell>>;
}

export interface CompareManualChecklist {
  below_vrvp_poc?: boolean;
  bounce_5pct_confirmed?: boolean;
  market_structure?: 'BULLISH_ACCUM' | 'NEUTRAL' | 'BEARISH_ACCUM';
  dd_score?: number;
  entry_line_type?: 'HTF_LTF_CONFLUENCE' | 'HTF_MIN' | 'SAFE_LINE' | 'LTF_ONLY';
  historical_respects_count?: number;
}

export interface ComparePreferences {
  slotsToFill?: number;
  diversifySectors?: boolean;
  maxSwingPool?: boolean;
  riskProfile?: CompareRiskProfile;
  correlationPreference?: number; // -1 (Uncorrelated) .. 0 (Neutral) .. +1 (More Correlated)
  correlationWindow?: CorrelationWindowId;
}

export interface CandidateEvaluation {
  ticker: string;
  readinessScore: number;
  passCount: number;
  warningCount: number;
  errorCount: number;
  isBearish: boolean;
  sectorKey: string;
  conflictingOpenTickers: string[];
  beta1y: number;
  betaStopPct: number;
  betaMaxPct: number;
  betaMaxUsd: number;
  ddScore: number;
  below3Ema: boolean;
  belowVrvpPoc: boolean;
  bounce5Pct: boolean;
  marketStructure: 'BULLISH_ACCUM' | 'NEUTRAL' | 'BEARISH_ACCUM';
  gammaScore: number;
  gammaLabel: string;
}

export interface ComboAllocation {
  ticker: string;
  recommendedBaseUsd: number;
  recommendedNativeUsd: number;
  pctOfSwingPool: number;
  betaStopPct: number;
  betaMaxPct: number;
  readinessScore: number;
}

export interface RankedPortfolioCombo {
  id: string;
  tickers: string[];
  fitScore: number;
  avgReadinessScore: number;
  allocations: ComboAllocation[];
  comboDeployedUsd: number;
  utilizationPct: number;
  projectedPoolDeployedPct: number;
  projectedSwingBeta: number;
  projectedOpenRiskPct: number;
  maxOpenRiskPct: number;
  openRiskExceeded: boolean;
  avgPairwiseCorr: number | null;
  maxPairwiseCorr: number | null;
  sectorConflicts: number;
  uniqueSectorCount: number;
  avgGammaScore: number;
  reasons: string[];
  warnings: string[];
}

export interface RankPortfolioResult {
  evaluations: Record<string, CandidateEvaluation>;
  rankedCombos: RankedPortfolioCombo[];
  bestCombo: RankedPortfolioCombo | null;
  slotsToFill: number;
  remainingSlots: number;
  targetSimultaneousStocks: number;
}

export declare const CORRELATION_WINDOW_DEFS: CorrelationWindowDef[];
export declare const DEFAULT_CORRELATION_WINDOW: CorrelationWindowId;
export declare const MAX_COMPARE_CANDIDATES: number;

export declare function normalizeSectorKey(rawSector: string | null | undefined): string;
export declare function calcDailyReturns(
  dateCloseSeries: Array<{ date: string; close: number }>,
  maxSessions?: number | null
): Map<string, number>;
export declare function calcPearsonFromReturnMaps(
  mapA: Map<string, number>,
  mapB: Map<string, number>,
  minOverlap?: number
): CorrelationCell;
export declare function buildCorrelationMatrices(
  seriesByTicker: Record<string, Array<{ date: string; close: number }>>,
  tickers: string[]
): Record<CorrelationWindowId, CorrelationMatrix>;
export declare function calcGammaSupportScore(
  gex: {
    available?: boolean;
    regime?: string;
    gammaFlip?: number | null;
    putWall?: number | null;
    spotPrice?: number;
  } | null | undefined,
  spotPrice?: number
): { score: number; label: string };
export declare function evaluateCandidateSetup(
  candidate: Record<string, unknown>,
  manualChecklist?: CompareManualChecklist,
  context?: Record<string, unknown>
): CandidateEvaluation;
export declare function rankPortfolioCombinations(input: {
  candidates: Array<Record<string, unknown>>;
  manualChecklists?: Record<string, CompareManualChecklist>;
  activeHoldings?: Array<Record<string, unknown>>;
  correlationMatrices?: Record<string, CorrelationMatrix>;
  portfolio?: Record<string, unknown> | null;
  preferences?: ComparePreferences;
}): RankPortfolioResult;
