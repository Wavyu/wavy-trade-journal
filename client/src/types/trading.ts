export type TradeStatus = 'OPEN' | 'PARTIAL' | 'CLOSED';
export type Timeframe = '1H' | '4H' | '1D' | '4H+1D';
export type EntryLineType = 'HTF_MIN' | 'HTF_LTF_CONFLUENCE' | 'SAFE_LINE' | 'LTF_ONLY';
export type MarketStructure = 'BULLISH_ACCUM' | 'BEARISH_ACCUM' | 'NEUTRAL';
export type AnalystRating = 'Strong Buy' | 'Buy' | 'Neutral' | 'Sell';
export type SkipVerdict = 'GOOD_PASS' | 'MISSED_OPPORTUNITY';
export type ProcessOutcomeCategory =
  | 'DISCIPLINED_WIN'
  | 'DISCIPLINED_LOSS'
  | 'LUCKY_WIN'
  | 'UNFORCED_ERROR'
  | 'UNREVIEWED';

export const SKIP_REASON_PRESETS = [
  'Guardrail failed',
  'Slots / cash full',
  'Correlated position',
  'Missed entry',
  'Testing setup',
] as const;
export type ExitReason =
  | '10 EMA Rule'
  | '21 EMA Rule'
  | '50 EMA Rule'
  | 'Reversal Warning Sign'
  | 'TP Safe 50%'
  | 'TP Max Hit'
  | 'Stop Loss'
  | '-5% Stop Loss'
  | 'Manual/Sentiment';

export const SUPPORTED_CURRENCIES = [
  'CHF',
  'USD',
  'EUR',
  'GBP',
  'CAD',
  'AUD',
  'JPY',
  'HKD',
  'SEK',
  'NOK',
  'DKK',
  'SGD',
] as const;

export interface PortfolioConfig {
  id: number;
  total_capital: number;
  base_currency?: string;
  swing_target_pct: number;
  etf_target_pct: number;
  cash_target_pct: number;
  base_max_pos_pct: number;
  swing_risk_per_trade_pct: number;
  target_simultaneous_stocks: number;
  benchmark_ticker?: string;
  max_open_risk_pct?: number;
  onboarding_completed?: boolean;
  updated_at: string;
}

export interface EtfHolding {
  id: number;
  ticker: string;
  name: string;
  currency?: string;
  fx_rate_to_base?: number;
  shares: number;
  avg_cost: number;
  value_usd: number;
  value_base?: number;
  notes: string;
  updated_at: string;
}

export interface OversizedPosition {
  id: number;
  ticker: string;
  beta_1y: number;
  deployedUsd: number;
  pctOfSwingPool: number;
  maxAllowedPct: number;
}

export interface CorrelationConflict {
  type: 'Sector' | 'Correlation Group';
  label: string;
  tickers: string[];
}

export interface PortfolioMetrics {
  baseCurrency?: string;
  totalCapital: number;
  swingTargetPct: number;
  etfTargetPct: number;
  cashTargetPct: number;
  baseMaxPosPct: number;
  swingRiskPerTradePct: number;
  targetSimultaneousStocks: number;
  swingTargetUsd: number;
  swingDeployedUsd: number;
  swingMarketValueUsd?: number;
  swingAvailableUsd: number;
  swingPoolUsedPct?: number;
  swingActualPct: number;
  etfTargetUsd: number;
  etfActualUsd: number;
  etfActualPct: number;
  cashTargetUsd: number;
  cashActualUsd: number;
  cashActualPct: number;
  activeCount: number;
  benchmarkTicker?: string;
  weightedSwingBeta?: number;
  totalPortfolioBeta?: number;
  totalOpenRiskUsd?: number;
  totalOpenRiskPct?: number;
  maxOpenRiskPct?: number;
  openRiskExceeded?: boolean;
  oversizedPositions: OversizedPosition[];
  correlationConflicts: CorrelationConflict[];
}

export interface PortfolioSummary {
  config: PortfolioConfig;
  etfs: EtfHolding[];
  metrics: PortfolioMetrics;
}

export interface TradeExecution {
  id: number;
  trade_id: number;
  execution_type: 'PARTIAL_EXIT' | 'EMA_BUYBACK';
  execution_date: string;
  price: number;
  shares: number;
  pct_of_position: number | null;
  ema_level: string | null;
  realized_pnl_usd: number;
  fees_usd?: number;
  notes: string;
  created_at: string;
}

