export const SECTOR_ROTATION_BENCHMARKS = [
  {
    ticker: 'SPY',
    name: 'S&P 500',
    shortName: 'S&P 500',
    group: 'benchmark',
    rotationType: 'Large Cap Benchmark',
    topHoldings: 'Broad US Large Cap',
  },
  {
    ticker: 'QQQ',
    name: 'Nasdaq 100',
    shortName: 'Nasdaq',
    group: 'benchmark',
    rotationType: 'Growth / Tech Benchmark',
    topHoldings: 'Apple, Microsoft, Nvidia',
  },
  {
    ticker: 'IWM',
    name: 'Russell 2000',
    shortName: 'Small Cap',
    group: 'benchmark',
    rotationType: 'Small Cap Risk Appetite',
    topHoldings: 'Broad US Small Cap',
  },
];

export const SECTOR_ROTATION_RISK_ON = [
  {
    ticker: 'XLK',
    name: 'Information Technology',
    shortName: 'Tech',
    group: 'risk_on',
    rotationType: 'Growth / Cyclical',
    topHoldings: 'Apple, Microsoft, Nvidia',
  },
  {
    ticker: 'XLY',
    name: 'Consumer Discretionary',
    shortName: 'Discret.',
    group: 'risk_on',
    rotationType: 'Cyclical',
    topHoldings: 'Amazon, Tesla, Home Depot',
  },
  {
    ticker: 'XLC',
    name: 'Communication Services',
    shortName: 'Comm.',
    group: 'risk_on',
    rotationType: 'Growth / Cyclical',
    topHoldings: 'Alphabet, Meta, Netflix',
  },
  {
    ticker: 'XLF',
    name: 'Financials',
    shortName: 'Fin.',
    group: 'risk_on',
    rotationType: 'Cyclical',
    topHoldings: 'Berkshire, JPMorgan, Visa',
  },
  {
    ticker: 'XLI',
    name: 'Industrials',
    shortName: 'Ind.',
    group: 'risk_on',
    rotationType: 'Cyclical',
    topHoldings: 'GE Aerospace, Caterpillar, UNP',
  },
  {
    ticker: 'XLE',
    name: 'Energy',
    shortName: 'Energy',
    group: 'risk_on',
    rotationType: 'Cyclical / Inflation-sensitive',
    topHoldings: 'ExxonMobil, Chevron',
  },
  {
    ticker: 'XLB',
    name: 'Materials',
    shortName: 'Mat.',
    group: 'risk_on',
    rotationType: 'Cyclical',
    topHoldings: 'Linde, Sherwin-Williams',
  },
];

export const SECTOR_ROTATION_RISK_OFF = [
  {
    ticker: 'XLV',
    name: 'Health Care',
    shortName: 'Health',
    group: 'risk_off',
    rotationType: 'Defensive',
    topHoldings: 'Eli Lilly, UnitedHealth, J&J',
  },
  {
    ticker: 'XLP',
    name: 'Consumer Staples',
    shortName: 'Staples',
    group: 'risk_off',
    rotationType: 'Defensive',
    topHoldings: 'Walmart, Costco, P&G',
  },
  {
    ticker: 'XLU',
    name: 'Utilities',
    shortName: 'Utilities',
    group: 'risk_off',
    rotationType: 'Defensive',
    topHoldings: 'NextEra Energy, Southern Co',
  },
  {
    ticker: 'XLRE',
    name: 'Real Estate',
    shortName: 'REITs',
    group: 'risk_off',
    rotationType: 'Rate-sensitive / Defensive',
    topHoldings: 'Prologis, American Tower',
  },
];

export const ALL_SECTOR_ROTATION_ETFS = [
  ...SECTOR_ROTATION_BENCHMARKS,
  ...SECTOR_ROTATION_RISK_ON,
  ...SECTOR_ROTATION_RISK_OFF,
];

const SECTOR_MATCH_RULES = [
  { ticker: 'XLK', patterns: ['information technology', 'technology', 'tech', 'semiconductor', 'software', 'hardware', 'ai', 'cloud'] },
  { ticker: 'XLY', patterns: ['consumer cyclical', 'consumer discretionary', 'discretionary', 'retail', 'automotive', 'auto', 'apparel', 'travel', 'leisure', 'restaurant'] },
  { ticker: 'XLC', patterns: ['communication services', 'communication', 'telecom', 'media', 'entertainment', 'interactive media'] },
  { ticker: 'XLF', patterns: ['financial services', 'financial', 'bank', 'insurance', 'capital markets', 'fintech', 'asset management'] },
  { ticker: 'XLI', patterns: ['industrial', 'aerospace', 'defense', 'machinery', 'transport', 'logistics', 'construction', 'airlines'] },
  { ticker: 'XLE', patterns: ['energy', 'oil', 'gas', 'petroleum', 'refining', 'uranium', 'coal'] },
  { ticker: 'XLB', patterns: ['basic materials', 'materials', 'chemical', 'mining', 'metals', 'steel', 'gold', 'copper', 'paper'] },
  { ticker: 'XLV', patterns: ['health care', 'healthcare', 'biotech', 'pharma', 'medical', 'life sciences'] },
  { ticker: 'XLP', patterns: ['consumer defensive', 'consumer staples', 'staples', 'food', 'beverage', 'household', 'grocery', 'tobacco'] },
  { ticker: 'XLU', patterns: ['utilities', 'utility', 'electric', 'water utility', 'power grid'] },
  { ticker: 'XLRE', patterns: ['real estate', 'reit', 'property'] },
];

