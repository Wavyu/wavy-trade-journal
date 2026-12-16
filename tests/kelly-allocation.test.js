import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const {
  buildActiveSwingStockSlices,
  buildCoreEtfSlices,
  buildKellyAllocationData,
  calcBaseSliceArc,
  calcSwingArcEndAngle,
} = await import('../client/src/lib/strategy.ts');

function makeTrade(overrides = {}) {
  return {
    id: 1,
    ticker: 'NVDA',
    company_name: 'NVIDIA Corp',
    currency: 'USD',
    fx_rate_to_base: 1,
    sector: 'Semiconductors',
    correlation_group: 'AI Compute',
    status: 'OPEN',
    timeframe: '4H',
    entry_date: '2026-12-01',
    entry_price: 100,
    current_price: 105,
    position_size_usd: 5000,
    shares: 50,
    remaining_shares: 50,
    market_cap_m: 3000000,
    beta_1y: 1.5,
    analyst_rating: 'Buy',
    rsi_14: 45,
    dd_score: 8,
    fear_greed_index: 40,
    entry_line_type: 'HTF_LTF_CONFLUENCE',
    htf_bounce_confirmed: true,
    ltf_confluence: true,
    no_body_cross_confirmed: true,
    historical_respects_count: 2,
    local_low_price: 98,
    bounce_5pct_confirmed: true,
    l1_price: 95,
    h1_price: 110,
    l2_price: 97,
    h2_price: 112,
    l3_price: 99,
    below_vrvp_poc: true,
    vrvp_poc_price: 108,
    below_3ema: true,
    market_structure: 'BULLISH_ACCUM',
    volume_absorption: true,
    ssl_sweep: false,
    clear_low_vol_setup: true,
    tp_safe_price: 110,
    tp_max_price: 120,
    stop_loss_price: 94,
    secondary_ltf_stop_price: null,
    ema10_under_2days: false,
    ema21_failed_close: false,
    ema50_hit_magnet: false,
    exit_date: null,
    exit_price: null,
    realized_pnl_usd: 0,
    realized_pnl_pct: 0,
    r_multiple: 0,
    exit_reason: null,
    sold_too_early: false,
    reversed_after_exit: false,
    dd_notes: '',
    reddit_key_stats: '',
    team_checked: true,
    lessons_learned: '',
    entry_chart_path: null,
    exit_chart_path: null,
    is_demo: false,
    created_at: '2026-12-01T10:00:00.000Z',
    updated_at: '2026-12-01T10:00:00.000Z',
    executions: [],
    ...overrides,
  };
}

