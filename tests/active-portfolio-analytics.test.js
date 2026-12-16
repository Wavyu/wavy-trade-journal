import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

// Isolate SQLite into a disposable temp directory BEFORE importing server modules
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtj-analytics-test-'));
process.env.APEXSWING_DATA_DIR = tempDataDir;

const { createApp } = await import('../server/index.js');
const { db } = await import('../server/db.js');
const { evaluatePreTradeGuardrails } = await import('../client/src/lib/strategy.ts');
const {
  estimateIbkrCommission,
} = await import('../shared/ibkrCommission.js');
const {
  calcBenchmarkComparison,
  calcCostAndTurnoverStats,
  calcHoldingWindowBuckets,
  calcIndependentBreadth,
  calcPearsonCorrelation,
  calcPortfolioRiskExposure,
  calcSignalScorecard,
  calcZonePredictionAccuracy,
  findClosestPriorBenchmarkClose,
} = await import('../shared/portfolioAnalytics.js');

function startTestServer() {
  const app = createApp();
  const server = http.createServer(app);
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res) => server.close(() => res())),
      });
    });
    server.on('error', reject);
  });
}

function resetDb() {
  db.exec(
    'DELETE FROM benchmark_prices; DELETE FROM monthly_notes; DELETE FROM trade_executions; DELETE FROM trades; DELETE FROM etf_holdings; DELETE FROM portfolio_config;'
  );
  const now = '2026-12-15T10:00:00.000Z';
  db.prepare(
    `INSERT INTO portfolio_config (
      id, total_capital, base_currency, swing_target_pct, etf_target_pct, cash_target_pct,
      base_max_pos_pct, swing_risk_per_trade_pct, target_simultaneous_stocks,
      benchmark_ticker, max_open_risk_pct, onboarding_completed, updated_at
    ) VALUES (1, 100000, 'USD', 55, 30, 15, 60, 3, 4, 'SPY', 12, 1, ?)`
  ).run(now);
}

function makeForm(overrides = {}) {
  return {
    ticker: 'TEST',
    company_name: 'Test Corp',
    currency: 'USD',
    fx_rate_to_base: 1,
    sector: 'Technology',
    correlation_group: '',
    timeframe: '4H+1D',
    entry_date: '2026-11-02',
    entry_price: 100,
    planned_entry_price: 99,
    current_price: 100,
    position_size_usd: 10000,
    fees_usd: 5,
    market_cap_m: 2000,
    beta_1y: 1.5,
    analyst_rating: 'Strong Buy',
    rsi_14: 38,
    dd_score: 7,
    fear_greed_index: 42,
    entry_line_type: 'HTF_LTF_CONFLUENCE',
    htf_bounce_confirmed: true,
    ltf_confluence: true,
    no_body_cross_confirmed: true,
    historical_respects_count: 3,
    local_low_price: 92,
    bounce_5pct_confirmed: true,
    l1_price: null,
    h1_price: null,
    l2_price: null,
    h2_price: null,
    l3_price: null,
    below_vrvp_poc: true,
    vrvp_poc_price: 115,
    below_3ema: true,
    market_structure: 'BULLISH_ACCUM',
    volume_absorption: true,
    ssl_sweep: false,
    clear_low_vol_setup: true,
    tp_safe_price: 120,
    tp_max_price: 130,
    stop_loss_price: 90,
    secondary_ltf_stop_price: null,
    ema10_under_2days: false,
    ema21_failed_close: false,
    ema50_hit_magnet: false,
    sold_too_early: false,
    reversed_after_exit: false,
    dd_notes: '',
    reddit_key_stats: '',
    team_checked: true,
    lessons_learned: '',
    entry_chart_path: null,
    exit_chart_path: null,
    is_demo: false,
    ...overrides,
  };
}