export interface Trade {
  id: number;
  ticker: string;
  company_name: string;
  currency: string;
  fx_rate_to_base: number;
  sector: string;
  correlation_group: string;
  status: TradeStatus;
  timeframe: Timeframe;
  entry_date: string;
  entry_price: number;
  planned_entry_price?: number | null;
  current_price: number;
  position_size_usd: number;
  fees_usd?: number;
  fees_estimated?: boolean;
  shares: number;
  remaining_shares: number;
  market_cap_m: number;
  beta_1y: number;
  analyst_rating: AnalystRating;
  rsi_14: number;
  dd_score: number;
  fear_greed_index: number | null;
  entry_line_type: EntryLineType;
  htf_bounce_confirmed: boolean;
  ltf_confluence: boolean;
  no_body_cross_confirmed: boolean;
  historical_respects_count: number;
  local_low_price: number | null;
  bounce_5pct_confirmed: boolean;
  l1_price: number | null;
  h1_price: number | null;
  l2_price: number | null;
  h2_price: number | null;
  l3_price: number | null;
  below_vrvp_poc: boolean;
  vrvp_poc_price: number | null;
  below_3ema: boolean;
  market_structure: MarketStructure;
  volume_absorption: boolean;
  ssl_sweep: boolean;
  clear_low_vol_setup: boolean;
  tp_safe_price: number | null;
  tp_max_price: number | null;
  stop_loss_price: number;
  secondary_ltf_stop_price: number | null;
  ema10_under_2days: boolean;
  ema21_failed_close: boolean;
  ema50_hit_magnet: boolean;
  exit_date: string | null;
  exit_price: number | null;
  realized_pnl_usd: number;
  realized_pnl_pct: number;
  r_multiple: number;
  exit_reason: ExitReason | null;
  sold_too_early: boolean;
  reversed_after_exit: boolean;
  dd_notes: string;
  reddit_key_stats: string;
  team_checked: boolean;
  lessons_learned: string;
  entry_chart_path: string | null;
  exit_chart_path: string | null;
  is_demo: boolean;
  is_paper: boolean;
  plan_followed: boolean | null;
  skip_reason: string;
  review_due_date: string | null;
  skip_verdict: SkipVerdict | null;
  skip_review_notes: string;
  ibkr_source?: boolean;
  ibkr_trade_ids?: string;
  created_at: string;
  updated_at: string;
  executions: TradeExecution[];
}

export interface IbkrSyncSummaryShort {
  accountMasked: string;
  navUsd: number;
  etfsCount: number;
  openCount: number;
  closedCount: number;
}

export interface IbkrConfigStatus {
  configured: boolean;
  tokenMasked: string;
  queryId: string;
  etfTickers: string[];
  syncCapital: boolean;
  importClosedTrades: boolean;
  lastSyncAt: string | null;
  lastSyncSummary: IbkrSyncSummaryShort | null;
  dataDir: string;
  isExternalDataDir: boolean;
  isPortableMode?: boolean;
  tokenEncrypted?: boolean;
  encryptionAvailable?: boolean;
  encryptionBackend?: string;
  tokenDecryptFailed?: boolean;
  portableVault?: boolean;
  portableLocked?: boolean;
  deviceAutoUnlockCached?: boolean;
}

export interface IbkrSyncResult {
  dryRun: boolean;
  accountMasked: string;
  baseCurrency?: string;
  fromDate: string;
  toDate: string;
  navUsd: number;
  cashUsd: number;
  capitalUpdate: { from: number; to: number; willUpdate: boolean };
  etfsUpdated: Array<{
    ticker: string;
    name: string;
    currency?: string;
    fxRateToBase?: number;
    shares: number;
    avgCost: number;
    valueUsd: number;
    valueBase?: number;
    action: 'update' | 'create';
  }>;
  openSwings: Array<{
    ticker: string;
    companyName: string;
    currency?: string;
    fxRateToBase?: number;
    action: 'update' | 'create';
    entryDate: string;
    shares: number;
    entryPrice: number;
    currentPrice: number;
    positionSizeUsd: number;
  }>;
  closedSwings: Array<{
    ticker: string;
    companyName: string;
    currency?: string;
    fxRateToBase?: number;
    action: 'close_existing' | 'import_closed';
    entryDate: string;
    exitDate: string;
    entryPrice: number;
    exitPrice: number;
    shares: number;
    positionSizeUsd: number;
    realizedPnlUsd: number;
  }>;
  skippedCount: number;
}

