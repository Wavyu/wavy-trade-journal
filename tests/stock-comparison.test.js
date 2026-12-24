import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildCorrelationMatrices,
  calcDailyReturns,
  calcPearsonFromReturnMaps,
  evaluateCandidateSetup,
  rankPortfolioCombinations,
} from '../shared/stockComparison.js';

function makeSeries(startPrice, dailyReturns) {
  const pts = [{ date: '2026-01-01', close: startPrice }];
  let price = startPrice;
  const startMs = Date.UTC(2026, 0, 1);
  for (let i = 0; i < dailyReturns.length; i += 1) {
    price = Number((price * (1 + dailyReturns[i])).toFixed(4));
    const d = new Date(startMs + (i + 1) * 86400000).toISOString().slice(0, 10);
    pts.push({ date: d, close: price });
  }
  return pts;
}

describe('Stock Comparison, Correlation Matrix & Portfolio Fit Optimizer', () => {
  it('computes accurate Pearson correlation across 5D, 1M, 3M, 6M, and 1Y windows', () => {
    const returnsA = Array.from({ length: 140 }, (_, i) => ((i % 7) - 3) * 0.008 + (i % 2 === 0 ? 0.004 : -0.003));
    const returnsSame = [...returnsA];
    const returnsInverse = returnsA.map((r) => -r);
    const returnsIndep = Array.from({ length: 140 }, (_, i) => (Math.sin(i * 1.73) * 0.015));

    const seriesByTicker = {
      META: makeSeries(500, returnsA),
      AMD: makeSeries(150, returnsSame),
      JNJ: makeSeries(160, returnsInverse),
      IONQ: makeSeries(30, returnsIndep),
    };

    const matrices = buildCorrelationMatrices(seriesByTicker, ['META', 'AMD', 'JNJ', 'IONQ']);
    assert.ok(matrices['5d'] && matrices['1m'] && matrices['3m'] && matrices['6m'] && matrices['1y']);

    assert.equal(matrices['6m'].cells.META.AMD.r, 1);
    assert.equal(matrices['6m'].cells.META.JNJ.r, -1);
    assert.ok(Math.abs(matrices['6m'].cells.META.IONQ.r) < 0.35);
    assert.equal(matrices['5d'].cells.META.AMD.r, 1);
    assert.equal(matrices['5d'].cells.META.AMD.overlapDays, 5);

    const shortMap = calcDailyReturns(makeSeries(100, [0.01, -0.01, 0.02]));
    const tooShort = calcPearsonFromReturnMaps(shortMap, shortMap, 20);
    assert.equal(tooShort.r, null);
  });

  it('steers recommendations using Uncorrelated vs More Correlated slider, Sector Diversity, Max Swing Pool, and Risk-Off', () => {
    const basePortfolio = {
      config: {
        base_currency: 'USD',
        base_max_pos_pct: 60,
        swing_risk_per_trade_pct: 3,
        target_simultaneous_stocks: 2,
        max_open_risk_pct: 8,
      },
      metrics: {
        baseCurrency: 'USD',
        totalCapital: 50000,
        swingTargetUsd: 27500,
        etfActualUsd: 15000,
      },
    };

    const common = {
      currency: 'USD',
      fxRateToBase: 1,
      marketCapM: 50000,
      analystRating: 'Strong Buy',
      rsi14: 38,
      ema10: 110,
      ema21: 112,
      ema50: 115,
      below3Ema: true,
    };

    const candidates = [
      {
        ...common,
        ticker: 'META',
        companyName: 'Meta',
        sector: 'Technology',
        currentPrice: 100,
        beta1y: 1.35,
        gex: { available: true, regime: 'POSITIVE', spotPrice: 100, gammaFlip: 98, putWall: 96, callWall: 110 },
      },
      {
        ...common,
        ticker: 'AMD',
        companyName: 'AMD',
        sector: 'Technology',
        currentPrice: 100,
        beta1y: 1.85,
        gex: { available: true, regime: 'POSITIVE', spotPrice: 100, gammaFlip: 99, putWall: 95, callWall: 115 },
      },
      {
        ...common,
        ticker: 'JNJ',
        companyName: 'JNJ',
        sector: 'Healthcare',
        currentPrice: 100,
        beta1y: 1.15,
        gex: { available: true, regime: 'POSITIVE', spotPrice: 100, gammaFlip: 97, putWall: 98, callWall: 108 },
      },
      {
        ...common,
        ticker: 'IONQ',
        companyName: 'IonQ',
        sector: 'Industrials',
        currentPrice: 100,
        beta1y: 2.6,
        gex: { available: true, regime: 'NEGATIVE', spotPrice: 100, gammaFlip: 105, putWall: 90, callWall: 115 },
      },
    ];

    const correlationMatrices = {
      '6m': {
        window: '6m',
        tickers: ['META', 'AMD', 'JNJ', 'IONQ'],
        cells: {
          META: { META: { r: 1, overlapDays: 120 }, AMD: { r: 0.85, overlapDays: 120 }, JNJ: { r: 0.08, overlapDays: 120 }, IONQ: { r: 0.72, overlapDays: 120 } },
          AMD: { META: { r: 0.85, overlapDays: 120 }, AMD: { r: 1, overlapDays: 120 }, JNJ: { r: 0.10, overlapDays: 120 }, IONQ: { r: 0.78, overlapDays: 120 } },
          JNJ: { META: { r: 0.08, overlapDays: 120 }, AMD: { r: 0.10, overlapDays: 120 }, JNJ: { r: 1, overlapDays: 120 }, IONQ: { r: 0.05, overlapDays: 120 } },
          IONQ: { META: { r: 0.72, overlapDays: 120 }, AMD: { r: 0.78, overlapDays: 120 }, JNJ: { r: 0.05, overlapDays: 120 }, IONQ: { r: 1, overlapDays: 120 } },
        },
      },
    };

    // 1. Uncorrelated + Diversify Sectors + Risk-Off -> should strongly prefer META+JNJ (low corr, distinct sectors, low Beta, +GEX)
    const diversified = rankPortfolioCombinations({
      candidates,
      correlationMatrices,
      portfolio: basePortfolio,
      preferences: {
        slotsToFill: 2,
        diversifySectors: true,
        correlationPreference: -1,
        riskProfile: 'risk_off',
        maxSwingPool: true,
        correlationWindow: '6m',
      },
    });
    assert.ok(diversified.bestCombo);
    assert.deepEqual([...diversified.bestCombo.tickers].sort(), ['JNJ', 'META']);

    // 2. More Correlated (+1) + Sector Diversification OFF + Growth -> should favor high-correlation pair (AMD+META or AMD+IONQ) over low-correlation JNJ pairs
    const correlatedGrowth = rankPortfolioCombinations({
      candidates,
      correlationMatrices,
      portfolio: basePortfolio,
      preferences: {
        slotsToFill: 2,
        diversifySectors: false,
        correlationPreference: 1,
        riskProfile: 'growth',
        maxSwingPool: false,
        correlationWindow: '6m',
      },
    });
    assert.ok(correlatedGrowth.bestCombo);
    assert.ok(
      correlatedGrowth.bestCombo.avgPairwiseCorr !== null &&
        correlatedGrowth.bestCombo.avgPairwiseCorr >= 0.7,
      `Expected high-correlation pair, got ${correlatedGrowth.bestCombo.tickers.join('+')} (r=${correlatedGrowth.bestCombo.avgPairwiseCorr})`
    );
  });

  it('automatically counts active open real trades against remaining slots and penalizes active sector/correlation conflicts', () => {
    const portfolio = {
      config: {
        base_currency: 'USD',
        target_simultaneous_stocks: 2,
        swing_risk_per_trade_pct: 3,
        max_open_risk_pct: 8,
      },
      metrics: {
        baseCurrency: 'USD',
        totalCapital: 50000,
        swingTargetUsd: 27500,
        etfActualUsd: 15000,
      },
    };

    const activeHoldings = [
      {
        ticker: 'NVDA',
        sector: 'Technology',
        status: 'OPEN',
        is_demo: false,
        is_paper: false,
        remaining_shares: 100,
        entry_price: 120,
        stop_loss_price: 108,
        beta_1y: 1.7,
        fx_rate_to_base: 1,
      },
    ];

    const candidates = [
      {
        ticker: 'AMD',
        sector: 'Technology',
        currentPrice: 140,
        currency: 'USD',
        fxRateToBase: 1,
        marketCapM: 200000,
        beta1y: 1.6,
        analystRating: 'Strong Buy',
        rsi14: 38,
        below3Ema: true,
      },
      {
        ticker: 'JNJ',
        sector: 'Healthcare',
        currentPrice: 155,
        currency: 'USD',
        fxRateToBase: 1,
        marketCapM: 350000,
        beta1y: 1.2,
        analystRating: 'Strong Buy',
        rsi14: 38,
        below3Ema: true,
      },
    ];

    const correlationMatrices = {
      '6m': {
        window: '6m',
        tickers: ['AMD', 'JNJ', 'NVDA'],
        cells: {
          AMD: { AMD: { r: 1, overlapDays: 120 }, JNJ: { r: 0.1, overlapDays: 120 }, NVDA: { r: 0.88, overlapDays: 120 } },
          JNJ: { AMD: { r: 0.1, overlapDays: 120 }, JNJ: { r: 1, overlapDays: 120 }, NVDA: { r: 0.05, overlapDays: 120 } },
          NVDA: { AMD: { r: 0.88, overlapDays: 120 }, JNJ: { r: 0.05, overlapDays: 120 }, NVDA: { r: 1, overlapDays: 120 } },
        },
      },
    };

    const result = rankPortfolioCombinations({
      candidates,
      activeHoldings,
      correlationMatrices,
      portfolio,
      preferences: {
        diversifySectors: true,
        correlationPreference: -1,
      },
    });

    assert.equal(result.remainingSlots, 1);
    assert.equal(result.slotsToFill, 1);
    assert.deepEqual(result.bestCombo.tickers, ['JNJ']);
    assert.deepEqual(result.evaluations.AMD.conflictingOpenTickers, ['NVDA']);

    // Bearish Accumulation should heavily penalize readiness
    const bearishEval = evaluateCandidateSetup(candidates[1], {
      market_structure: 'BEARISH_ACCUM',
      bounce_5pct_confirmed: false,
    });
    assert.equal(bearishEval.isBearish, true);
    assert.ok(bearishEval.readinessScore < result.evaluations.JNJ.readinessScore - 20);
  });
});
