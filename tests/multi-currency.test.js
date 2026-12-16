import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

// Isolate SQLite and uploads into a disposable temp directory BEFORE importing server modules
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtj-multicurrency-test-'));
process.env.WTJ_DATA_DIR = tempDataDir;

const { createApp } = await import('../server/index.js');
const { db } = await import('../server/db.js');
const { parseFlexXml, reconcileFlexData, stripExchangeSuffix } = await import('../server/services/ibkrFlex.js');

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

function resetDb(totalCapital = 10000, baseCurrency = 'CHF') {
  db.exec(
    'DELETE FROM monthly_notes; DELETE FROM trade_executions; DELETE FROM trades; DELETE FROM etf_holdings; DELETE FROM portfolio_config;'
  );
  const now = '2026-12-13T10:00:00.000Z';
  db.prepare(
    `INSERT INTO portfolio_config (
      id, total_capital, base_currency, swing_target_pct, etf_target_pct, cash_target_pct, base_max_pos_pct,
      swing_risk_per_trade_pct, target_simultaneous_stocks, onboarding_completed, updated_at
    ) VALUES (1, ?, ?, 55, 30, 15, 60, 3, 4, 1, ?)`
  ).run(totalCapital, baseCurrency, now);
}

describe('Multi-Currency Portfolio, Trades, ETFs & IBKR Sync', () => {
  beforeEach(() => {
    resetDb(10000, 'CHF');
  });

  after(() => {
    try {
      db.close();
    } catch {
      // Ignore already closed
    }
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  });

  it('converts mixed CHF + USD trades and ETFs into base_currency for portfolio metrics and rejects invalid currencies', async () => {
    const srv = await startTestServer();
    try {
      // Reject malformed base_currency
      const badRes = await fetch(`${srv.baseUrl}/api/portfolio/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_currency: 'INVALID' }),
      });
      assert.equal(badRes.status, 400);

      // Add CHF ETF (CHDVD.SW = CHF 1,500) + USD ETF (VOO = $1,000 @ 0.88 CHF/USD = CHF 880)
      const etf1 = await fetch(`${srv.baseUrl}/api/portfolio/etfs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticker: 'CHDVD.SW', name: 'Swiss Dividend', currency: 'CHF', value_usd: 1500 }),
      });
      assert.equal(etf1.status, 201);

      const etf2 = await fetch(`${srv.baseUrl}/api/portfolio/etfs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticker: 'VOO',
          name: 'S&P 500',
          currency: 'USD',
          fx_rate_to_base: 0.88,
          value_usd: 1000,
        }),
      });
      assert.equal(etf2.status, 201);

      // Add CHF swing (IDIA.SW = CHF 1,000) + USD swing (AMD = $2,000 @ 0.88 = CHF 1,760)
      const t1 = await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticker: 'IDIA.SW',
          sector: 'Biotech',
          currency: 'CHF',
          fx_rate_to_base: 1,
          entry_price: 4.0,
          position_size_usd: 1000,
          stop_loss_price: 3.8,
        }),
      });
      assert.equal(t1.status, 201);
      const t1Data = await t1.json();
      assert.equal(t1Data.currency, 'CHF');
      assert.equal(t1Data.fx_rate_to_base, 1);

      const t2 = await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticker: 'AMD',
          sector: 'Semis',
          currency: 'USD',
          fx_rate_to_base: 0.88,
          entry_price: 100,
          position_size_usd: 2000,
          stop_loss_price: 92,
        }),
      });
      assert.equal(t2.status, 201);
      const t2Data = await t2.json();
      assert.equal(t2Data.currency, 'USD');
      assert.equal(t2Data.fx_rate_to_base, 0.88);
      assert.equal(t2Data.shares, 20);

      const portfolio = await (await fetch(`${srv.baseUrl}/api/portfolio`)).json();
      assert.equal(portfolio.config.base_currency, 'CHF');
      assert.equal(portfolio.metrics.baseCurrency, 'CHF');
      // ETF total = 1500 + 880 = 2380 CHF
      assert.equal(portfolio.metrics.etfActualUsd, 2380);
      // Swing deployed = 1000 + 1760 = 2760 CHF
      assert.equal(portfolio.metrics.swingDeployedUsd, 2760);
      // Swing target = 5500 CHF -> available = 5500 - 2760 = 2740 CHF
      assert.equal(portfolio.metrics.swingAvailableUsd, 2740);
      // Cash actual = 10000 - 2760 - 2380 = 4860 CHF
      assert.equal(portfolio.metrics.cashActualUsd, 4860);
    } finally {
      await srv.close();
    }
  });

  it('syncs IBKR baseCurrency and preserves native prices + fx_rate_to_base for mixed USD/CHF positions', () => {
    resetDb(5000, 'USD');

    const xml = `
      <FlexQueryResponse>
        <FlexStatement accountId="U7654321" currency="CHF" fromDate="20261201" toDate="20261213">
          <AccountInformation accountId="U7654321" currency="CHF" />
          <EquitySummaryByReportDateInBase reportDate="20261213" total="5220" cash="1980" />
          <OpenPositions>
            <OpenPosition assetCategory="STK" symbol="CHDVD" description="Swiss Dividend ETF" currency="CHF" fxRateToBase="1" levelOfDetail="SUMMARY" reportDate="20261213" position="20" markPrice="50" costBasisPrice="48" positionValue="1000" costBasisMoney="960" />
            <OpenPosition assetCategory="STK" symbol="VOO" description="Vanguard S&amp;P 500" currency="USD" fxRateToBase="0.88" levelOfDetail="SUMMARY" reportDate="20261213" position="2" markPrice="500" costBasisPrice="490" positionValue="1000" costBasisMoney="980" />
            <OpenPosition assetCategory="STK" symbol="IDIA" description="Idorsia Ltd" currency="CHF" fxRateToBase="1" levelOfDetail="SUMMARY" reportDate="20261213" position="200" markPrice="4.20" costBasisPrice="4.00" positionValue="840" costBasisMoney="800" />
            <OpenPosition assetCategory="STK" symbol="AMD" description="AMD Inc" currency="USD" fxRateToBase="0.88" levelOfDetail="SUMMARY" reportDate="20261213" position="10" markPrice="125" costBasisPrice="120" positionValue="1250" costBasisMoney="1200" />
          </OpenPositions>
          <Trades />
        </FlexStatement>
      </FlexQueryResponse>
    `;

    const parsed = parseFlexXml(xml);
    assert.equal(parsed.baseCurrency, 'CHF');

    const result = reconcileFlexData(
      db,
      parsed,
      { etfTickers: ['CHDVD', 'VOO'], syncCapital: true, importClosedTrades: true },
      { dryRun: false }
    );
    assert.equal(result.baseCurrency, 'CHF');

    const cfg = db.prepare('SELECT * FROM portfolio_config WHERE id = 1').get();
    assert.equal(cfg.base_currency, 'CHF');
    assert.equal(cfg.total_capital, 5220);

    const amd = db.prepare("SELECT * FROM trades WHERE ticker = 'AMD'").get();
    assert.equal(amd.currency, 'USD');
    assert.equal(amd.fx_rate_to_base, 0.88);
    assert.equal(amd.entry_price, 120);
    assert.equal(amd.current_price, 125);
    assert.equal(amd.position_size_usd, 1200);

    const idia = db.prepare("SELECT * FROM trades WHERE ticker = 'IDIA'").get();
    assert.equal(idia.currency, 'CHF');
    assert.equal(idia.fx_rate_to_base, 1);
    assert.equal(idia.entry_price, 4);

    const voo = db.prepare("SELECT * FROM etf_holdings WHERE ticker = 'VOO'").get();
    assert.equal(voo.currency, 'USD');
    assert.equal(voo.fx_rate_to_base, 0.88);
    assert.equal(voo.value_usd, 1000);
  });

  it('preserves base_currency and per-trade/ETF currency + FX across backup export and import', async () => {
    const srv = await startTestServer();
    try {
      await fetch(`${srv.baseUrl}/api/portfolio/etfs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticker: 'VOO', name: 'VOO', currency: 'USD', fx_rate_to_base: 0.88, value_usd: 1000 }),
      });
      await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticker: 'IDIA.SW',
          sector: 'Biotech',
          currency: 'CHF',
          fx_rate_to_base: 1,
          entry_price: 4,
          position_size_usd: 800,
          stop_loss_price: 3.8,
        }),
      });
      await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticker: 'AMD',
          sector: 'Semis',
          currency: 'USD',
          fx_rate_to_base: 0.88,
          entry_price: 100,
          position_size_usd: 1000,
          stop_loss_price: 92,
        }),
      });

      const exported = await (await fetch(`${srv.baseUrl}/api/backup/export`)).text();
      resetDb(99999, 'USD');

      const restoreRes = await fetch(`${srv.baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: exported,
      });
      assert.equal(restoreRes.status, 200);

      const portfolio = await (await fetch(`${srv.baseUrl}/api/portfolio`)).json();
      assert.equal(portfolio.config.base_currency, 'CHF');
      assert.equal(portfolio.etfs[0].currency, 'USD');
      assert.equal(portfolio.etfs[0].fx_rate_to_base, 0.88);
      assert.equal(portfolio.metrics.etfActualUsd, 880);
      assert.equal(portfolio.metrics.swingDeployedUsd, 1680);
    } finally {
      await srv.close();
    }
  });

  it('matches suffixed Yahoo ETF tickers (e.g. CHDVD.SW) against bare IBKR Flex symbols (CHDVD) without duplicating', () => {
    assert.equal(stripExchangeSuffix('CHDVD.SW'), 'CHDVD');
    assert.equal(stripExchangeSuffix('VWCE.DE'), 'VWCE');
    assert.equal(stripExchangeSuffix('CSPX.L'), 'CSPX');
    assert.equal(stripExchangeSuffix('BRK.B'), 'BRK.B');

    resetDb(10000, 'CHF');
    db.prepare(
      `INSERT INTO etf_holdings (ticker, name, currency, fx_rate_to_base, shares, avg_cost, value_usd, notes, updated_at)
       VALUES ('CHDVD.SW', 'iShares Swiss Dividend ETF', 'CHF', 1, 10, 70, 700, '', '2026-12-13T10:00:00.000Z')`
    ).run();

    const xml = `
      <FlexQueryResponse>
        <FlexStatements>
          <FlexStatement accountId="U9999999" fromDate="20261201" toDate="20261216">
            <EquitySummaryInBase>
              <EquitySummaryByReportDateInBase reportDate="20261216" total="10500" cash="9000" currency="CHF" />
            </EquitySummaryInBase>
            <OpenPositions>
              <OpenPosition levelOfDetail="SUMMARY" reportDate="20261216" symbol="CHDVD" description="ISHARES SWISS DIVIDEND" assetCategory="STK" position="20" markPrice="75" costBasisPrice="72" positionValue="1500" costBasisMoney="1440" currency="CHF" fxRateToBase="1" />
            </OpenPositions>
            <Trades>
              <Trade levelOfDetail="EXECUTION" tradeID="ETFSELL1" symbol="CHDVD" buySell="SELL" tradeDate="20261210" quantity="-2" tradePrice="74" fifoPnlRealized="8" currency="CHF" fxRateToBase="1" />
            </Trades>
          </FlexStatement>
        </FlexStatements>
      </FlexQueryResponse>
    `;

    const parsed = parseFlexXml(xml);
    const result = reconcileFlexData(db, parsed, {
      etfTickers: ['CHDVD.SW'],
      syncCapital: true,
      importClosedTrades: true,
    });

    assert.equal(result.etfsUpdated.length, 1);
    assert.equal(result.etfsUpdated[0].action, 'update');
    assert.equal(result.etfsUpdated[0].ticker, 'CHDVD.SW');
    assert.equal(result.openSwings.length, 0);
    assert.equal(result.closedSwings.length, 0);

    const etfs = db.prepare('SELECT * FROM etf_holdings').all();
    assert.equal(etfs.length, 1);
    assert.equal(etfs[0].ticker, 'CHDVD.SW');
    assert.equal(etfs[0].shares, 20);
    assert.equal(etfs[0].value_usd, 1500);
  });
});