export interface FxRateResponse {
  from: string;
  to: string;
  rate: number;
  fetchedAt: string;
}

export interface MarketSearchResult {
  symbol: string;
  name: string;
  exchange: string;
  type: string;
}

export interface MarketSnapshot {
  ticker: string;
  companyName: string;
  sector: string;
  currentPrice: number;
  currency: string;
  baseCurrency?: string;
  fxRateToBase?: number | null;
  exchange: string;
  marketCapM: number | null;
  beta1y: number | null;
  analystRating: AnalystRating | null;
  rsi14: number | null;
  ema10: number | null;
  ema21: number | null;
  ema50: number | null;
  below3Ema: boolean;
  fundamentalsAvailable: boolean;
  fetchedAt: string;
}

export interface MarketRefreshResult {
  updated: Array<{
    ticker: string;
    currentPrice: number;
    rsi14: number | null;
    ema10: number | null;
    ema21: number | null;
    ema50: number | null;
  }>;
  failed: Array<{ ticker: string; error: string }>;
}

export interface GammaStrikeRow {
  strike: number;
  callGex: number;
  putGex: number;
  netGex: number;
  aggregateGex?: number;
  callOi: number;
  putOi: number;
  callVolume?: number;
  putVolume?: number;
}

export interface GammaExpirationInfo {
  epoch: number;
  date: string;
}

export interface GammaExposureResponse {
  available: boolean;
  ticker: string;
  currency: string;
  spotPrice: number;
  scope: 'near4' | 'single';
  selectedExpiration: number | null;
  usedExpirations: GammaExpirationInfo[];
  availableExpirations: GammaExpirationInfo[];
  callWall: number | null;
  putWall: number | null;
  gammaFlip: number | null;
  totalCallGex: number;
  totalPutGex: number;
  totalNetGex: number;
  totalCallOi: number;
  totalPutOi: number;
  regime: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  strikes: GammaStrikeRow[];
  ivRepairedCount: number;
  fetchedAt: string;
  reason?: string;
}

export type SectorRotationTimeframe = '1d' | '5d' | '1m';

export interface SectorRotationTile {
  ticker: string;
  name: string;
  shortName: string;
  group: 'benchmark' | 'risk_on' | 'risk_off';
  rotationType: string;
  topHoldings: string;
  price: number | null;
  change1dPct: number | null;
  change5dPct: number | null;
  change1mPct: number | null;
}

export interface SectorRotationResponse {
  benchmarks: SectorRotationTile[];
  riskOn: SectorRotationTile[];
  riskOff: SectorRotationTile[];
  fetchedAt: string;
}

export type CorrelationWindowId = '5d' | '1m' | '3m' | '6m' | '1y';
export type CompareRiskProfile = 'risk_off' | 'balanced' | 'growth';

export interface CompareCandidateGex {
  available: boolean;
  regime: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  spotPrice: number;
  gammaFlip: number | null;
  putWall: number | null;
  callWall: number | null;
  totalNetGex: number;
}

export interface CompareCandidateData extends MarketSnapshot {
  gex: CompareCandidateGex | null;
}

export interface CompareManualChecklist {
  below_vrvp_poc: boolean;
  bounce_5pct_confirmed: boolean;
  market_structure: MarketStructure;
  dd_score: number;
  entry_line_type: EntryLineType;
  historical_respects_count: number;
}

