export interface VaudTaxClient {
  name: string;
  firstName?: string;
  lastName?: string;
  clientNumber?: string;
}

export interface VaudTaxSecurityOverride {
  valor?: string;
  country?: string;
  category?: string;
  endUnitPrice?: number | string;
  imputedDividendChf?: number | string;
}

export interface VaudTaxConfig {
  taxQueryId: string;
  canton: string;
  firstName: string;
  lastName: string;
  overrides: Record<string, VaudTaxSecurityOverride>;
  hasSavedIbkrToken?: boolean;
  ibkrLocked?: boolean;
}

export interface VaudTaxBankAccount {
  id: string;
  accountName: string;
  currency: string;
  startingBalanceNative: number;
  endingBalanceNative: number;
  creditInterestNative: number;
  debitInterestNative: number;
  fxRateToChf: number;
  taxValueChf: number;
  creditInterestChf: number;
  debitInterestChf: number;
  grossRevenueAChf: number;
  grossRevenueBChf: number;
  withHoldingTaxClaimChf: number;
}

export interface VaudTaxLiability {
  id: string;
  name: string;
  currency: string;
  balanceNative: number;
  fxRateToChf: number;
  taxValueChf: number;
  interestNative: number;
  interestChf: number;
}

export interface VaudTaxMutation {
  date: string;
  type: 'BUY' | 'SELL' | 'CORPORATE_ACTION';
  quantity: number;
  unitPrice: number;
  grossAmountNative: number;
  feeNative: number;
  currency: string;
  tradeId?: string;
  description: string;
}

export interface VaudTaxDividend {
  id: string;
  date: string;
  exDate?: string;
  currency: string;
  grossNative: number;
  withholdingNative: number;
  fxRateToChf: number;
  grossChf: number;
  withholdingChf: number;
  description: string;
  type: 'DIVIDEND' | 'PIL' | 'ICTAX_IMPUTED';
  isImputed?: boolean;
  column: 'A' | 'B';
  grossRevenueA: number;
  grossRevenueB: number;
  withHoldingTaxClaim: number;
  da1TaxCredit: number;
  rusAdditionalWithholding: number;
  nonRecoverableTax: number;
}

export interface VaudTaxSecurity {
  key: string;
  isin: string;
  valor: string;
  conid?: string;
  symbol: string;
  name: string;
  country: string;
  category: string;
  currency: string;
  assetCategory: string;
  openQty: number;
  endQty: number;
  endUnitPrice: number;
  endMarketValueNative: number;
  costBasisNative: number;
  fxRateToChf: number;
  taxValueChf: number;
  imputedDividendChf: number;
  likelyAccumulatingEtf?: boolean;
  needsIctaxCheck?: boolean;
  grossRevenueAChf: number;
  grossRevenueBChf: number;
  totalGrossRevenueChf: number;
  withHoldingTaxClaimChf: number;
  da1TaxCreditChf: number;
  rusAdditionalWithholdingChf: number;
  nonRecoverableTaxChf: number;
  mutations: VaudTaxMutation[];
  dividends: VaudTaxDividend[];
}

export interface VaudTaxSummary {
  totalCashTaxValueChf: number;
  totalSecTaxValueChf: number;
  totalTaxValueChf: number;
  totalLiabilitiesChf: number;
  netWealthChf: number;
  totalDebitInterestChf: number;
  totalGrossRevenueAChf: number;
  totalGrossRevenueBChf: number;
  totalGrossRevenueChf: number;
  totalWithHoldingTaxClaimChf: number;
  totalDa1TaxCreditChf: number;
  totalRusAdditionalChf: number;
  totalNonRecoverableTaxChf: number;
  totalImputedDividendChf: number;
  da1Eligible: boolean;
  securitiesCount: number;
  openSecuritiesCount: number;
  dividendsCount: number;
  mutationsCount: number;
  accumulatingEtfWarningCount: number;
}

export interface Circular36Check {
  holdingPeriodSafe: boolean;
  shortHoldCount: number;
  turnoverSafe: boolean;
  turnoverMultiple: number;
  totalTurnoverChf: number;
  startNavChf: number;
  noMarginFundingSafe: boolean;
  totalDebitInterestChf: number;
  noDerivativesSafe: boolean;
  realizedPnlChf: number;
  commissionsChf: number;
  allCriteriaSafe: boolean;
}

export interface VaudTaxStatement {
  taxYear: number;
  periodFrom: string;
  periodTo: string;
  canton: string;
  accountId: string;
  baseCurrency: string;
  institutionName: string;
  client: VaudTaxClient;
  inferredRatesToChf: Record<string, number>;
  fxRatesToChf: Record<string, number>;
  fxSource: string;
  fxRateDate: string;
  cashAccounts: Array<{
    id: string;
    accountName: string;
    currency: string;
    startingBalanceNative: number;
    endingBalanceNative: number;
    creditInterestNative: number;
    debitInterestNative: number;
  }>;
  bankAccounts: VaudTaxBankAccount[];
  liabilities: VaudTaxLiability[];
  securities: VaudTaxSecurity[];
  summary: VaudTaxSummary;
  circular36: Circular36Check;
  statsRaw?: Record<string, unknown>;
}
