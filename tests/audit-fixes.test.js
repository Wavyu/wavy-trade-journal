import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

// Isolate SQLite into a disposable temp directory BEFORE importing server modules
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtj-audit-test-'));
process.env.WTJ_DATA_DIR = tempDataDir;

const { createApp } = await import('../server/index.js');
const { db } = await import('../server/db.js');
const { parseFlexXml, reconcileFlexData } = await import('../server/services/ibkrFlex.js');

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

function resetDb(totalCapital = 50000) {
  db.exec(
    'DELETE FROM monthly_notes; DELETE FROM trade_executions; DELETE FROM trades; DELETE FROM etf_holdings; DELETE FROM portfolio_config;'
  );
  const now = '2026-12-13T10:00:00.000Z';
  db.prepare(
    `INSERT INTO portfolio_config (
      id, total_capital, swing_target_pct, etf_target_pct, cash_target_pct, base_max_pos_pct,
      swing_risk_per_trade_pct, target_simultaneous_stocks, onboarding_completed, updated_at
    ) VALUES (1, ?, 55, 30, 15, 60, 3, 4, 1, ?)`
  ).run(totalCapital, now);
}

describe('Full App Audit Regression Tests', () => {
  beforeEach(() => {
    resetDb(50000);
  });

  after(() => {
    try {
      db.close();
    } catch {
      // Ignore already closed
    }
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  });

  it('validates trades PUT, locks entry/size after partial exit, clears lessons on close, and keeps trailing-stop R-multiple sane', async () => {
    const srv = await startTestServer();
    try {
      const createRes = await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticker: 'NVDA',
          sector: 'Semiconductors',
          entry_date: '2026-12-01',
          entry_price: 100,
          position_size_usd: 5000,
          stop_loss_price: 90,
          lessons_learned: 'Initial note to clear later',
        }),
      });
      assert.equal(createRes.status, 201);
      const created = await createRes.json();

      // Reject empty ticker or invalid numbers with 400 (not 500)
      const badPut = await fetch(`${srv.baseUrl}/api/trades/${created.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticker: '', entry_price: 'not-a-number' }),
      });
      assert.equal(badPut.status, 400);

      // Partial exit 50% at $120 -> +$500 realized
      const partialRes = await fetch(`${srv.baseUrl}/api/trades/${created.id}/partial-exit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ execution_date: '2026-12-05', price: 120, pct_of_remaining: 50 }),
      });
      assert.equal(partialRes.status, 200);
      const afterPartial = await partialRes.json();
      assert.equal(afterPartial.status, 'PARTIAL');
      assert.equal(afterPartial.realized_pnl_usd, 500);

      // Modifying entry_price or position_size_usd on a PARTIAL trade must return 400
      const lockedPut = await fetch(`${srv.baseUrl}/api/trades/${created.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entry_price: 105 }),
      });
      assert.equal(lockedPut.status, 400);

      // Moving stop_loss_price into profit ($110 > $100 entry) should still be allowed
      const trailPut = await fetch(`${srv.baseUrl}/api/trades/${created.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stop_loss_price: 110 }),
      });
      assert.equal(trailPut.status, 200);

      // Close at $130 with cleared lessons_learned = ""
      const closeRes = await fetch(`${srv.baseUrl}/api/trades/${created.id}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          exit_date: '2026-12-10',
          exit_price: 130,
          exit_reason: 'Stop Loss',
          lessons_learned: '',
        }),
      });
      assert.equal(closeRes.status, 200);
      const closed = await closeRes.json();
      assert.equal(closed.status, 'CLOSED');
      assert.equal(closed.lessons_learned, '');
      assert.equal(closed.realized_pnl_usd, 1250);
      // Trailing stop above entry uses 1% risk floor ($50) -> +25.00R (never negative or inverted)
      assert.ok(closed.r_multiple > 0);
    } finally {
      await srv.close();
    }
  });

  it('rejects negative allocation splits & ETF values, computes swingPoolUsedPct, and deduplicates case-insensitive correlation conflicts', async () => {
    const srv = await startTestServer();
    try {
      const badSplit = await fetch(`${srv.baseUrl}/api/portfolio/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          total_capital: 50000,
          swing_target_pct: 120,
          etf_target_pct: -10,
          cash_target_pct: -10,
        }),
      });
      assert.equal(badSplit.status, 400);

      const badEtf = await fetch(`${srv.baseUrl}/api/portfolio/etfs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticker: 'VOO', value_usd: -100 }),
      });
      assert.equal(badEtf.status, 400);

      // Two active trades with different casing ("Tech" vs "tech") + two with placeholder "Uncategorized"
      await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticker: 'AAPL', sector: 'Tech', entry_price: 100, position_size_usd: 13750 }),
      });
      await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticker: 'MSFT', sector: 'tech', entry_price: 100, position_size_usd: 13750 }),
      });
      await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticker: 'FOO', sector: 'Uncategorized', entry_price: 10, position_size_usd: 100, is_demo: true }),
      });

      const portfolio = await (await fetch(`${srv.baseUrl}/api/portfolio`)).json();
      assert.equal(portfolio.metrics.swingPoolUsedPct, 100);
      assert.equal(portfolio.metrics.swingAvailableUsd, 0);
      assert.equal(portfolio.metrics.correlationConflicts.length, 1);
      assert.deepEqual(portfolio.metrics.correlationConflicts[0].tickers.sort(), ['AAPL', 'MSFT']);
    } finally {
      await srv.close();
    }
  });

  it('loadDemo on a fresh $10k account does not inject $15k of permanent ETFs', async () => {
    resetDb(10000);
    const srv = await startTestServer();
    try {
      const demoRes = await fetch(`${srv.baseUrl}/api/backup/load-demo`, { method: 'POST' });
      assert.equal(demoRes.status, 200);

      const portfolio = await (await fetch(`${srv.baseUrl}/api/portfolio`)).json();
      assert.equal(portfolio.etfs.length, 0);
      assert.equal(portfolio.metrics.cashActualUsd, 10000);
    } finally {
      await srv.close();
    }
  });

  it('deduplicates IBKR OpenPosition SUMMARY/LOT & multi-day reportDate, preserves prior partial P&L on close, and logs partial sells on open positions', () => {
    const xml = `
      <FlexQueryResponse>
        <FlexStatement accountId="U1234567" fromDate="20261201" toDate="20261212">
          <EquitySummaryByReportDateInBase reportDate="20261212" total="52000" cash="20000" />
          <OpenPositions>
            <OpenPosition assetCategory="STK" symbol="AMD" description="AMD &amp; Co &#39;Inc&#39;" levelOfDetail="SUMMARY" reportDate="20261211" position="50" markPrice="120" costBasisPrice="100" positionValue="6000" costBasisMoney="5000" />
            <OpenPosition assetCategory="STK" symbol="AMD" description="AMD &amp; Co &#39;Inc&#39;" levelOfDetail="SUMMARY" reportDate="20261212" position="25" markPrice="125" costBasisPrice="100" positionValue="3125" costBasisMoney="2500" />
            <OpenPosition assetCategory="STK" symbol="AMD" description="AMD &amp; Co &#39;Inc&#39;" levelOfDetail="LOT" reportDate="20261212" position="25" markPrice="125" costBasisPrice="100" positionValue="3125" costBasisMoney="2500" />
          </OpenPositions>
          <Trades>
            <Trade assetCategory="STK" symbol="AMD" levelOfDetail="EXECUTION" buySell="SELL" openCloseIndicator="C" tradeDate="20261212" quantity="-25" tradePrice="124" fifoPnlRealized="600" tradeID="SELL-AMD-1" />
            <Trade assetCategory="STK" symbol="NVDA" levelOfDetail="EXECUTION" buySell="SELL" openCloseIndicator="C" tradeDate="20261212" quantity="-25" tradePrice="130" fifoPnlRealized="750" tradeID="SELL-NVDA-2" />
            <Trade assetCategory="STK" symbol="SHRT" levelOfDetail="EXECUTION" buySell="BUY" openCloseIndicator="C" tradeDate="20261212" quantity="10" tradePrice="50" fifoPnlRealized="100" tradeID="BUY-COVER-1" />
          </Trades>
        </FlexStatement>
      </FlexQueryResponse>
    `;

    const parsed = parseFlexXml(xml);
    // OpenPosition must NOT double (SUMMARY+LOT) or sum across days (20261211+20261212)
    assert.equal(parsed.openPositions.length, 1);
    assert.equal(parsed.openPositions[0].shares, 25);
    assert.equal(parsed.openPositions[0].description, "AMD & Co 'Inc'");

    const now = '2026-12-01T10:00:00.000Z';
    // Seed existing OPEN AMD (50 shares) and PARTIAL NVDA ($500 already realized, 25 shares left)
    db.prepare(
      `INSERT INTO trades (
        id, ticker, company_name, sector, status, timeframe,
        entry_date, entry_price, current_price, position_size_usd, shares, remaining_shares,
        stop_loss_price, realized_pnl_usd, created_at, updated_at
      ) VALUES (101, 'AMD', 'AMD', 'Semis', 'OPEN', '1D', '2026-12-01', 100, 110, 5000, 50, 50, 92, 0, ?, ?)`
    ).run(now, now);
    db.prepare(
      `INSERT INTO trades (
        id, ticker, company_name, sector, status, timeframe,
        entry_date, entry_price, current_price, position_size_usd, shares, remaining_shares,
        stop_loss_price, realized_pnl_usd, created_at, updated_at
      ) VALUES (102, 'NVDA', 'NVIDIA', 'Semis', 'PARTIAL', '1D', '2026-12-01', 100, 120, 5000, 50, 25, 92, 500, ?, ?)`
    ).run(now, now);

    const result = reconcileFlexData(db, parsed, { importClosedTrades: true }, { dryRun: false });
    // Short-covering BUY must NOT be imported as a closed long swing
    assert.equal(result.closedSwings.some((c) => c.ticker === 'SHRT'), false);

    // AMD partial sell should transition to PARTIAL with $600 realized + execution logged
    const amd = db.prepare('SELECT * FROM trades WHERE id = 101').get();
    assert.equal(amd.status, 'PARTIAL');
    assert.equal(amd.remaining_shares, 25);
    assert.equal(amd.realized_pnl_usd, 600);
    const amdExecs = db.prepare('SELECT * FROM trade_executions WHERE trade_id = 101').all();
    assert.equal(amdExecs.length, 1);

    // NVDA close must preserve prior $500 partial realized + $750 final leg = $1250
    const nvda = db.prepare('SELECT * FROM trades WHERE id = 102').get();
    assert.equal(nvda.status, 'CLOSED');
    assert.equal(nvda.realized_pnl_usd, 1250);
  });

  it('restores UTF-8 BOM legacy JSON backups and rejects invalid month keys in monthly-notes', async () => {
    const srv = await startTestServer();
    try {
      const badMonth = await fetch(`${srv.baseUrl}/api/monthly-notes/2026-99`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'bad month' }),
      });
      assert.equal(badMonth.status, 400);

      const bomJson =
        '\uFEFF' +
        JSON.stringify({
          version: 1,
          exported_at: '2026-12-01T00:00:00.000Z',
          portfolio_config: {
            id: 1,
            total_capital: 35000,
            swing_target_pct: 55,
            etf_target_pct: 30,
            cash_target_pct: 15,
            base_max_pos_pct: 60,
          },
          etf_holdings: [],
          trades: [],
          trade_executions: [],
          monthly_notes: [],
        });

      const bomRes = await fetch(`${srv.baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bomJson,
      });
      assert.equal(bomRes.status, 200);
      const afterBom = await (await fetch(`${srv.baseUrl}/api/portfolio`)).json();
      assert.equal(afterBom.config.total_capital, 35000);
    } finally {
      await srv.close();
    }
  });
});