describe('Active Portfolio Management Upgrades', () => {
  beforeEach(() => {
    resetDb();
  });

  after(() => {
    try {
      db.close();
    } catch {
      // Ignore already closed
    }
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  });

  it('computes weighted portfolio beta, combined stop risk (ignoring trailing stops above entry), and matches Pre-trade projection with Portfolio API', async () => {
    const srv = await startTestServer();
    try {
      // Add $30,000 ETF holding (beta 1.0)
      await fetch(`${srv.baseUrl}/api/portfolio/etfs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticker: 'VOO', name: 'Vanguard S&P 500', value_usd: 30000 }),
      });

      // Lower max_open_risk_pct to 5% on $55,000 swing pool ($2,750 max combined stop risk)
      const cfgRes = await fetch(`${srv.baseUrl}/api/portfolio/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ max_open_risk_pct: 5, benchmark_ticker: 'qqq' }),
      });
      assert.equal(cfgRes.status, 200);
      const cfgData = await cfgRes.json();
      assert.equal(cfgData.config.benchmark_ticker, 'QQQ');
      assert.equal(cfgData.metrics.benchmarkTicker, 'QQQ');
      assert.equal(cfgData.metrics.maxOpenRiskPct, 5);

      // Invalid benchmark ticker & out-of-range max_open_risk_pct rejected
      const badBenchRes = await fetch(`${srv.baseUrl}/api/portfolio/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ benchmark_ticker: 'INVALID TICKER!' }),
      });
      assert.equal(badBenchRes.status, 400);

      const badRiskRes = await fetch(`${srv.baseUrl}/api/portfolio/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ max_open_risk_pct: 80 }),
      });
      assert.equal(badRiskRes.status, 400);

      // Trade 1: $10,000 at entry 100, trailing stop locked ABOVE entry at 105 -> 0 downside stop risk, beta 1.2
      await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          makeForm({
            ticker: 'LOCKED',
            entry_price: 100,
            stop_loss_price: 105,
            position_size_usd: 10000,
            beta_1y: 1.2,
          })
        ),
      });

      const portfolioBeforeSecond = await (await fetch(`${srv.baseUrl}/api/portfolio`)).json();
      assert.equal(portfolioBeforeSecond.metrics.totalOpenRiskUsd, 0);
      assert.equal(portfolioBeforeSecond.metrics.weightedSwingBeta, 1.2);
      // (10,000 * 1.2 + 30,000 * 1.0) / 100,000 = 0.42
      assert.equal(portfolioBeforeSecond.metrics.totalPortfolioBeta, 0.42);

      // Trade 2: $20,000 at entry 100, stop 85 (15% stop = $3,000 risk -> 5.45% of $55k swing pool > 5% cap), beta 1.8
      const activeTrades = await (await fetch(`${srv.baseUrl}/api/trades`)).json();
      const secondForm = makeForm({
        ticker: 'RISKY',
        sector: 'Energy',
        entry_price: 100,
        stop_loss_price: 85,
        position_size_usd: 20000,
        beta_1y: 1.8,
      });

      const preTrade = evaluatePreTradeGuardrails(secondForm, portfolioBeforeSecond, activeTrades);
      const openRiskItem = preTrade.items.find((i) => i.id === 'portfolio_open_risk');
      assert.ok(openRiskItem);
      assert.equal(openRiskItem.severity, 'warning');
      assert.equal(preTrade.projectedOpenRiskUsd, 3000);
      assert.equal(preTrade.projectedOpenRiskPct, 5.45);
      // Weighted swing beta: (10,000 * 1.2 + 20,000 * 1.8) / 30,000 = 1.60
      assert.equal(preTrade.projectedSwingBeta, 1.6);
      // Total portfolio beta: (48,000 + 30,000) / 100,000 = 0.78
      assert.equal(preTrade.projectedTotalPortfolioBeta, 0.78);

      // Save Trade 2 and confirm /api/portfolio reports the exact same numbers
      const createRes = await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(secondForm),
      });
      assert.equal(createRes.status, 201);

      const portfolioAfter = await (await fetch(`${srv.baseUrl}/api/portfolio`)).json();
      assert.equal(portfolioAfter.metrics.totalOpenRiskUsd, preTrade.projectedOpenRiskUsd);
      assert.equal(portfolioAfter.metrics.totalOpenRiskPct, preTrade.projectedOpenRiskPct);
      assert.equal(portfolioAfter.metrics.weightedSwingBeta, preTrade.projectedSwingBeta);
      assert.equal(portfolioAfter.metrics.totalPortfolioBeta, preTrade.projectedTotalPortfolioBeta);
      assert.equal(portfolioAfter.metrics.openRiskExceeded, true);
    } finally {
      await srv.close();
    }
  });

  it('computes benchmark alpha, weekend lookback, Information Ratio, and serves cached SQLite benchmark_prices offline', async () => {
    const nowIso = new Date().toISOString();
    const insertPrice = db.prepare(
      'INSERT INTO benchmark_prices (ticker, trade_date, close, updated_at) VALUES (?, ?, ?, ?)'
    );
    // Friday close before weekend entry on 2026-10-03 (Saturday)
    insertPrice.run('SPY', '2026-10-02', 500, nowIso);
    insertPrice.run('SPY', '2026-10-16', 525, nowIso); // +5.0%
    insertPrice.run('SPY', '2026-11-02', 525, nowIso);
    insertPrice.run('SPY', '2026-11-16', 546, nowIso); // +4.0%
    insertPrice.run('SPY', '2026-11-20', 550, nowIso);
    insertPrice.run('SPY', '2026-12-04', 561, nowIso); // +2.0%

    const srv = await startTestServer();
    try {
      const benchRes = await fetch(
        `${srv.baseUrl}/api/market/benchmark?ticker=SPY&from=2026-10-02&to=2026-12-04`
      );
      assert.equal(benchRes.status, 200);
      const benchJson = await benchRes.json();
      assert.equal(benchJson.ticker, 'SPY');
      assert.equal(benchJson.cached, true);
      assert.equal(benchJson.points.length, 6);

      assert.equal(findClosestPriorBenchmarkClose(benchJson.points, '2026-10-03'), 500);
      assert.equal(findClosestPriorBenchmarkClose(benchJson.points, '2026-08-01'), null);

      const trades = [
        {
          id: 1,
          entry_date: '2026-10-03', // looks back to 2026-10-02 (500)
          exit_date: '2026-10-16', // 525 (+5%)
          position_size_usd: 10000,
          realized_pnl_usd: 1200, // +12% gross, -10 fees = +11.9% net
          fees_usd: 10,
          beta_1y: 1.5, // alpha = 11.9 - 1.5 * 5 = +4.4%
          fx_rate_to_base: 1,
        },
        {
          id: 2,
          entry_date: '2026-11-02', // 525
          exit_date: '2026-11-16', // 546 (+4%)
          position_size_usd: 10000,
          realized_pnl_usd: 900, // +9% net
          fees_usd: 0,
          beta_1y: 1.25, // alpha = 9 - 1.25 * 4 = +4.0%
          fx_rate_to_base: 1,
        },
        {
          id: 3,
          entry_date: '2026-11-20', // 550
          exit_date: '2026-12-04', // 561 (+2%)
          position_size_usd: 10000,
          realized_pnl_usd: 800, // +8% net
          fees_usd: 0,
          beta_1y: 1.0, // alpha = 8 - 1.0 * 2 = +6.0%
          fx_rate_to_base: 1,
        },
      ];

      const cmp = calcBenchmarkComparison(trades, benchJson.points, 100000);
      assert.equal(cmp.matchedCount, 3);
      assert.equal(cmp.byTradeId[1].benchmarkReturnPct, 5);
      assert.equal(cmp.byTradeId[1].activeReturnPct, 6.9);
      assert.equal(cmp.byTradeId[1].betaAdjustedAlphaPct, 4.4);
      assert.equal(cmp.byTradeId[2].betaAdjustedAlphaPct, 4);
      assert.equal(cmp.byTradeId[3].betaAdjustedAlphaPct, 6);
      assert.equal(cmp.beatBenchmarkRatePct, 100);
      assert.equal(cmp.positiveAlphaRatePct, 100);
      assert.equal(cmp.isSampleReliable, false); // < 15
      assert.ok(cmp.tStat !== null && cmp.tStat > 0);
      assert.ok(cmp.informationRatio !== null && cmp.informationRatio > 0);
      // Cumulative benchmark P&L on $10k stakes: 500 + 400 + 200 = 1100 -> 101100
      assert.deepEqual(cmp.benchmarkEquityCurve, [100500, 100900, 101100]);
    } finally {
      await srv.close();
    }
  });

  it('computes Signal Scorecard (Pearson IC), Holding Window buckets, and Independent Breadth accurately', () => {
    // Perfect positive correlation for DD score and lower RSI (higher -rsi_14)
    const closed = [
      {
        id: 1,
        status: 'CLOSED',
        sector: 'Tech',
        correlation_group: 'AI',
        entry_date: '2026-10-01',
        exit_date: '2026-10-02', // 1 day -> <3d
        entry_price: 100,
        local_low_price: 94,
        dd_score: 4,
        rsi_14: 48,
        beta_1y: 1.2,
        historical_respects_count: 1,
        htf_bounce_confirmed: true,
        ltf_confluence: false,
        no_body_cross_confirmed: false,
        bounce_5pct_confirmed: true,
        below_vrvp_poc: false,
        below_3ema: false,
        volume_absorption: false,
        clear_low_vol_setup: false,
        realized_pnl_usd: -200,
        realized_pnl_pct: -2,
        r_multiple: -0.5,
        fees_usd: 0,
      },
      {
        id: 2,
        status: 'CLOSED',
        sector: 'Tech',
        correlation_group: 'AI',
        entry_date: '2026-10-01',
        exit_date: '2026-10-10', // 9 days -> 3-14d; overlaps trade 1 in same sector+group!
        entry_price: 100,
        local_low_price: 93,
        dd_score: 6,
        rsi_14: 40,
        beta_1y: 1.4,
        historical_respects_count: 3,
        htf_bounce_confirmed: true,
        ltf_confluence: true,
        no_body_cross_confirmed: true,
        bounce_5pct_confirmed: true,
        below_vrvp_poc: true,
        below_3ema: false,
        volume_absorption: false,
        clear_low_vol_setup: false,
        realized_pnl_usd: 500,
        realized_pnl_pct: 5,
        r_multiple: 1.0,
        fees_usd: 0,
      },
      {
        id: 3,
        status: 'CLOSED',
        sector: 'Healthcare',
        correlation_group: '',
        entry_date: '2026-10-05',
        exit_date: '2026-10-25', // 20 days -> 15-45d
        entry_price: 100,
        local_low_price: 92,
        dd_score: 8,
        rsi_14: 34,
        beta_1y: 1.6,
        historical_respects_count: 4,
        htf_bounce_confirmed: true,
        ltf_confluence: true,
        no_body_cross_confirmed: true,
        bounce_5pct_confirmed: true,
        below_vrvp_poc: true,
        below_3ema: true,
        volume_absorption: true,
        clear_low_vol_setup: false,
        realized_pnl_usd: 1000,
        realized_pnl_pct: 10,
        r_multiple: 2.0,
        fees_usd: 0,
      },
      {
        id: 4,
        status: 'CLOSED',
        sector: 'Tech',
        correlation_group: 'AI',
        entry_date: '2026-11-01',
        exit_date: '2026-12-25', // 54 days -> >45d; does NOT overlap trades 1/2
        entry_price: 100,
        local_low_price: 90,
        dd_score: 10,
        rsi_14: 28,
        beta_1y: 1.8,
        historical_respects_count: 5,
        htf_bounce_confirmed: true,
        ltf_confluence: true,
        no_body_cross_confirmed: true,
        bounce_5pct_confirmed: true,
        below_vrvp_poc: true,
        below_3ema: true,
        volume_absorption: true,
        clear_low_vol_setup: true,
        realized_pnl_usd: 1500,
        realized_pnl_pct: 15,
        r_multiple: 3.0,
        fees_usd: 0,
      },
    ];

    assert.equal(calcPearsonCorrelation([1, 2, 3], [2, 4, 6]), 1);
    const scorecard = calcSignalScorecard(closed);
    const ddRow = scorecard.find((r) => r.key === 'dd_score');
    const rsiRow = scorecard.find((r) => r.key === 'rsi_oversold');
    assert.ok(ddRow && rsiRow);
    assert.ok(ddRow.icR > 0.99);
    assert.ok(rsiRow.icR > 0.99);
    assert.equal(ddRow.verdict, 'Strong');
    assert.equal(ddRow.reliable, false);

    const buckets = calcHoldingWindowBuckets(closed);
    assert.equal(buckets.find((b) => b.key === 'under_3d').trades, 1);
    assert.equal(buckets.find((b) => b.key === 'core_3_14d').trades, 1);
    assert.equal(buckets.find((b) => b.key === 'extended_15_45d').trades, 1);
    assert.equal(buckets.find((b) => b.key === 'over_45d').trades, 1);

    const breadth = calcIndependentBreadth(closed);
    assert.equal(breadth.totalTrades, 4);
    // Trades 1 & 2 overlap in Tech/AI -> 1 bet; Trade 3 (Healthcare) -> 1 bet; Trade 4 (later Tech/AI) -> 1 bet
    assert.equal(breadth.independentBets, 3);
    assert.equal(breadth.overlapCount, 1);
  });

  it('tracks fees, slippage, IBKR ibCommission (without double-counting), and preserves new fields across backup export/import', async () => {
    const srv = await startTestServer();
    try {
      // 1) Manual trade lifecycle with entry fee, partial exit fee, close fee, and planned entry slippage
      const createRes = await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          makeForm({
            ticker: 'MSFT',
            entry_price: 102,
            planned_entry_price: 100, // +2% slippage
            position_size_usd: 10200,
            fees_usd: 4.5,
          })
        ),
      });
      assert.equal(createRes.status, 201);
      const created = await createRes.json();
      assert.equal(created.fees_usd, 4.5);
      assert.equal(created.planned_entry_price, 100);

      const partialRes = await fetch(`${srv.baseUrl}/api/trades/${created.id}/partial-exit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          execution_date: '2026-11-10',
          price: 112,
          pct_of_remaining: 50,
          fees_usd: 2.25,
        }),
      });
      assert.equal(partialRes.status, 200);
      const partialData = await partialRes.json();
      assert.equal(partialData.fees_usd, 6.75);
      assert.equal(partialData.executions[0].fees_usd, 2.25);

      const closeRes = await fetch(`${srv.baseUrl}/api/trades/${created.id}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          exit_date: '2026-11-20',
          exit_price: 112,
          exit_reason: '21 EMA Rule',
          sold_too_early: false,
          reversed_after_exit: false,
          lessons_learned: 'Clean exit',
          exit_fees_usd: 2.25,
        }),
      });
      assert.equal(closeRes.status, 200);
      const closed = await closeRes.json();
      assert.equal(closed.fees_usd, 9);
      assert.equal(closed.realized_pnl_usd, 1000); // gross preserved

      const costs = calcCostAndTurnoverStats([closed], [closed], 55000);
      assert.equal(costs.totalGrossPnlBase, 1000);
      assert.equal(costs.totalFeesBase, 9);
      assert.equal(costs.totalNetPnlBase, 991);
      assert.equal(costs.avgSlippagePct, 2);

      // 2) IBKR Flex XML import with ibCommission on open + closed positions (re-importing same XML does NOT double count)
      const flexXml = `
        <FlexQueryResponse>
          <FlexStatements>
            <FlexStatement accountId="U9999999" fromDate="20261101" toDate="20261215" currency="USD">
              <EquitySummaryInBase>
                <EquitySummaryByReportDateInBase reportDate="20261215" total="100000" cash="40000" currency="USD" />
              </EquitySummaryInBase>
              <OpenPositions>
                <OpenPosition symbol="NVDA" description="NVIDIA Corp" currency="USD" fxRateToBase="1"
                  position="50" costBasisPrice="130" costBasisMoney="6500" markPrice="140" positionValue="7000" levelOfDetail="SUMMARY" />
              </OpenPositions>
              <Trades>
                <Trade tradeID="IB100" symbol="NVDA" description="NVIDIA Corp" currency="USD" fxRateToBase="1"
                  buySell="BUY" openCloseIndicator="O" tradeDate="20261201" quantity="50" tradePrice="130" ibCommission="-3.50" />
                <Trade tradeID="IB200" symbol="AMD" description="AMD" currency="USD" fxRateToBase="1"
                  buySell="BUY" openCloseIndicator="O" tradeDate="20261105" quantity="100" tradePrice="140" ibCommission="-4.00" />
                <Trade tradeID="IB201" symbol="AMD" description="AMD" currency="USD" fxRateToBase="1"
                  buySell="SELL" openCloseIndicator="C" tradeDate="20261118" quantity="100" tradePrice="155" fifoPnlRealized="1500" cost="-14000" ibCommission="-4.50" />
              </Trades>
            </FlexStatement>
          </FlexStatements>
        </FlexQueryResponse>
      `;

      const sync1 = await fetch(`${srv.baseUrl}/api/ibkr/import-xml`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ xml: flexXml, syncCapital: false, importClosedTrades: true }),
      });
      assert.equal(sync1.status, 200);

      // Re-run identical XML import — must not double-count IBKR commissions
      const sync2 = await fetch(`${srv.baseUrl}/api/ibkr/import-xml`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ xml: flexXml, syncCapital: false, importClosedTrades: true }),
      });
      assert.equal(sync2.status, 200);

      const tradesAfterIbkr = await (await fetch(`${srv.baseUrl}/api/trades`)).json();
      const nvda = tradesAfterIbkr.find((t) => t.ticker === 'NVDA');
      const amd = tradesAfterIbkr.find((t) => t.ticker === 'AMD');
      assert.ok(nvda && amd);
      assert.equal(nvda.fees_usd, 3.5);
      assert.equal(amd.fees_usd, 8.5); // 4.00 buy + 4.50 sell

      // 3) Backup export/import roundtrip preserves benchmark_ticker, max_open_risk_pct, fees_usd, planned_entry_price
      await fetch(`${srv.baseUrl}/api/portfolio/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ benchmark_ticker: 'VOO', max_open_risk_pct: 9.5 }),
      });

      const exportedNdjson = await (await fetch(`${srv.baseUrl}/api/backup/export`)).text();
      await fetch(`${srv.baseUrl}/api/portfolio/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ benchmark_ticker: 'SPY', max_open_risk_pct: 12 }),
      });
      await fetch(`${srv.baseUrl}/api/trades/${created.id}`, { method: 'DELETE' });

      const restoreRes = await fetch(`${srv.baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: exportedNdjson,
      });
      assert.equal(restoreRes.status, 200);

      const restoredPortfolio = await (await fetch(`${srv.baseUrl}/api/portfolio`)).json();
      assert.equal(restoredPortfolio.config.benchmark_ticker, 'VOO');
      assert.equal(restoredPortfolio.config.max_open_risk_pct, 9.5);

      const restoredTrades = await (await fetch(`${srv.baseUrl}/api/trades`)).json();
      const restoredMsft = restoredTrades.find((t) => t.ticker === 'MSFT');
      assert.ok(restoredMsft);
      assert.equal(restoredMsft.fees_usd, 9);
      assert.equal(restoredMsft.planned_entry_price, 100);
      assert.equal(restoredMsft.executions[0].fees_usd, 2.25);

      // 4) Legacy backup without new fields falls back cleanly
      const legacyPayload = {
        version: 1,
        exported_at: '2026-12-01T00:00:00.000Z',
        portfolio_config: {
          id: 1,
          total_capital: 25000,
          swing_target_pct: 55,
          etf_target_pct: 30,
          cash_target_pct: 15,
          base_max_pos_pct: 60,
        },
        etf_holdings: [],
        trades: [],
        trade_executions: [],
        monthly_notes: [],
        images: {},
      };
      const legacyRes = await fetch(`${srv.baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(legacyPayload),
      });
      assert.equal(legacyRes.status, 200);
      const afterLegacy = await (await fetch(`${srv.baseUrl}/api/portfolio`)).json();
      assert.equal(afterLegacy.config.benchmark_ticker, 'SPY');
      assert.equal(afterLegacy.config.max_open_risk_pct, 12);
    } finally {
      await srv.close();
    }
  });

  it('estimates IBKR commissions across Tiered/Fixed markets and lets IBKR Flex sync override estimated fees', async () => {
    // 1) Estimator unit checks across US, CH, EU markets
    assert.equal(estimateIbkrCommission({ shares: 50, tradeValue: 5000, currency: 'USD', plan: 'tiered' }).fee, 0.35);
    assert.equal(estimateIbkrCommission({ shares: 500, tradeValue: 20000, currency: 'USD', plan: 'tiered' }).fee, 1.75);
    assert.equal(estimateIbkrCommission({ shares: 50, tradeValue: 5000, currency: 'USD', plan: 'fixed' }).fee, 1.0);
    assert.equal(estimateIbkrCommission({ shares: 500, tradeValue: 20000, currency: 'USD', plan: 'fixed' }).fee, 2.5);
    assert.equal(estimateIbkrCommission({ shares: 1, tradeValue: 20, currency: 'USD', plan: 'tiered' }).fee, 0.2); // 1% cap
    assert.equal(estimateIbkrCommission({ shares: 100, tradeValue: 2000, currency: 'CHF', ticker: 'NESN.SW', plan: 'tiered' }).fee, 1.5);
    assert.equal(estimateIbkrCommission({ shares: 100, tradeValue: 2000, currency: 'CHF', ticker: 'NESN.SW', plan: 'fixed' }).fee, 5.0);
    assert.equal(estimateIbkrCommission({ shares: 100, tradeValue: 2000, currency: 'EUR', ticker: 'SAP.DE', plan: 'tiered' }).fee, 1.25);
    assert.equal(estimateIbkrCommission({ shares: 100, tradeValue: 2000, currency: 'EUR', ticker: 'SAP.DE', plan: 'fixed' }).fee, 3.0);
    // Value-only fallback when entry_price hasn't been entered yet (shares: 0)
    assert.equal(estimateIbkrCommission({ shares: 0, tradeValue: 2500, currency: 'USD', plan: 'tiered' }).fee, 0.35);
    assert.equal(estimateIbkrCommission({ shares: 0, tradeValue: 2500, currency: 'USD', plan: 'fixed' }).fee, 1.0);
    assert.equal(estimateIbkrCommission({ shares: 0, tradeValue: 2500, currency: 'CHF', ticker: 'NESN.SW', plan: 'tiered' }).fee, 1.5);
    assert.equal(estimateIbkrCommission({ shares: 0, tradeValue: 2500, currency: 'CHF', ticker: 'NESN.SW', plan: 'fixed' }).fee, 5.0);
    assert.equal(estimateIbkrCommission({ shares: 0, tradeValue: 2500, currency: 'EUR', ticker: 'SAP.DE', plan: 'tiered' }).fee, 1.25);
    assert.equal(estimateIbkrCommission({ shares: 0, tradeValue: 2500, currency: 'EUR', ticker: 'SAP.DE', plan: 'fixed' }).fee, 3.0);
    // Scales up with order value past minimum on SIX/EUR
    assert.equal(estimateIbkrCommission({ shares: 0, tradeValue: 5000, currency: 'CHF', ticker: 'NESN.SW', plan: 'tiered' }).fee, 2.5);

    const srv = await startTestServer();
    try {
      // 2) Manual open trade logged with estimated fee (1.30, fees_estimated = true)
      const openEstRes = await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          makeForm({
            ticker: 'AAPL',
            entry_date: '2026-12-01',
            entry_price: 200,
            position_size_usd: 10000,
            fees_usd: 1.3,
            fees_estimated: true,
          })
        ),
      });
      assert.equal(openEstRes.status, 201);
      const openEstTrade = await openEstRes.json();
      assert.equal(openEstTrade.fees_usd, 1.3);
      assert.equal(openEstTrade.fees_estimated, true);

      // Second manual open trade with estimated fee (1.50) that will be closed via IBKR sync
      const closeEstRes = await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          makeForm({
            ticker: 'META',
            sector: 'Communication Services',
            entry_date: '2026-11-10',
            entry_price: 500,
            position_size_usd: 5000,
            fees_usd: 1.5,
            fees_estimated: true,
          })
        ),
      });
      assert.equal(closeEstRes.status, 201);

      // 3) Sync IBKR Flex XML: actual commission must REPLACE estimated fees (not add to them)
      const flexXml = `
        <FlexQueryResponse>
          <FlexStatements>
            <FlexStatement accountId="U9999999" fromDate="20261101" toDate="20261215" currency="USD">
              <EquitySummaryInBase>
                <EquitySummaryByReportDateInBase reportDate="20261215" total="100000" cash="40000" currency="USD" />
              </EquitySummaryInBase>
              <OpenPositions>
                <OpenPosition symbol="AAPL" description="Apple Inc" currency="USD" fxRateToBase="1"
                  position="50" costBasisPrice="200" costBasisMoney="10000" markPrice="210" positionValue="10500" levelOfDetail="SUMMARY" />
              </OpenPositions>
              <Trades>
                <Trade tradeID="IB_AAPL_1" symbol="AAPL" description="Apple Inc" currency="USD" fxRateToBase="1"
                  buySell="BUY" openCloseIndicator="O" tradeDate="20261201" quantity="50" tradePrice="200" ibCommission="-0.38" />
                <Trade tradeID="IB_META_1" symbol="META" description="Meta Platforms" currency="USD" fxRateToBase="1"
                  buySell="BUY" openCloseIndicator="O" tradeDate="20261110" quantity="10" tradePrice="500" ibCommission="-0.40" />
                <Trade tradeID="IB_META_2" symbol="META" description="Meta Platforms" currency="USD" fxRateToBase="1"
                  buySell="SELL" openCloseIndicator="C" tradeDate="20261125" quantity="10" tradePrice="540" fifoPnlRealized="400" cost="-5000" ibCommission="-0.45" />
              </Trades>
            </FlexStatement>
          </FlexStatements>
        </FlexQueryResponse>
      `;

      const sync1 = await fetch(`${srv.baseUrl}/api/ibkr/import-xml`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ xml: flexXml, syncCapital: false, importClosedTrades: true }),
      });
      assert.equal(sync1.status, 200);

      // Re-sync identical XML to ensure idempotency
      const sync2 = await fetch(`${srv.baseUrl}/api/ibkr/import-xml`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ xml: flexXml, syncCapital: false, importClosedTrades: true }),
      });
      assert.equal(sync2.status, 200);

      const trades = await (await fetch(`${srv.baseUrl}/api/trades`)).json();
      const aapl = trades.find((t) => t.ticker === 'AAPL');
      const meta = trades.find((t) => t.ticker === 'META');
      assert.ok(aapl && meta);
      assert.equal(aapl.fees_usd, 0.38);
      assert.equal(aapl.fees_estimated, false);
      assert.equal(meta.fees_usd, 0.85);
      assert.equal(meta.fees_estimated, false);

      // 4) Backup export/import preserves fees_estimated flag
      await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          makeForm({
            ticker: 'ESTBAK',
            sector: 'Industrials',
            fees_usd: 2.1,
            fees_estimated: true,
          })
        ),
      });
      const ndjson = await (await fetch(`${srv.baseUrl}/api/backup/export`)).text();
      await fetch(`${srv.baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: ndjson,
      });
      const restored = await (await fetch(`${srv.baseUrl}/api/trades`)).json();
      const estBak = restored.find((t) => t.ticker === 'ESTBAK');
      assert.ok(estBak);
      assert.equal(estBak.fees_usd, 2.1);
      assert.equal(estBak.fees_estimated, true);
    } finally {
      await srv.close();
    }
  });

  it('computes TP zone prediction accuracy (including partial scale-out hits) and L3 / bounce rebound accuracy', () => {
    const sampleTrades = [
      {
        id: 1,
        ticker: 'SOFI',
        status: 'CLOSED',
        currency: 'USD',
        entry_date: '2026-10-01',
        exit_date: '2026-10-12',
        entry_price: 10,
        exit_price: 11, // final exit +10%, but partial scale-out reached $12 (TP Safe)
        realized_pnl_usd: 150,
        realized_pnl_pct: 15,
        position_size_usd: 1000,
        vrvp_poc_price: 11, // +10% predicted -> hit
        tp_safe_price: 12, // +20% predicted -> hit via partial exit at 12
        tp_max_price: 14, // +40% predicted -> not hit
        l3_price: 9.5,
        local_low_price: 9.4, // -1.05% vs L3 -> nailed (±3%)
        exit_reason: '21 EMA Rule',
        executions: [{ execution_type: 'PARTIAL_EXIT', price: 12 }],
      },
      {
        id: 2,
        ticker: 'NVDA',
        status: 'CLOSED',
        currency: 'USD',
        entry_date: '2026-10-15',
        exit_date: '2026-10-30',
        entry_price: 100,
        exit_price: 130, // +30%
        realized_pnl_usd: 300,
        realized_pnl_pct: 30,
        position_size_usd: 1000,
        vrvp_poc_price: 115, // +15% -> hit
        tp_safe_price: 125, // +25% -> hit
        tp_max_price: 135, // +35% -> not hit
        l3_price: 90,
        local_low_price: 94.5, // +5.0% vs L3 -> early
        exit_reason: 'TP Safe 50%',
        executions: [],
      },
      {
        id: 3,
        ticker: 'AMD',
        status: 'CLOSED',
        currency: 'USD',
        entry_date: '2026-11-01',
        exit_date: '2026-11-10',
        entry_price: 100,
        exit_price: 92, // -8%
        realized_pnl_usd: -80,
        realized_pnl_pct: -8,
        position_size_usd: 1000,
        vrvp_poc_price: 108, // +8% -> loss
        tp_safe_price: 115, // +15% -> loss
        tp_max_price: 125, // +25% -> loss
        l3_price: 95,
        local_low_price: 89.3, // -6.0% vs L3 -> overshot
        exit_reason: 'Stop Loss',
        executions: [],
      },
      {
        id: 4,
        ticker: 'SOFI',
        status: 'OPEN',
        currency: 'USD',
        entry_date: '2026-12-01',
        entry_price: 10.4,
        position_size_usd: 1000,
        realized_pnl_usd: 0,
        l3_price: 10,
        local_low_price: 10, // +4% entry bounce -> early (<5%), 0% L3 miss -> nailed
        executions: [],
      },
    ];

    const closed = sampleTrades.filter((t) => t.status === 'CLOSED');
    const res = calcZonePredictionAccuracy(sampleTrades, closed);

    // TP Safe: 2/3 hit (SOFI via partial exit @ 12, NVDA @ 130)
    assert.equal(res.tpZones.safe.count, 3);
    assert.equal(res.tpZones.safe.hitCount, 2);
    assert.equal(res.tpZones.safe.hitRatePct, 66.7);
    assert.equal(res.tpZones.safe.points[0].statusBucket, 'hit');
    assert.equal(res.tpZones.safe.points[2].statusBucket, 'loss');
    assert.ok(res.tpZones.safe.forecastIc !== null && res.tpZones.safe.forecastIc > 0.9);

    // VRVP POC: 2/3 hit
    assert.equal(res.tpZones.poc.hitCount, 2);
    // TP Max: 0/3 hit
    assert.equal(res.tpZones.max.hitCount, 0);

    // L3 Rebound across all 4 trades: 2 nailed (SOFI #1 -1.05%, SOFI #4 0%), 1 early (+5%), 1 overshot (-6%)
    assert.equal(res.rebound.l3.count, 4);
    assert.equal(res.rebound.l3.within3PctCount, 2);
    assert.equal(res.rebound.l3.within3PctRate, 50);
    assert.equal(res.rebound.l3.biasLabel, 'Spot on'); // avg (-1.05 + 5 - 6 + 0)/4 = -0.51%
    assert.equal(res.rebound.l3.points[3].label, 'SOFI #2');

    // Entry Bounce across all 4 trades:
    // #1: (10 - 9.4)/9.4 = +6.38% (sweet_spot)
    // #2: (100 - 94.5)/94.5 = +5.82% (sweet_spot)
    // #3: (100 - 89.3)/89.3 = +11.98% (chased)
    // #4: (10.4 - 10)/10 = +4.0% (early)
    assert.equal(res.rebound.bounce.count, 4);
    assert.equal(res.rebound.bounce.confirmedCount, 3);
    assert.equal(res.rebound.bounce.confirmedRatePct, 75);
    assert.equal(res.rebound.bounce.sweetSpotCount, 2);
    assert.equal(res.rebound.bounce.sweetSpotRatePct, 50);
  });
});