export function matchSectorToSpdr(rawSector) {
  const normalized = String(rawSector || '').trim().toLowerCase();
  if (!normalized) return null;

  // Direct ETF ticker entry support (e.g. user typed "XLK")
  const upper = normalized.toUpperCase();
  if (
    SECTOR_ROTATION_RISK_ON.some((s) => s.ticker === upper) ||
    SECTOR_ROTATION_RISK_OFF.some((s) => s.ticker === upper)
  ) {
    return upper;
  }

  for (const rule of SECTOR_MATCH_RULES) {
    for (const pattern of rule.patterns) {
      if (normalized.includes(pattern)) {
        return rule.ticker;
      }
    }
  }
  return null;
}

function calcPctChange(current, baseline) {
  if (!Number.isFinite(current) || !Number.isFinite(baseline) || baseline <= 0) {
    return null;
  }
  return Number((((current - baseline) / baseline) * 100).toFixed(2));
}

export function calcTimeframeReturns(dailyCloses, currentPrice) {
  const cleanCloses = Array.isArray(dailyCloses)
    ? dailyCloses.map((v) => Number(v)).filter((v) => Number.isFinite(v) && v > 0)
    : [];

  const spot =
    Number.isFinite(Number(currentPrice)) && Number(currentPrice) > 0
      ? Number(currentPrice)
      : cleanCloses.length > 0
      ? cleanCloses[cleanCloses.length - 1]
      : null;

  if (spot === null || cleanCloses.length < 2) {
    return {
      price: spot !== null ? Number(spot.toFixed(2)) : null,
      change1dPct: null,
      change5dPct: null,
      change1mPct: null,
    };
  }

  const n = cleanCloses.length;
  const base1d = cleanCloses[n - 2];
  const base5d = n >= 6 ? cleanCloses[n - 6] : cleanCloses[0];
  const base1m = n >= 22 ? cleanCloses[n - 22] : cleanCloses[0];

  return {
    price: Number(spot.toFixed(2)),
    change1dPct: calcPctChange(spot, base1d),
    change5dPct: calcPctChange(spot, base5d),
    change1mPct: calcPctChange(spot, base1m),
  };
}

export function getItemReturnForTimeframe(item, timeframe) {
  if (!item) return null;
  if (timeframe === '5d') return item.change5dPct ?? null;
  if (timeframe === '1m') return item.change1mPct ?? null;
  return item.change1dPct ?? null;
}

export function summarizeSectorRotation(riskOnItems, riskOffItems, timeframe = '1d') {
  const onVals = (riskOnItems || [])
    .map((item) => getItemReturnForTimeframe(item, timeframe))
    .filter((v) => typeof v === 'number' && Number.isFinite(v));
  const offVals = (riskOffItems || [])
    .map((item) => getItemReturnForTimeframe(item, timeframe))
    .filter((v) => typeof v === 'number' && Number.isFinite(v));

  const riskOnAvg =
    onVals.length > 0
      ? Number((onVals.reduce((sum, v) => sum + v, 0) / onVals.length).toFixed(2))
      : null;
  const riskOffAvg =
    offVals.length > 0
      ? Number((offVals.reduce((sum, v) => sum + v, 0) / offVals.length).toFixed(2))
      : null;

  const spread =
    riskOnAvg !== null && riskOffAvg !== null
      ? Number((riskOnAvg - riskOffAvg).toFixed(2))
      : null;

  const threshold = timeframe === '1m' ? 1.0 : timeframe === '5d' ? 0.5 : 0.25;
  let regime = 'MIXED';
  if (spread !== null) {
    if (spread >= threshold) regime = 'RISK_ON';
    else if (spread <= -threshold) regime = 'RISK_OFF';
  }

  return {
    riskOnAvg,
    riskOffAvg,
    spread,
    regime,
    riskOnGreenCount: onVals.filter((v) => v > 0).length,
    riskOnTotal: onVals.length,
    riskOffGreenCount: offVals.filter((v) => v > 0).length,
    riskOffTotal: offVals.length,
  };
}
