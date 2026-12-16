export type IbkrFeePlan = 'tiered' | 'fixed';

export declare const IBKR_FEE_PLAN_STORAGE_KEY: string;
export declare const DEFAULT_IBKR_FEE_PLAN: IbkrFeePlan;

export declare function normalizeIbkrFeePlan(plan: string | null | undefined): IbkrFeePlan;

export interface IbkrCommissionEstimate {
  fee: number;
  roundTripFee: number;
  currency: string;
  plan: IbkrFeePlan;
  market: 'US' | 'CH' | 'EU' | 'UK' | 'OTHER';
  ruleLabel: string;
}

export declare function estimateIbkrCommission(input: {
  shares: number;
  tradeValue: number;
  currency?: string;
  ticker?: string;
  plan?: IbkrFeePlan | string;
}): IbkrCommissionEstimate;