export interface ComparePreferences {
  slotsToFill: number | null;
  diversifySectors: boolean;
  maxSwingPool: boolean;
  riskProfile: CompareRiskProfile;
  correlationPreference: number;
  correlationWindow: CorrelationWindowId;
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

export interface ComparisonBundleResponse {
  candidates: CompareCandidateData[];
  failed: Array<{ ticker: string; error: string }>;
  activeTickers: string[];
  correlationMatrices: Record<CorrelationWindowId, CorrelationMatrix>;
  fetchedAt: string;
}

export interface PersistedCompareState {
  tickers: string[];
  manualChecklists: Record<string, CompareManualChecklist>;
  preferences: ComparePreferences;
  bundle: ComparisonBundleResponse | null;
}

export interface SuggestedTradePick {
  ticker: string;
  companyName: string;
  sector: string;
  currentPrice: number;
  currency: string;
  readinessScore: number;
  fitRank: number | null; // 1, 2, ... if in the #1 winning combo; null otherwise
  recommendedNativeUsd: number | null;
  recommendedBaseUsd: number | null;
  betaStopPct: number;
  candidate: CompareCandidateData;
  manual: CompareManualChecklist;
}

export type TradeFormData = Omit<
  Trade,
  | 'id'
  | 'status'
  | 'shares'
  | 'remaining_shares'
  | 'exit_date'
  | 'exit_price'
  | 'realized_pnl_usd'
  | 'realized_pnl_pct'
  | 'r_multiple'
  | 'exit_reason'
  | 'created_at'
  | 'updated_at'
  | 'executions'
>;

export const ENTRY_LINE_LABELS: Record<EntryLineType, { label: string; short: string; color: string }> = {
  HTF_MIN: { label: 'HTF Min Line (L1-L2-L3)', short: 'HTF Min Line', color: '#A1A1AA' },
  HTF_LTF_CONFLUENCE: { label: 'HTF + LTF Confluence', short: 'HTF + LTF', color: '#30D158' },
  SAFE_LINE: { label: 'Safe Line (Riskier Buy)', short: 'Safe Line', color: '#FF453A' },
  LTF_ONLY: { label: 'LTF Line Only (Quick Play)', short: 'LTF Only', color: '#64D2FF' },
};

export const EXIT_REASONS: ExitReason[] = [
  'Reversal Warning Sign',
  '10 EMA Rule',
  '21 EMA Rule',
  '50 EMA Rule',
  'TP Safe 50%',
  'TP Max Hit',
  'Stop Loss',
  'Manual/Sentiment',
];

export interface MonthlyNote {
  month_key: string;
  content: string;
  rule_to_carry_forward: string;
  review_completed_at: string | null;
  updated_at: string;
}

export interface BackupLimits {
  format: string;
  version: number;
  maxBackupBytes: number;
  maxImageBytes: number;
  maxSnapshotLineBytes: number;
  maxImageLineBytes: number;
  maxLegacyJsonBytes: number;
}

export interface BenchmarkHistoryResponse {
  ticker: string;
  points: Array<{ date: string; close: number }>;
  cached: boolean;
  fetchedAt: string;
  warning?: string | null;
}

export type CsvBrokerHint = 'auto' | 'ibkr' | 'swissquote' | 'traderepublic' | 'wtj' | 'generic';

export interface CsvImportCandidateTrade {
  tempId: string;
  ticker: string;
  companyName: string;
  isin?: string;
  status: 'OPEN' | 'PARTIAL' | 'CLOSED';
  entryDate: string;
  exitDate: string | null;
  entryPrice: number;
  exitPrice: number | null;
  currentPrice: number;
  shares: number;
  remainingShares: number;
  positionSizeUsd: number;
  feesUsd: number;
  currency: string;
  fxRateToBase: number;
  realizedPnlUsd: number;
  realizedPnlPct: number;
  stopLossPrice: number;
  sector: string;
  exitReason: string;
  lessonsLearned: string;
  ddNotes: string;
  externalIds: string[];
  partialExits: Array<{
    executionDate: string;
    price: number;
    shares: number;
    pctOfPosition: number | null;
    realizedPnlUsd: number;
    feesUsd: number;
  }>;
  isIbkr: boolean;
  isDuplicate: boolean;
  duplicateReason: string | null;
  warnings: string[];
}

export interface CsvImportPreviewResponse {
  detectedBroker: string;
  detectedBrokerLabel: string;
  baseCurrency: string;
  delimiter: string;
  headers: string[];
  sampleRows: Array<Record<string, string>>;
  suggestedColumnMap: Record<string, string>;
  trades: CsvImportCandidateTrade[];
  stats: {
    rawRows: number;
    parsedFills: number;
    skippedNonTradeRows: number;
    unmatchedSellRows: number;
    duplicateCount: number;
    readyCount: number;
  };
  warnings: string[];
}

export interface CsvImportCommitResponse {
  importedCount: number;
  openCount: number;
  partialCount: number;
  closedCount: number;
  skippedCount: number;
}
