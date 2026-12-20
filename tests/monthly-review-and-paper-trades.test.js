import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtj-paper-review-test-'));
process.env.APEXSWING_DATA_DIR = tempDataDir;

const { createApp } = await import('../server/index.js');
const { db } = await import('../server/db.js');
const { addTradingDaysIso } = await import('../server/routes/trades.js');
const { clearDemoData, seedDemoData } = await import('../server/seed.js');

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
    'DELETE FROM monthly_notes; DELETE FROM trade_executions; DELETE FROM trades; DELETE FROM etf_holdings; DELETE FROM portfolio_config;'
  );
  const now = '2026-11-01T10:00:00.000Z';
  db.prepare(
    `INSERT INTO portfolio_config (id, total_capital, swing_target_pct, etf_target_pct, cash_target_pct, base_max_pos_pct, onboarding_completed, updated_at)
     VALUES (1, 50000, 55, 30, 15, 60, 1, ?)`
  ).run(now);
}

describe('Monthly Review & Paper Trades', () => {
  beforeEach(() => {
    resetDb();
  });

  after(() => {
    try {
      db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  });

  it('adds 10 trading days skipping weekends accurately', () => {
    // 2026-11-02 is Monday -> +10 trading days is Monday 2026-11-16
    assert.equal(addTradingDaysIso('2026-11-02', 10), '2026-11-16');
    // 2026-11-06 is Friday -> +10 trading days is Friday 2026-11-20
    assert.equal(addTradingDaysIso('2026-11-06', 10), '2026-11-20');
  });

  it('creates paper trades with auto +10 trading day revisit date and isolates them from portfolio metrics & clearDemo', async () => {
    const srv = await startTestServer();
    try {
      // Create 1 real open trade
      const realRes = await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticker: 'NVDA',
          sector: 'Semiconductors',
          correlation_group: 'AI',
          entry_date: '2026-11-02',
          entry_price: 100,
          position_size_usd: 5000,
          stop_loss_price: 95,
          beta_1y: 1.6,
        }),
      });
      assert.equal(realRes.status, 201);
      const realTrade = await realRes.json();
      assert.equal(realTrade.is_paper, false);
      assert.equal(realTrade.review_due_date, null);

      // Create 1 paper trade in the SAME sector & correlation group
      const paperRes = await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticker: 'AMD',
          sector: 'Semiconductors',
          correlation_group: 'AI',
          entry_date: '2026-11-02',
          entry_price: 150,
          position_size_usd: 10000,
          stop_loss_price: 140,
          beta_1y: 1.8,
          is_paper: true,
          skip_reason: 'Correlated position',
        }),
      });
      assert.equal(paperRes.status, 201);
      const paperTrade = await paperRes.json();
      assert.equal(paperTrade.is_paper, true);
      assert.equal(paperTrade.is_demo, false);
      assert.equal(paperTrade.skip_reason, 'Correlated position');
      assert.equal(paperTrade.review_due_date, '2026-11-16');
      assert.equal(paperTrade.skip_verdict, null);

      // Portfolio summary must ignore the paper trade completely
      const portRes = await fetch(`${srv.baseUrl}/api/portfolio`);
      assert.equal(portRes.status, 200);
      const portfolio = await portRes.json();
      assert.equal(portfolio.metrics.activeCount, 1);
      assert.equal(portfolio.metrics.swingDeployedUsd, 5000);
      assert.equal(portfolio.metrics.correlationConflicts.length, 0);

      // Load and clear demo data must NOT delete the paper trade
      seedDemoData(db, { replaceAll: false });
      const clearResult = clearDemoData(db);
      assert.ok(clearResult.deletedTrades > 0);

      const allTrades = await (await fetch(`${srv.baseUrl}/api/trades`)).json();
      assert.equal(allTrades.length, 2);
      assert.ok(allTrades.some((t) => t.id === paperTrade.id && t.is_paper === true));

      // Update paper trade revisit verdict & review notes
      const patchRes = await fetch(`${srv.baseUrl}/api/trades/${paperTrade.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          skip_verdict: 'GOOD_PASS',
          skip_review_notes: 'Dropped 9% right after — correlation filter worked.',
        }),
      });
      assert.equal(patchRes.status, 200);
      const patched = await patchRes.json();
      assert.equal(patched.skip_verdict, 'GOOD_PASS');
      assert.equal(
        patched.skip_review_notes,
        'Dropped 9% right after — correlation filter worked.'
      );
    } finally {
      await srv.close();
    }
  });

  it('persists plan_followed on close and update, and preserves monthly_notes partial updates', async () => {
    const srv = await startTestServer();
    try {
      const createRes = await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticker: 'SOFI',
          sector: 'Fintech',
          entry_date: '2026-11-03',
          entry_price: 10,
          position_size_usd: 2000,
          stop_loss_price: 9.5,
        }),
      });
      const created = await createRes.json();
      assert.equal(created.plan_followed, null);

      // Close with plan_followed = true
      const closeRes = await fetch(`${srv.baseUrl}/api/trades/${created.id}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          exit_date: '2026-11-12',
          exit_price: 11.5,
          exit_reason: '50 EMA Rule',
          plan_followed: true,
          lessons_learned: 'Clean bounce and disciplined exit.',
        }),
      });
      assert.equal(closeRes.status, 200);
      const closed = await closeRes.json();
      assert.equal(closed.plan_followed, true);

      // Toggle plan_followed to false via PUT
      const toggleRes = await fetch(`${srv.baseUrl}/api/trades/${created.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan_followed: false }),
      });
      assert.equal(toggleRes.status, 200);
      const toggled = await toggleRes.json();
      assert.equal(toggled.plan_followed, false);

      // Save Calendar note first, then Monthly Review rule — neither should clobber the other
      const note1 = await fetch(`${srv.baseUrl}/api/monthly-notes/2026-11`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'Choppy election month.' }),
      });
      assert.equal(note1.status, 200);

      const note2 = await fetch(`${srv.baseUrl}/api/monthly-notes/2026-11`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rule_to_carry_forward: 'Wait for full +5% reversal candle close.',
          review_completed_at: '2026-11-30T20:00:00.000Z',
        }),
      });
      assert.equal(note2.status, 200);
      const savedReview = await note2.json();
      assert.equal(savedReview.content, 'Choppy election month.');
      assert.equal(savedReview.rule_to_carry_forward, 'Wait for full +5% reversal candle close.');
      assert.equal(savedReview.review_completed_at, '2026-11-30T20:00:00.000Z');

      // Updating content again preserves rule_to_carry_forward
      const note3 = await fetch(`${srv.baseUrl}/api/monthly-notes/2026-11`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'Updated calendar reflection.' }),
      });
      const updatedNote = await note3.json();
      assert.equal(updatedNote.content, 'Updated calendar reflection.');
      assert.equal(updatedNote.rule_to_carry_forward, 'Wait for full +5% reversal candle close.');
    } finally {
      await srv.close();
    }
  });

  it('round-trips paper trade fields and monthly review rules through backup export & restore', async () => {
    const srv = await startTestServer();
    try {
      const pRes = await fetch(`${srv.baseUrl}/api/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticker: 'CELH',
          sector: 'Beverages',
          entry_date: '2026-11-04',
          entry_price: 30,
          position_size_usd: 3000,
          stop_loss_price: 28.5,
          is_paper: true,
          skip_reason: 'Guardrail failed',
          skip_verdict: 'MISSED_OPPORTUNITY',
          skip_review_notes: 'RSI was 46 — close enough.',
          plan_followed: false,
        }),
      });
      assert.equal(pRes.status, 201);

      await fetch(`${srv.baseUrl}/api/monthly-notes/2026-11`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: 'Good discipline overall',
          rule_to_carry_forward: 'Size down when 1Y Beta > 2.0',
          review_completed_at: '2026-11-30T18:00:00.000Z',
        }),
      });

      const exportRes = await fetch(`${srv.baseUrl}/api/backup/export`);
      assert.equal(exportRes.status, 200);
      const backupPayload = await exportRes.text();

      // Wipe and restore
      resetDb();
      const importRes = await fetch(`${srv.baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: backupPayload,
      });
      assert.equal(importRes.status, 200);

      const trades = await (await fetch(`${srv.baseUrl}/api/trades`)).json();
      assert.equal(trades.length, 1);
      assert.equal(trades[0].ticker, 'CELH');
      assert.equal(trades[0].is_paper, true);
      assert.equal(trades[0].plan_followed, false);
      assert.equal(trades[0].skip_reason, 'Guardrail failed');
      assert.equal(trades[0].review_due_date, '2026-11-18');
      assert.equal(trades[0].skip_verdict, 'MISSED_OPPORTUNITY');
      assert.equal(trades[0].skip_review_notes, 'RSI was 46 — close enough.');

      const notes = await (await fetch(`${srv.baseUrl}/api/monthly-notes`)).json();
      assert.equal(notes.length, 1);
      assert.equal(notes[0].content, 'Good discipline overall');
      assert.equal(notes[0].rule_to_carry_forward, 'Size down when 1Y Beta > 2.0');
      assert.equal(notes[0].review_completed_at, '2026-11-30T18:00:00.000Z');
    } finally {
      await srv.close();
    }
  });
});
