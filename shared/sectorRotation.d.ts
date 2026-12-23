export type SectorRotationGroup = 'benchmark' | 'risk_on' | 'risk_off';
export type SectorRotationTimeframe = '1d' | '5d' | '1m';
export type SectorRotationRegime = 'RISK_ON' | 'RISK_OFF' | 'MIXED';

export interface SectorRotationMeta {
  ticker: string;
  name: string;
  shortName: string;
  group: SectorRotationGroup;
  rotationType: string;
  topHoldings: string;
}

export interface SectorRotationTile extends SectorRotationMeta {
  price: number | null;
  change1dPct: number | null;
  change5dPct: number | null;
  change1mPct: number | null;
}

export interface SectorRotationSummary {
  riskOnAvg: number | null;
  riskOffAvg: number | null;
  spread: number | null;
  regime: SectorRotationRegime;
  riskOnGreenCount: number;
  riskOnTotal: number;
  riskOffGreenCount: number;
  riskOffTotal: number;
}

export declare const SECTOR_ROTATION_BENCHMARKS: SectorRotationMeta[];
export declare const SECTOR_ROTATION_RISK_ON: SectorRotationMeta[];
export declare const SECTOR_ROTATION_RISK_OFF: SectorRotationMeta[];
export declare const ALL_SECTOR_ROTATION_ETFS: SectorRotationMeta[];

export declare function matchSectorToSpdr(rawSector: string | null | undefined): string | null;
export declare function calcTimeframeReturns(
  dailyCloses: number[],
  currentPrice?: number | null
): {
  price: number | null;
  change1dPct: number | null;
  change5dPct: number | null;
  change1mPct: number | null;
};
export declare function getItemReturnForTimeframe(
  item: Pick<SectorRotationTile, 'change1dPct' | 'change5dPct' | 'change1mPct'> | null | undefined,
  timeframe: SectorRotationTimeframe
): number | null;
export declare function summarizeSectorRotation(
  riskOnItems: Array<Pick<SectorRotationTile, 'change1dPct' | 'change5dPct' | 'change1mPct'>>,
  riskOffItems: Array<Pick<SectorRotationTile, 'change1dPct' | 'change5dPct' | 'change1mPct'>>,
  timeframe?: SectorRotationTimeframe
): SectorRotationSummary;
