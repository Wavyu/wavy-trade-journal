import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  calcBlackScholesPrice,
  calcOptionGamma,
  computeGammaExposure,
  sanitizeExpirationContracts,
  selectDefaultExpirations,
  solveImpliedVolatility,
} from '../shared/gammaExposure.js';

describe('Gamma Exposure (GEX) Black-Scholes & Wall Engine', () => {
  it('computes accurate Black-Scholes gamma and recovers IV via bisection', () => {
    // Classic textbook ATM check: S=100, K=100, T=0.25, r=0.05, q=0, sigma=0.20 -> Gamma ≈ 0.03910
    const gamma = calcOptionGamma(100, 100, 0.25, 0.05, 0, 0.2);
    assert.ok(Math.abs(gamma - 0.0391) < 0.0005, `Expected ~0.0391, got ${gamma}`);

    const callPrice = calcBlackScholesPrice('call', 100, 105, 0.25, 0.0425, 0, 0.42);
    const solvedCallIv = solveImpliedVolatility('call', callPrice, 100, 105, 0.25, 0.0425, 0);
    assert.ok(solvedCallIv !== null && Math.abs(solvedCallIv - 0.42) < 1e-4);

    const putPrice = calcBlackScholesPrice('put', 100, 95, 0.25, 0.0425, 0, 0.55);
    const solvedPutIv = solveImpliedVolatility('put', putPrice, 100, 95, 0.25, 0.0425, 0);
    assert.ok(solvedPutIv !== null && Math.abs(solvedPutIv - 0.55) < 1e-4);
  });

  it('repairs Yahoo Finance 0.00001 IV glitches from mid-price and falls back to ATM median IV', () => {
    const spot = 100;
    const timeYears = 30 / 365;
    const trueCallMid = calcBlackScholesPrice('call', spot, 105, timeYears, 0.0425, 0, 0.48);

    const { contracts, repairedCount } = sanitizeExpirationContracts(
      [
        { strike: 100, openInterest: 500, impliedVolatility: 0.40 },
        {
          strike: 105,
          openInterest: 400,
          impliedVolatility: 0.00001, // Yahoo after-hours glitch
          bid: trueCallMid - 0.05,
          ask: trueCallMid + 0.05,
        },
        {
          strike: 110,
          openInterest: 300,
          impliedVolatility: 0.00001, // No usable quote -> fallback to ATM median
          bid: 0,
          ask: 0,
          lastPrice: 0,
        },
      ],
      [],
      spot,
      timeYears,
      0.0425,
      0
    );

    assert.equal(contracts.length, 3);
    assert.equal(repairedCount, 2);

    const strike105 = contracts.find((c) => c.strike === 105);
    const strike110 = contracts.find((c) => c.strike === 110);
    assert.ok(Math.abs(strike105.iv - 0.48) < 0.01, `Expected ~0.48, got ${strike105.iv}`);
    assert.ok(strike110.iv >= 0.35 && strike110.iv <= 0.50, `Expected ATM fallback IV, got ${strike110.iv}`);
  });

  it('identifies Call Wall, Put Wall, and spot-sweep Gamma Flip accurately', () => {
    const nowMs = Date.UTC(2026, 0, 1, 15, 0, 0);
    const exp1 = Math.floor(Date.UTC(2026, 0, 16, 0, 0, 0) / 1000);
    const exp2 = Math.floor(Date.UTC(2026, 1, 20, 0, 0, 0) / 1000);

    const result = computeGammaExposure({
      ticker: 'AMD',
      spotPrice: 100,
      currency: 'USD',
      allExpirationEpochs: [exp1, exp2],
      expirations: [
        {
          expirationEpoch: exp1,
          calls: [
            { strike: 95, openInterest: 300, volume: 120, impliedVolatility: 0.4 },
            { strike: 100, openInterest: 1500, volume: 640, impliedVolatility: 0.38 },
            { strike: 105, openInterest: 4500, volume: 1800, impliedVolatility: 0.36 },
            { strike: 110, openInterest: 9000, volume: 5200, impliedVolatility: 0.35 }, // Heavy Call Wall
          ],
          puts: [
            { strike: 90, openInterest: 8500, volume: 4100, impliedVolatility: 0.44 }, // Heavy Put Wall
            { strike: 95, openInterest: 3500, volume: 950, impliedVolatility: 0.41 },
            { strike: 100, openInterest: 1200, volume: 310, impliedVolatility: 0.39 },
            { strike: 105, openInterest: 400, volume: 90, impliedVolatility: 0.37 },
          ],
        },
        {
          expirationEpoch: exp2,
          calls: [{ strike: 110, openInterest: 2000, volume: 800, impliedVolatility: 0.36 }],
          puts: [{ strike: 90, openInterest: 2500, volume: 900, impliedVolatility: 0.43 }],
        },
      ],
      nowMs,
    });

    assert.equal(result.available, true);
    assert.equal(result.callWall, 110);
    assert.equal(result.putWall, 90);
    assert.ok(result.gammaFlip !== null, 'Expected a zero-gamma flip crossing');
    assert.ok(
      result.gammaFlip > 90 && result.gammaFlip < 110,
      `Expected gammaFlip between Put Wall (90) and Call Wall (110), got ${result.gammaFlip}`
    );
    assert.equal(result.usedExpirations.length, 2);
    const row90 = result.strikes.find((s) => s.strike === 90);
    const row100 = result.strikes.find((s) => s.strike === 100);
    const row110 = result.strikes.find((s) => s.strike === 110);
    assert.ok(row90 && row90.putGex < 0 && row90.putVolume === 5000);
    assert.ok(row110 && row110.callGex > 0 && row110.callVolume === 6000);
    assert.ok(
      row100 &&
        row100.aggregateGex === Math.abs(row100.callGex) + Math.abs(row100.putGex) &&
        row100.aggregateGex > Math.abs(row100.netGex)
    );
  });

  it('returns null gammaFlip when exposure is strictly one-sided and available:false when empty', () => {
    const nowMs = Date.UTC(2026, 0, 1, 15, 0, 0);
    const exp1 = Math.floor(Date.UTC(2026, 0, 16, 0, 0, 0) / 1000);

    const callsOnly = computeGammaExposure({
      ticker: 'TEST',
      spotPrice: 50,
      allExpirationEpochs: [exp1],
      expirations: [
        {
          expirationEpoch: exp1,
          calls: [
            { strike: 50, openInterest: 1000, impliedVolatility: 0.4 },
            { strike: 55, openInterest: 2000, impliedVolatility: 0.4 },
          ],
          puts: [],
        },
      ],
      nowMs,
    });
    assert.equal(callsOnly.available, true);
    assert.equal(callsOnly.gammaFlip, null);
    assert.equal(callsOnly.regime, 'POSITIVE');
    assert.equal(callsOnly.putWall, null);
    assert.equal(callsOnly.callWall, 55);

    const nonOptionable = computeGammaExposure({
      ticker: 'IDIA.SW',
      spotPrice: 2.15,
      currency: 'CHF',
      expirations: [],
      allExpirationEpochs: [],
      nowMs,
    });
    assert.equal(nonOptionable.available, false);
    assert.equal(nonOptionable.strikes.length, 0);
  });

  it('selects up to 4 nearest upcoming expirations and ignores expired dates', () => {
    const nowMs = Date.UTC(2026, 0, 10, 15, 0, 0);
    const past = Math.floor(Date.UTC(2026, 0, 2, 0, 0, 0) / 1000);
    const e1 = Math.floor(Date.UTC(2026, 0, 16, 0, 0, 0) / 1000);
    const e2 = Math.floor(Date.UTC(2026, 0, 23, 0, 0, 0) / 1000);
    const e3 = Math.floor(Date.UTC(2026, 1, 20, 0, 0, 0) / 1000);
    const e4 = Math.floor(Date.UTC(2026, 2, 20, 0, 0, 0) / 1000);
    const e5 = Math.floor(Date.UTC(2026, 3, 17, 0, 0, 0) / 1000);

    const selected = selectDefaultExpirations([e5, past, e3, e1, e2, e4, e1], nowMs, 4);
    assert.deepEqual(selected, [e1, e2, e3, e4]);
  });
});
