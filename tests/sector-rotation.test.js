import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ALL_SECTOR_ROTATION_ETFS,
  calcTimeframeReturns,
  matchSectorToSpdr,
  SECTOR_ROTATION_BENCHMARKS,
  SECTOR_ROTATION_RISK_OFF,
  SECTOR_ROTATION_RISK_ON,
  summarizeSectorRotation,
} from '../shared/sectorRotation.js';

describe('Sector Rotation Heatmap Engine (11 SPDRs + Benchmarks)', () => {
  it('defines exact 3 benchmarks, 7 Risk-On, and 4 Risk-Off ETFs', () => {
    assert.deepEqual(
      SECTOR_ROTATION_BENCHMARKS.map((t) => t.ticker),
      ['SPY', 'QQQ', 'IWM']
    );
    assert.deepEqual(
      SECTOR_ROTATION_RISK_ON.map((t) => t.ticker),
      ['XLK', 'XLY', 'XLC', 'XLF', 'XLI', 'XLE', 'XLB']
    );
    assert.deepEqual(
      SECTOR_ROTATION_RISK_OFF.map((t) => t.ticker),
      ['XLV', 'XLP', 'XLU', 'XLRE']
    );
    assert.equal(ALL_SECTOR_ROTATION_ETFS.length, 14);
  });

  it('maps Yahoo Finance and custom sector names to the right SPDR ETF', () => {
    assert.equal(matchSectorToSpdr('Technology'), 'XLK');
    assert.equal(matchSectorToSpdr('Semiconductors / AI'), 'XLK');
    assert.equal(matchSectorToSpdr('Consumer Cyclical'), 'XLY');
    assert.equal(matchSectorToSpdr('Communication Services'), 'XLC');
    assert.equal(matchSectorToSpdr('Financial Services'), 'XLF');
    assert.equal(matchSectorToSpdr('Industrials'), 'XLI');
    assert.equal(matchSectorToSpdr('Energy'), 'XLE');
    assert.equal(matchSectorToSpdr('Basic Materials'), 'XLB');
    assert.equal(matchSectorToSpdr('Healthcare'), 'XLV');
    assert.equal(matchSectorToSpdr('Consumer Defensive'), 'XLP');
    assert.equal(matchSectorToSpdr('Utilities'), 'XLU');
    assert.equal(matchSectorToSpdr('Real Estate'), 'XLRE');
    assert.equal(matchSectorToSpdr('XLK'), 'XLK');
    assert.equal(matchSectorToSpdr(''), null);
    assert.equal(matchSectorToSpdr('Unknown Misc'), null);
  });

  it('computes accurate 1D, 5D, and 1M percentage returns from daily closes', () => {
    // 25 trading days: index 24 is latest (110), index 23 is 1D base (100), index 19 is 5D base (105), index 3 is 1M base (90)
    const closes = Array.from({ length: 25 }, () => 100);
    closes[3] = 90;
    closes[19] = 105;
    closes[23] = 100;
    closes[24] = 110;

    const res = calcTimeframeReturns(closes, 110);
    assert.equal(res.price, 110);
    assert.equal(res.change1dPct, 10);
    assert.equal(res.change5dPct, 4.76);
    assert.equal(res.change1mPct, 22.22);
  });

  it('classifies Risk-On, Defensive (Risk-Off), and Mixed rotation regimes per timeframe', () => {
    const riskOnStrong = [
      { change1dPct: 1.4, change5dPct: 2.5, change1mPct: 6.0 },
      { change1dPct: 0.8, change5dPct: 1.5, change1mPct: 4.0 },
    ];
    const riskOffWeak = [
      { change1dPct: -0.4, change5dPct: -0.5, change1mPct: -1.0 },
      { change1dPct: -0.2, change5dPct: -0.1, change1mPct: 0.0 },
    ];

    const onSummary = summarizeSectorRotation(riskOnStrong, riskOffWeak, '1d');
    assert.equal(onSummary.regime, 'RISK_ON');
    assert.equal(onSummary.riskOnAvg, 1.1);
    assert.equal(onSummary.riskOffAvg, -0.3);
    assert.equal(onSummary.spread, 1.4);

    const defensiveSummary = summarizeSectorRotation(riskOffWeak, riskOnStrong, '5d');
    assert.equal(defensiveSummary.regime, 'RISK_OFF');

    const mixedSummary = summarizeSectorRotation(
      [{ change1dPct: 0.2, change5dPct: 0.2, change1mPct: 0.5 }],
      [{ change1dPct: 0.1, change5dPct: 0.1, change1mPct: 0.4 }],
      '1d'
    );
    assert.equal(mixedSummary.regime, 'MIXED');
  });
});