describe('Kelly allocation swing stock subdivision', () => {
  it('groups real OPEN and PARTIAL trades by ticker in base currency and excludes demo/closed trades', () => {
    const trades = [
      makeTrade({ id: 1, ticker: 'nvda', status: 'OPEN', remaining_shares: 50, entry_price: 100, fx_rate_to_base: 1 }),
      makeTrade({ id: 2, ticker: 'NVDA', status: 'PARTIAL', remaining_shares: 25, entry_price: 120, fx_rate_to_base: 1 }),
      makeTrade({ id: 3, ticker: 'AAPL', status: 'OPEN', remaining_shares: 20, entry_price: 200, fx_rate_to_base: 0.9, sector: 'General' }),
      makeTrade({ id: 4, ticker: 'MSFT', status: 'CLOSED', remaining_shares: 0, entry_price: 300 }),
      makeTrade({ id: 5, ticker: 'TSLA', status: 'OPEN', remaining_shares: 10, entry_price: 250, is_demo: true }),
    ];

    const slices = buildActiveSwingStockSlices(trades);
    assert.equal(slices.length, 2);

    assert.equal(slices[0].name, 'NVDA');
    assert.equal(slices[0].value, 8000);
    assert.equal(slices[0].positionCount, 2);
    assert.equal(slices[0].sector, 'Semiconductors');
    assert.equal(slices[0].swingSharePct, 69);

    assert.equal(slices[1].name, 'AAPL');
    assert.equal(slices[1].value, 3600);
    assert.equal(slices[1].positionCount, 1);
    assert.equal(slices[1].sector, undefined);
    assert.equal(slices[1].swingSharePct, 31);
  });

  it('subdivides Active Swings when splitSwings=true and preserves Core ETFs and Cash / Reserve', () => {
    const metrics = {
      swingDeployedUsd: 11600,
      etfActualUsd: 15000,
      cashActualUsd: 23400,
    };
    const stockSlices = buildActiveSwingStockSlices([
      makeTrade({ id: 1, ticker: 'NVDA', remaining_shares: 80, entry_price: 100 }),
      makeTrade({ id: 2, ticker: 'AAPL', remaining_shares: 18, entry_price: 200 }),
    ]);

    const collapsed = buildKellyAllocationData(metrics, stockSlices, false);
    assert.deepEqual(
      collapsed.map((s) => [s.name, s.value, s.kind]),
      [
        ['Active Swings', 11600, 'swing_group'],
        ['Core ETFs', 15000, 'etf'],
        ['Cash / Reserve', 23400, 'cash'],
      ]
    );

    const expanded = buildKellyAllocationData(metrics, stockSlices, true);
    assert.deepEqual(
      expanded.map((s) => [s.name, s.value, s.kind]),
      [
        ['NVDA', 8000, 'swing_stock'],
        ['AAPL', 3600, 'swing_stock'],
        ['Core ETFs', 15000, 'etf'],
        ['Cash / Reserve', 23400, 'cash'],
      ]
    );
  });

  it('falls back to the single Active Swings slice when there are no active swing stocks', () => {
    const metrics = {
      swingDeployedUsd: 0,
      etfActualUsd: 15000,
      cashActualUsd: 35000,
    };
    const expanded = buildKellyAllocationData(metrics, [], true);
    assert.deepEqual(
      expanded.map((s) => [s.name, s.value, s.kind]),
      [
        ['Active Swings', 0, 'swing_group'],
        ['Core ETFs', 15000, 'etf'],
        ['Cash / Reserve', 35000, 'cash'],
      ]
    );
  });

  it('includes demo active trades only when includeDemo=true and computes exact swing arc endAngle', () => {
    const trades = [
      makeTrade({ id: 1, ticker: 'NVDA', status: 'OPEN', remaining_shares: 50, entry_price: 100, is_demo: false }),
      makeTrade({ id: 2, ticker: 'BTDR', status: 'OPEN', remaining_shares: 100, entry_price: 10, is_demo: true }),
    ];

    const realOnly = buildActiveSwingStockSlices(trades);
    assert.deepEqual(realOnly.map((s) => s.name), ['NVDA']);

    const withDemo = buildActiveSwingStockSlices(trades, { includeDemo: true });
    assert.deepEqual(withDemo.map((s) => [s.name, s.value]), [
      ['NVDA', 5000],
      ['BTDR', 1000],
    ]);

    // 55% of 50000 with 3 non-zero slices and paddingAngle=2 => 90 - 0.55 * (360 - 6) = -104.7
    assert.equal(calcSwingArcEndAngle(27500, 50000, 3, 2, 90), -104.7);
    assert.equal(calcSwingArcEndAngle(0, 50000, 2, 2, 90), 90);
  });

  it('aggregates Core ETFs by ticker in base currency and aligns ETF outer arc even when swings are 0', () => {
    const etfSlices = buildCoreEtfSlices([
      {
        id: 1,
        ticker: 'voo',
        name: 'Vanguard S&P 500 ETF',
        currency: 'USD',
        fx_rate_to_base: 0.9,
        shares: 10,
        avg_cost: 500,
        value_usd: 5000,
        value_base: 4500,
        notes: '',
        updated_at: '2026-12-01T00:00:00Z',
      },
      {
        id: 2,
        ticker: 'VXUS',
        name: 'Vanguard Total Intl',
        currency: 'USD',
        fx_rate_to_base: 0.9,
        shares: 20,
        avg_cost: 50,
        value_usd: 1000,
        notes: '',
        updated_at: '2026-12-01T00:00:00Z',
      },
    ]);

    assert.equal(etfSlices.length, 2);
    assert.equal(etfSlices[0].name, 'VOO');
    assert.equal(etfSlices[0].value, 4500);
    assert.equal(etfSlices[0].kind, 'etf_holding');
    assert.equal(etfSlices[0].etfSharePct, 83.3);
    assert.equal(etfSlices[1].name, 'VXUS');
    assert.equal(etfSlices[1].value, 900);
    assert.equal(etfSlices[1].etfSharePct, 16.7);

    const baseNoSwings = [
      { value: 0 },
      { value: 1500 },
      { value: 3500 },
    ];
    // 2 non-zero slices => realTotalAngle = 356; i=1 shifts start by paddingAngle=2 => 88
    // 1500 / 5000 * 356 = 106.8 => endAngle = 88 - 106.8 = -18.8
    assert.deepEqual(calcBaseSliceArc(baseNoSwings, 1, 2, 90), {
      startAngle: 88,
      endAngle: -18.8,
    });

    const splitBoth = buildKellyAllocationData(
      { swingDeployedUsd: 11600, etfActualUsd: 5400, cashActualUsd: 3000 },
      buildActiveSwingStockSlices([makeTrade({ id: 1, ticker: 'NVDA', remaining_shares: 116, entry_price: 100 })]),
      true,
      etfSlices,
      true
    );
    assert.deepEqual(
      splitBoth.map((s) => [s.name, s.kind]),
      [
        ['NVDA', 'swing_stock'],
        ['VOO', 'etf_holding'],
        ['VXUS', 'etf_holding'],
        ['Cash / Reserve', 'cash'],
      ]
    );
  });
});
