export declare const DEFAULT_RISK_FREE_RATE: number;
export declare const DEFAULT_GEX_EXPIRATION_COUNT: number;
export declare const DEFAULT_MAX_DISPLAY_STRIKES: number;

export interface GammaStrikeRow {
  strike: number;
  callGex: number;
  putGex: number;
  netGex: number;
  aggregateGex: number;
  callOi: number;
  putOi: number;
  callVolume: number;
  putVolume: number;
}

export interface GammaExpirationInfo {
  epoch: number;
  date: string;
}

export interface GammaExposureResult {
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

export declare function normalPdf(x: number): number;
export declare function normalCdf(x: number): number;
export declare function calcBlackScholesPrice(
  type: 'call' | 'put',
  spot: number,
  strike: number,
  timeYears: number,
  rate: number,
  divYield: number,
  sigma: number
): number;
export declare function calcOptionGamma(
  spot: number,
  strike: number,
  timeYears: number,
  rate?: number,
  divYield?: number,
  sigma?: number
): number;
export declare function solveImpliedVolatility(
  type: 'call' | 'put',
  marketPrice: number,
  spot: number,
  strike: number,
  timeYears: number,
  rate?: number,
  divYield?: number
): number | null;
export declare function calcTimeToExpiryYears(expirationEpochSec: number, nowMs?: number): number;
export declare function formatExpirationIso(expirationEpochSec: number): string;
export declare function selectDefaultExpirations(
  expirationDates: number[],
  nowMs?: number,
  maxCount?: number
): number[];
export declare function computeGammaExposure(input: {
  ticker: string;
  spotPrice: number;
  currency?: string;
  dividendYield?: number;
  expirations: Array<{
    expirationEpoch: number;
    calls: Array<Record<string, unknown>>;
    puts: Array<Record<string, unknown>>;
  }>;
  allExpirationEpochs?: number[];
  scope?: 'near4' | 'single';
  selectedExpiration?: number | null;
  rate?: number;
  nowMs?: number;
  maxDisplayStrikes?: number;
}): GammaExposureResult;
