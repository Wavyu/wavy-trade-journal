import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

// Isolate SQLite and uploads into a disposable temp directory BEFORE importing server modules
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtj-sizing-test-'));
process.env.APEXSWING_DATA_DIR = tempDataDir;

const { createApp } = await import('../server/index.js');
const { db } = await import('../server/db.js');
const { evaluatePreTradeGuardrails } = await import('../client/src/lib/strategy.ts');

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

function resetConfigAndTrades() {
  db.exec(
    'DELETE FROM monthly_notes; DELETE FROM trade_executions; DELETE FROM trades; DELETE FROM etf_holdings; DELETE FROM portfolio_config;'
  );
  const now = '2026-12-13T10:00:00.000Z';
  db.prepare(
    `INSERT INTO portfolio_config (
      id, total_capital, swing_target_pct, etf_target_pct, cash_target_pct, base_max_pos_pct,
      swing_risk_per_trade_pct, target_simultaneous_stocks, onboarding_completed, updated_at
    ) VALUES (1, 50000, 55, 30, 15, 60, 3, 4, 1, ?)`
  ).run(now);
}

describe('Configurable Risk & Simultaneous Stock Sizing', () => {
  beforeEach(() => {
    resetConfigAndTrades();
  });

  after(() => {
    try {
      db.close();
    } catch {
      // Ignore already closed
    }
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  });

  it('updates swing_risk_per_trade_pct and target_simultaneous_stocks and validates ranges', async () => {
    const srv = await startTestServer();
    try {
      const initialRes = await fetch(`${srv.baseUrl}/api/portfolio`);
      assert.equal(initialRes.status, 200);
      const initial = await initialRes.json();
      assert.equal(initial.config.swing_risk_per_trade_pct, 3);
      assert.equal(initial.config.target_simultaneous_stocks, 4);
      assert.equal(initial.metrics.swingRiskPerTradePct, 3);
      assert.equal(initial.metrics.targetSimultaneousStocks, 4);

      const updateRes = await fetch(`${srv.baseUrl}/api/portfolio/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          swing_risk_per_trade_pct: 4.5,
          target_simultaneous_stocks: 5,
        }),
      });
      assert.equal(updateRes.status, 200);
      const updated = await updateRes.json();
      assert.equal(updated.config.swing_risk_per_trade_pct, 4.5);
      assert.equal(updated.config.target_simultaneous_stocks, 5);
      assert.equal(updated.metrics.swingRiskPerTradePct, 4.5);
      assert.equal(updated.metrics.targetSimultaneousStocks, 5);

      const badRiskRes = await fetch(`${srv.baseUrl}/api/portfolio/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ swing_risk_per_trade_pct: 0.1 }),
      });
      assert.equal(badRiskRes.status, 400);

      const badStocksRes = await fetch(`${srv.baseUrl}/api/portfolio/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_simultaneous_stocks: 0 }),
      });
      assert.equal(badStocksRes.status, 400);

      const badMaxPosRes = await fetch(`${srv.baseUrl}/api/portfolio/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_max_pos_pct: 120 }),
      });
      assert.equal(badMaxPosRes.status, 400);
    } finally {
      await srv.close();
    }
  });

  it('uses configured swing_risk_per_trade_pct when checking oversizedPositions', async () => {
    const now = '2026-12-13T10:00:00.000Z';
    // Swing pool = $27,500. Position = $8,250 (30% of pool).
    // Beta 1.1 -> Beta stop 8%, entry 100 -> stop 90 (10% stop).
    // At 2% risk: maxAllowed = (2 / 10) * 100 = 20% -> oversized.
    // At 5% risk: maxAllowed = (5 / 10) * 100 = 50% -> NOT oversized.
    db.prepare(
      `INSERT INTO trades (
        id, ticker, company_name, sector, status, timeframe,
        entry_date, entry_price, current_price, position_size_usd, shares, remaining_shares,
        beta_1y, stop_loss_price, created_at, updated_at
      ) VALUES (1, 'AAPL', 'Apple Inc', 'Tech', 'OPEN', '1D',
        '2026-12-10', 100, 102, 8250, 82.5, 82.5, 1.1, 90, ?, ?)`
    ).run(now, now);

    const srv = await startTestServer();
    try {
      const lowRiskRes = await fetch(`${srv.baseUrl}/api/portfolio/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ swing_risk_per_trade_pct: 2 }),
      });
      assert.equal(lowRiskRes.status, 200);
      const lowRiskData = await lowRiskRes.json();
      assert.equal(lowRiskData.metrics.oversizedPositions.length, 1);
      assert.equal(lowRiskData.metrics.oversizedPositions[0].ticker, 'AAPL');
      assert.equal(lowRiskData.metrics.oversizedPositions[0].maxAllowedPct, 20);

      const highRiskRes = await fetch(`${srv.baseUrl}/api/portfolio/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ swing_risk_per_trade_pct: 5 }),
      });
      assert.equal(highRiskRes.status, 200);
      const highRiskData = await highRiskRes.json();
      assert.equal(highRiskData.metrics.oversizedPositions.length, 0);
    } finally {
      await srv.close();
    }
  });

  it('preserves new sizing config across backup export/import and falls back cleanly on legacy payloads', async () => {
    const srv = await startTestServer();
    try {
      await fetch(`${srv.baseUrl}/api/portfolio/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          swing_risk_per_trade_pct: 2.5,
          target_simultaneous_stocks: 6,
        }),
      });

      const exportRes = await fetch(`${srv.baseUrl}/api/backup/export`);
      assert.equal(exportRes.status, 200);
      const exportedNdjson = await exportRes.text();

      await fetch(`${srv.baseUrl}/api/portfolio/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          swing_risk_per_trade_pct: 3,
          target_simultaneous_stocks: 4,
        }),
      });

      const restoreRes = await fetch(`${srv.baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: exportedNdjson,
      });
      assert.equal(restoreRes.status, 200);

      const afterRestore = await (await fetch(`${srv.baseUrl}/api/portfolio`)).json();
      assert.equal(afterRestore.config.swing_risk_per_trade_pct, 2.5);
      assert.equal(afterRestore.config.target_simultaneous_stocks, 6);

      // Legacy v1.0.0 JSON payload without swing_risk_per_trade_pct / target_simultaneous_stocks
      const legacyPayload = {
        version: 1,
        exported_at: '2026-12-01T00:00:00.000Z',
        portfolio_config: {
          id: 1,
          total_capital: 40000,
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
      assert.equal(afterLegacy.config.total_capital, 40000);
      assert.equal(afterLegacy.config.swing_risk_per_trade_pct, 3);
      assert.equal(afterLegacy.config.target_simultaneous_stocks, 4);
    } finally {
      await srv.close();
    }
  });

  it('keeps Pre-trade guardrails and Portfolio oversizedPositions strictly in agreement across boundary cases', async () => {
    const srv = await startTestServer();
    try {
      const makeForm = (overrides) => ({
        ticker: 'TEST',
        company_name: 'Test Corp',
        currency: 'USD',
        fx_rate_to_base: 1,
        sector: 'Tech',
        correlation_group: '',
        timeframe: '4H+1D',
        entry_date: '2026-12-15',
        entry_price: 100,
        position_size_usd: 1846,
        market_cap_m: 1500,
        beta_1y: 1.2,
        analyst_rating: 'Strong Buy',
        rsi_14: 38,
        dd_score: 7,
        fear_greed_index: 40,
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
        stop_loss_price: 91.5,
        secondary_ltf_stop_price: null,
        ema10_under_2days: false,
        ema21_failed_close: false,
        ema50_hit_magnet: false,
        dd_notes: '',
        reddit_key_stats: '',
        team_checked: true,
        lessons_learned: '',
        entry_chart_path: null,
        exit_chart_path: null,
        is_demo: false,
        ...overrides,
      });

      const cases = [
        // Regression case from GitHub review: $10,000 swing pool, 20% base cap, beta 1.20, $1,846 position
        {
          name: '$10k pool / 20% cap / beta 1.20 / $1,846 at default 3% risk',
          config: { base_currency: 'USD', total_capital: 20000, swing_target_pct: 50, etf_target_pct: 35, cash_target_pct: 15, base_max_pos_pct: 20, swing_risk_per_trade_pct: 3 },
          form: makeForm({ ticker: 'BETA1', entry_price: 100, stop_loss_price: 91.5, beta_1y: 1.2, position_size_usd: 1846 }),
          fallbackStopPct: 8.5,
          expectedMaxPct: 20,
          expectedOversized: false,
        },
        // Same $1,846 position right above and right below the 0.1% tolerance band (beta 1.20 -> 8.5% beta stop)
        {
          name: '$10k pool / 20% cap / beta 1.20 / $1,846 at 1.56% risk (cap 18.4% + 0.1% -> OK)',
          config: { base_currency: 'USD', total_capital: 20000, swing_target_pct: 50, etf_target_pct: 35, cash_target_pct: 15, base_max_pos_pct: 20, swing_risk_per_trade_pct: 1.56 },
          form: makeForm({ ticker: 'BETA2', entry_price: 100, stop_loss_price: 91.5, beta_1y: 1.2, position_size_usd: 1846 }),
          fallbackStopPct: 8.5,
          expectedMaxPct: 18.4,
          expectedOversized: false,
        },
        {
          name: '$10k pool / 20% cap / beta 1.20 / $1,846 at 1.55% risk (cap 18.2% + 0.1% -> Oversized)',
          config: { base_currency: 'USD', total_capital: 20000, swing_target_pct: 50, etf_target_pct: 35, cash_target_pct: 15, base_max_pos_pct: 20, swing_risk_per_trade_pct: 1.55 },
          form: makeForm({ ticker: 'BETA3', entry_price: 100, stop_loss_price: 91.5, beta_1y: 1.2, position_size_usd: 1846 }),
          fallbackStopPct: 8.5,
          expectedMaxPct: 18.2,
          expectedOversized: true,
        },
        // Stop-loss 1-decimal rounding boundary (10.54% actual stop vs 10.5% slider display)
        {
          name: 'stop-loss 1-decimal rounding boundary ($100 -> $89.46, $2,865)',
          config: { base_currency: 'USD', total_capital: 20000, swing_target_pct: 50, etf_target_pct: 35, cash_target_pct: 15, base_max_pos_pct: 60, swing_risk_per_trade_pct: 3 },
          form: makeForm({ ticker: 'STOP1', entry_price: 100, stop_loss_price: 89.46, beta_1y: 1.1, position_size_usd: 2865 }),
          fallbackStopPct: 10.5,
          expectedMaxPct: 28.5,
          expectedOversized: true,
        },
        // Stop-loss 2-decimal rounding boundary (167 -> 147 = 11.9760479% vs 11.98%)
        {
          name: 'stop-loss 2-decimal rounding boundary ($167 -> $147, $2,515 OK)',
          config: { base_currency: 'USD', total_capital: 20000, swing_target_pct: 50, etf_target_pct: 35, cash_target_pct: 15, base_max_pos_pct: 60, swing_risk_per_trade_pct: 3 },
          form: makeForm({ ticker: 'STOP2', entry_price: 167, stop_loss_price: 147, beta_1y: 1.1, position_size_usd: 2515 }),
          fallbackStopPct: 12,
          expectedMaxPct: 25.1,
          expectedOversized: false,
        },
        {
          name: 'stop-loss 2-decimal rounding boundary ($167 -> $147, $2,525 Oversized)',
          config: { base_currency: 'USD', total_capital: 20000, swing_target_pct: 50, etf_target_pct: 35, cash_target_pct: 15, base_max_pos_pct: 60, swing_risk_per_trade_pct: 3 },
          form: makeForm({ ticker: 'STOP3', entry_price: 167, stop_loss_price: 147, beta_1y: 1.1, position_size_usd: 2525 }),
          fallbackStopPct: 12,
          expectedMaxPct: 25.1,
          expectedOversized: true,
        },
        // Cross-currency FX rounding parity (CHF base, USD trade)
        {
          name: 'cross-currency FX rounding parity (CHF base, USD trade within cap)',
          config: { base_currency: 'CHF', total_capital: 20000, swing_target_pct: 50, etf_target_pct: 35, cash_target_pct: 15, base_max_pos_pct: 20, swing_risk_per_trade_pct: 3 },
          form: makeForm({ ticker: 'FXOK', currency: 'USD', fx_rate_to_base: 0.8837, entry_price: 53.7, stop_loss_price: 49.1, beta_1y: 1.2, position_size_usd: 2265 }),
          fallbackStopPct: 8.5,
          expectedMaxPct: 20,
          expectedOversized: false,
        },
        {
          name: 'cross-currency FX rounding parity (CHF base, USD trade over cap)',
          config: { base_currency: 'CHF', total_capital: 20000, swing_target_pct: 50, etf_target_pct: 35, cash_target_pct: 15, base_max_pos_pct: 20, swing_risk_per_trade_pct: 3 },
          form: makeForm({ ticker: 'FXHI', currency: 'USD', fx_rate_to_base: 0.8837, entry_price: 53.7, stop_loss_price: 49.1, beta_1y: 1.2, position_size_usd: 2280 }),
          fallbackStopPct: 8.5,
          expectedMaxPct: 20,
          expectedOversized: true,
        },
      ];

      for (const tc of cases) {
        db.exec('DELETE FROM trade_executions; DELETE FROM trades;');
        const cfgRes = await fetch(`${srv.baseUrl}/api/portfolio/config`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(tc.config),
        });
        assert.equal(cfgRes.status, 200, tc.name);
        const portfolioBefore = await cfgRes.json();

        const preTrade = evaluatePreTradeGuardrails(tc.form, portfolioBefore, [], null, tc.fallbackStopPct);
        const sizingItem = preTrade.items.find((item) => item.id === 'sizing');
        assert.ok(sizingItem, `${tc.name}: sizing guardrail item should exist`);
        const preTradeOversized = sizingItem.severity === 'warning';

        const createRes = await fetch(`${srv.baseUrl}/api/trades`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(tc.form),
        });
        assert.equal(createRes.status, 201, tc.name);

        const portfolioAfter = await (await fetch(`${srv.baseUrl}/api/portfolio`)).json();
        const portfolioOversizedEntry = portfolioAfter.metrics.oversizedPositions.find(
          (p) => p.ticker === tc.form.ticker
        );
        const portfolioOversized = Boolean(portfolioOversizedEntry);

        assert.equal(preTrade.betaMaxPct, tc.expectedMaxPct, `${tc.name}: Pre-trade maxAllowedPct`);
        assert.equal(preTradeOversized, tc.expectedOversized, `${tc.name}: Pre-trade oversized verdict`);
        assert.equal(portfolioOversized, tc.expectedOversized, `${tc.name}: Portfolio oversized verdict`);
        assert.equal(
          preTradeOversized,
          portfolioOversized,
          `${tc.name}: Pre-trade and Portfolio must agree`
        );
        if (portfolioOversizedEntry) {
          assert.equal(
            portfolioOversizedEntry.maxAllowedPct,
            preTrade.betaMaxPct,
            `${tc.name}: Portfolio maxAllowedPct must equal Pre-trade betaMaxPct`
          );
        }
      }
    } finally {
      await srv.close();
    }
  });
});
