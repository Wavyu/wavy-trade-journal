import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const {
  buildCalendarMonth,
  buildMonthActivityMap,
  buildRecentMonthsPnl,
} = await import('../client/src/lib/calendar.ts');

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
    current_price: 110,
    position_size_usd: 5000,
    shares: 50,
    remaining_shares: 50,
    market_cap_m: 3000000,
    beta_1y: 1.5,
    analyst_rating: 'Buy',
    rsi_14: 38,
    dd_score: 8,
    fear_greed_index: 40,
    entry_line_type: 'HTF_LTF_CONFLUENCE',
    htf_bounce_confirmed: true,
    ltf_confluence: true,
    no_body_cross_confirmed: true,
    historical_respects_count: 3,
    local_low_price: 96,
    bounce_5pct_confirmed: true,
    l1_price: 95,
    h1_price: 115,
    l2_price: 97,
    h2_price: 116,
    l3_price: 99,
    below_vrvp_poc: true,
    vrvp_poc_price: 108,
    below_3ema: true,
    market_structure: 'BULLISH_ACCUM',
    volume_absorption: true,
    ssl_sweep: true,
    clear_low_vol_setup: true,
    tp_safe_price: 112,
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
    is_demo: true,
    created_at: '2026-12-01T10:00:00.000Z',
    updated_at: '2026-12-01T10:00:00.000Z',
    executions: [],
    ...overrides,
  };
}

describe('Calendar sidebar & summary example trade preview', () => {
  it('excludes demo trades by default and populates sidebar/month summaries when includeDemo=true', () => {
    const trades = [
      makeTrade({
        id: 1,
        ticker: 'NVDA',
        status: 'PARTIAL',
        entry_date: '2026-12-02',
        shares: 40,
        remaining_shares: 20,
        entry_price: 100,
        current_price: 120,
        realized_pnl_usd: 300,
        is_demo: true,
      }),
      makeTrade({
        id: 2,
        ticker: 'SOFI',
        status: 'CLOSED',
        entry_date: '2026-11-10',
        exit_date: '2026-12-05',
        remaining_shares: 0,
        realized_pnl_usd: 750,
        realized_pnl_pct: 15,
        r_multiple: 2.5,
        exit_reason: '21 EMA Rule',
        is_demo: true,
      }),
    ];

    const realOnly = buildCalendarMonth(2026, 11, trades, {
      includeWeekends: true,
      todayIso: '2026-12-16',
      swingTargetUsd: 27500,
    });
    assert.equal(realOnly.summary.closedCount, 0);
    assert.equal(realOnly.summary.activeTradesInMonth.length, 0);
    assert.equal(realOnly.summary.realizedPnlUsd, 0);

    const withDemo = buildCalendarMonth(2026, 11, trades, {
      includeWeekends: true,
      todayIso: '2026-12-16',
      swingTargetUsd: 27500,
      includeDemo: true,
    });
    assert.equal(withDemo.summary.closedCount, 1);
    assert.equal(withDemo.summary.closedTrades[0].ticker, 'SOFI');
    assert.equal(withDemo.summary.realizedPnlUsd, 750);
    assert.equal(withDemo.summary.activeTradesInMonth.length, 1);
    assert.equal(withDemo.summary.activeTradesInMonth[0].ticker, 'NVDA');
    assert.equal(withDemo.summary.bestTrade?.ticker, 'SOFI');
    assert.equal(withDemo.summary.discipline.topExitReason?.reason, '21 EMA Rule');

    const recentDefault = buildRecentMonthsPnl(2026, 11, trades, 3);
    assert.equal(recentDefault[2].closedCount, 0);

    const recentDemo = buildRecentMonthsPnl(2026, 11, trades, 3, { includeDemo: true });
    assert.equal(recentDemo[2].closedCount, 1);
    assert.equal(recentDemo[2].realizedPnlUsd, 750);

    const activityDefault = buildMonthActivityMap(trades, '2026-12-16');
    assert.equal(activityDefault.byMonth.has('2026-12'), false);

    const activityDemo = buildMonthActivityMap(trades, '2026-12-16', { includeDemo: true });
    assert.equal(activityDemo.byMonth.get('2026-12')?.closedCount, 1);
    assert.equal(activityDemo.byMonth.get('2026-12')?.activeCount, 1);
  });
});
