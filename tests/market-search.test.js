import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeSearchQuotes, pickFallbackSymbol } from '../server/services/marketData.js';

describe('Yahoo Ticker Search & Exchange Suffix Fallback', () => {
  it('filters non-tradable quote types and deduplicates symbols', () => {
    const raw = [
      { symbol: 'IDIA.SW', longname: 'Idorsia Ltd', exchDisp: 'SWX', quoteType: 'EQUITY' },
      { symbol: 'idia.sw', shortname: 'Duplicate', exchDisp: 'SWX', quoteType: 'EQUITY' },
      { symbol: 'IDIA260116C00005000', shortname: 'Option', exchDisp: 'OPR', quoteType: 'OPTION' },
      { symbol: 'CHDVD.SW', shortname: 'iShares Swiss Dividend ETF', exchDisp: 'EBS', quoteType: 'ETF' },
    ];
    const results = normalizeSearchQuotes(raw);
    assert.deepEqual(results, [
      { symbol: 'IDIA.SW', name: 'Idorsia Ltd', exchange: 'SWX', type: 'EQUITY' },
      { symbol: 'CHDVD.SW', name: 'iShares Swiss Dividend ETF', exchange: 'EBS', type: 'ETF' },
    ]);
  });

  it('resolves bare international tickers to suffixed listings (e.g. IDIA -> IDIA.SW)', () => {
    const results = [
      { symbol: 'IDIA.SW', name: 'Idorsia Ltd', exchange: 'SWX', type: 'EQUITY' },
      { symbol: 'IDIA.F', name: 'Idorsia Ltd', exchange: 'FRA', type: 'EQUITY' },
    ];
    assert.equal(pickFallbackSymbol('IDIA', results, { allowFuzzy: false }), 'IDIA.SW');
    assert.equal(pickFallbackSymbol('IDIA', results, { allowFuzzy: true }), 'IDIA.SW');
  });

  it('only uses fuzzy name matching when allowFuzzy is enabled', () => {
    const results = [
      { symbol: 'IDIA.SW', name: 'Idorsia Ltd', exchange: 'SWX', type: 'EQUITY' },
    ];
    assert.equal(pickFallbackSymbol('IDORSIA', results, { allowFuzzy: false }), null);
    assert.equal(pickFallbackSymbol('IDORSIA', results, { allowFuzzy: true }), 'IDIA.SW');
  });
});
