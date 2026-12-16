import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtj-csvimport-test-'));
process.env.WTJ_DATA_DIR = tempDataDir;

const { createApp } = await import('../server/index.js');
const { db } = await import('../server/db.js');
const {
  parseCsvText,
  parseFlexibleDate,
  parseLocalizedNumber,
  previewCsvImport,
  commitCsvImportTrades,
} = await import('../server/services/csvImport.js');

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

function resetDb(totalCapital = 25000, baseCurrency = 'USD') {
  db.exec(
    'DELETE FROM monthly_notes; DELETE FROM trade_executions; DELETE FROM trades; DELETE FROM etf_holdings; DELETE FROM portfolio_config;'
  );
  const now = '2026-12-16T10:00:00.000Z';
  db.prepare(
    `INSERT INTO portfolio_config (
      id, total_capital, base_currency, swing_target_pct, etf_target_pct, cash_target_pct, base_max_pos_pct,
      swing_risk_per_trade_pct, target_simultaneous_stocks, onboarding_completed, updated_at
    ) VALUES (1, ?, ?, 55, 30, 15, 60, 3, 4, 1, ?)`
  ).run(totalCapital, baseCurrency, now);
}

describe('CSV Trade History Import (IBKR, Trade Republic & Generic)', () => {
  beforeEach(() => {
    resetDb(25000, 'USD');
  });

  after(() => {
    try {
      db.close();
    } catch {
      // Ignore already closed
    }
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  });

  it('parses localized numbers, European/US dates, and semicolon/comma CSVs accurately', () => {
    assert.equal(parseLocalizedNumber('1.234,56 €'), 1234.56);
    assert.equal(parseLocalizedNumber('(1,250.75)'), -1250.75);
    assert.equal(parseLocalizedNumber('-1501,00'), -1501);
    assert.equal(parseFlexibleDate('14.03.2026 15:42:10', { preferDayFirst: true })?.isoDate, '2026-03-14');
    assert.equal(parseFlexibleDate('20260314;154210')?.isoDate, '2026-03-14');

    const semi = parseCsvText('\uFEFFDatum;Typ;Betrag\n14.03.2026;Kauf;"-1.234,56"');
    assert.equal(semi.delimiter, ';');
    assert.equal(semi.rows.length, 2);
    assert.equal(semi.rows[1][2], '-1.234,56');
  });

  it('imports IBKR Activity Statement CSV with partial exits, open swings, and duplicate prevention', async () => {
    const ibkrActivityCsv = [
      'Statement,Header,Field Name,Field Value',
      'Statement,Data,BrokerName,Interactive Brokers',
      'Account Information,Header,Field Name,Field Value',
      'Account Information,Data,Base Currency,USD',
      'Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,Proceeds,Comm/Fee,Basis,Realized P/L,Code',
      'Trades,Data,Order,Stocks,USD,NVDA,"2026-10-01, 10:15:00",20,120.00,-2400.00,-1.25,2401.25,0,O',
      'Trades,Data,Order,Stocks,USD,NVDA,"2026-10-08, 14:20:00",-10,135.00,1350.00,-1.10,-1200.62,148.28,C;P',
      'Trades,Data,Order,Stocks,USD,NVDA,"2026-10-15, 11:00:00",-10,145.00,1450.00,-1.15,-1200.63,248.22,C',
      'Trades,Data,SubTotal,,USD,NVDA,,0,,400.00,-3.50,0,396.50,',
      'Trades,Data,Order,Stocks,USD,PLTR,"2026-10-18, 09:45:00",50,42.50,-2125.00,-1.50,2126.50,0,O',
      'Trades,Data,Order,Forex,USD,EUR.USD,"2026-10-18, 09:45:00",1000,1.08,-1080.00,-2.00,0,0,O',
    ].join('\n');

    const preview = await previewCsvImport(db, { csvText: ibkrActivityCsv, resolveOnline: false });
    assert.equal(preview.detectedBroker, 'ibkr_activity');
    assert.equal(preview.stats.duplicateCount, 0);
    assert.equal(preview.trades.length, 2);

    const nvda = preview.trades.find((t) => t.ticker === 'NVDA');
    const pltr = preview.trades.find((t) => t.ticker === 'PLTR');
    assert.ok(nvda && pltr);
    assert.equal(nvda.status, 'CLOSED');
    assert.equal(nvda.shares, 20);
    assert.equal(nvda.entryPrice, 120);
    assert.equal(nvda.exitPrice, 140);
    assert.equal(nvda.realizedPnlUsd, 400);
    assert.equal(nvda.feesUsd, 3.5);
    assert.equal(nvda.partialExits.length, 1);

    assert.equal(pltr.status, 'OPEN');
    assert.equal(pltr.shares, 50);
    assert.equal(pltr.entryPrice, 42.5);

    const commitRes = commitCsvImportTrades(db, preview.trades);
    assert.equal(commitRes.importedCount, 2);
    assert.equal(commitRes.closedCount, 1);
    assert.equal(commitRes.openCount, 1);

    // Re-preview same CSV -> both detected as duplicates
    const secondPreview = await previewCsvImport(db, { csvText: ibkrActivityCsv, resolveOnline: false });
    assert.equal(secondPreview.stats.duplicateCount, 2);
    assert.equal(secondPreview.stats.readyCount, 0);
    assert.ok(secondPreview.trades.every((t) => t.isDuplicate));
  });

  it('imports IBKR Flex CSV with TradeIDs and multi-currency FXRateToBase', async () => {
    const ibkrFlexCsv = [
      'Symbol,Description,AssetClass,Buy/Sell,Quantity,TradePrice,TradeDate,IBCommission,FifoPnlRealized,CurrencyPrimary,FXRateToBase,TradeID',
      'ASML,ASML HOLDING NV,STK,BUY,5,700.00,20261102,-4.00,0,EUR,1.08,FLEX-101',
      'ASML,ASML HOLDING NV,STK,SELL,-5,760.00,20261112,-4.00,300,EUR,1.08,FLEX-102',
    ].join('\n');

    const preview = await previewCsvImport(db, { csvText: ibkrFlexCsv, resolveOnline: false });
    assert.equal(preview.detectedBroker, 'ibkr_flex');
    assert.equal(preview.trades.length, 1);
    const t = preview.trades[0];
    assert.equal(t.ticker, 'ASML');
    assert.equal(t.currency, 'EUR');
    assert.equal(t.fxRateToBase, 1.08);
    assert.equal(t.realizedPnlUsd, 300);
    assert.equal(t.feesUsd, 8);
    assert.deepEqual(t.externalIds, ['FLEX-101', 'FLEX-102']);
  });

  it('imports German Trade Republic CSV and pytr statement CSV while ignoring dividends/deposits', async () => {
    const trGermanCsv = [
      'Datum;Typ;Wertpapier;ISIN;Anzahl;Kurs;Gebühren;Betrag;Währung',
      '01.11.2026;Einzahlung;;;;;;2.000,00;EUR',
      '03.11.2026;Kauf;NVIDIA CORP.;US67066G1040;10;125,50;1,00;-1.256,00;EUR',
      '10.11.2026;Dividende;APPLE INC.;US0378331005;;;;12,40;EUR',
      '18.11.2026;Verkauf;NVIDIA CORP.;US67066G1040;10;142,00;1,00;1.419,00;EUR',
    ].join('\n');

    const previewDe = await previewCsvImport(db, { csvText: trGermanCsv, resolveOnline: false });
    assert.equal(previewDe.detectedBroker, 'traderepublic');
    assert.equal(previewDe.stats.skippedNonTradeRows, 2);
    assert.equal(previewDe.trades.length, 1);
    const trTrade = previewDe.trades[0];
    assert.equal(trTrade.status, 'CLOSED');
    assert.equal(trTrade.isin, 'US67066G1040');
    assert.equal(trTrade.shares, 10);
    assert.equal(trTrade.entryPrice, 125.5);
    assert.equal(trTrade.exitPrice, 142);
    assert.equal(trTrade.feesUsd, 2);
    assert.equal(trTrade.realizedPnlUsd, 165);
    assert.equal(trTrade.currency, 'EUR');

    // pytr account_transactions.csv format with ISIN & quantity inside Note
    const trPytrCsv = [
      'Date;Type;Value;Note',
      '2026-11-04;-500,00;Buy trade US0378331005 APPLE INC., quantity: 2',
      '2026-11-04;Trade;-500,00;Buy trade US0378331005 APPLE INC., quantity: 2',
      '2026-11-20;Interest;5,12;Interest payout',
    ].join('\n');

    const previewPytr = await previewCsvImport(db, { csvText: trPytrCsv, resolveOnline: false });
    assert.equal(previewPytr.detectedBroker, 'traderepublic');
    assert.equal(previewPytr.trades.length, 1);
    assert.equal(previewPytr.trades[0].status, 'OPEN');
    assert.equal(previewPytr.trades[0].isin, 'US0378331005');
    assert.equal(previewPytr.trades[0].shares, 2);
    assert.equal(previewPytr.trades[0].entryPrice, 250);
  });

  it('supports arbitrary custom broker CSV via columnMap and HTTP preview/commit endpoints', async () => {
    const customCsv = [
      'Exec Day,B/S,Code,Qty,Fill,Comm,Ccy',
      '2026-11-01,BUY,META,8,550.00,2.50,USD',
      '2026-11-12,SELL,META,8,595.00,2.50,USD',
    ].join('\n');

    const srv = await startTestServer();
    try {
      const previewRes = await fetch(`${srv.baseUrl}/api/import/csv/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          csvText: customCsv,
          brokerHint: 'generic',
          resolveOnline: false,
          columnMap: {
            date: 'Exec Day',
            side: 'B/S',
            symbol: 'Code',
            shares: 'Qty',
            price: 'Fill',
            fees: 'Comm',
            currency: 'Ccy',
          },
        }),
      });
      assert.equal(previewRes.status, 200);
      const preview = await previewRes.json();
      assert.equal(preview.trades.length, 1);
      assert.equal(preview.trades[0].ticker, 'META');
      assert.equal(preview.trades[0].realizedPnlUsd, 360);
      assert.equal(preview.trades[0].feesUsd, 5);

      const commitRes = await fetch(`${srv.baseUrl}/api/import/csv/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trades: preview.trades }),
      });
      assert.equal(commitRes.status, 201);
      const committed = await commitRes.json();
      assert.equal(committed.importedCount, 1);
      assert.equal(committed.closedCount, 1);

      const tradesRes = await fetch(`${srv.baseUrl}/api/trades`);
      const allTrades = await tradesRes.json();
      assert.equal(allTrades.length, 1);
      assert.equal(allTrades[0].ticker, 'META');
      assert.equal(allTrades[0].realized_pnl_usd, 360);
    } finally {
      await srv.close();
    }
  });
});
