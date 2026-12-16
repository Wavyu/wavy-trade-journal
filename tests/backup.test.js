import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

// Isolate SQLite and uploads into a disposable temp directory BEFORE importing server modules
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtj-backup-test-'));
process.env.APEXSWING_DATA_DIR = tempDataDir;

const { createApp } = await import('../server/index.js');
const { db, UPLOADS_DIR } = await import('../server/db.js');
const { BACKUP_FORMAT_V2, BACKUP_VERSION_V2 } = await import('../server/services/backupLimits.js');

function startTestServer(backupOptions) {
  const app = createApp({ backupOptions });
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

function makeFakePng(sizeBytes, fillByte = 0x57) {
  const buf = Buffer.alloc(sizeBytes, fillByte);
  // PNG signature bytes so it looks like a real PNG header
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  return buf;
}

function resetAndSeedJournal({ charts = [] } = {}) {
  db.exec(
    'DELETE FROM monthly_notes; DELETE FROM trade_executions; DELETE FROM trades; DELETE FROM etf_holdings; DELETE FROM portfolio_config;'
  );
  for (const name of fs.readdirSync(UPLOADS_DIR)) {
    fs.unlinkSync(path.join(UPLOADS_DIR, name));
  }

  const now = '2026-12-10T10:00:00.000Z';
  db.prepare(
    `INSERT INTO portfolio_config (id, total_capital, swing_target_pct, etf_target_pct, cash_target_pct, base_max_pos_pct, onboarding_completed, updated_at)
     VALUES (1, 50000, 55, 30, 15, 20, 1, ?)`
  ).run(now);

  db.prepare(
    `INSERT INTO etf_holdings (id, ticker, name, shares, avg_cost, value_usd, notes, updated_at)
     VALUES (1, 'QQQM', 'Invesco NASDAQ 100', 50, 200, 10000, 'Core ETF', ?)`
  ).run(now);

  db.prepare(
    `INSERT INTO monthly_notes (month_key, content, updated_at) VALUES ('2026-12', 'Disciplined entries only', ?)`
  ).run(now);

  for (const c of charts) {
    fs.writeFileSync(path.join(UPLOADS_DIR, c.filename), c.bytes);
  }

  const entryChart = charts[0] ? `/uploads/${charts[0].filename}` : null;
  const exitChart = charts[1] ? `/uploads/${charts[1].filename}` : null;

  db.prepare(
    `INSERT INTO trades (
      id, ticker, company_name, sector, correlation_group, status, timeframe,
      entry_date, entry_price, current_price, position_size_usd, shares, remaining_shares,
      stop_loss_price, entry_chart_path, exit_chart_path, created_at, updated_at
    ) VALUES (10, 'NVDA', 'NVIDIA Corp', 'Semiconductors', 'AI', 'PARTIAL', '4H+1D',
      '2026-12-01', 120, 132, 6000, 50, 25, 114, ?, ?, ?, ?)`
  ).run(entryChart, exitChart, now, now);

  db.prepare(
    `INSERT INTO trade_executions (
      id, trade_id, execution_type, execution_date, price, shares, pct_of_position, realized_pnl_usd, notes, created_at
    ) VALUES (1, 10, 'PARTIAL_EXIT', '2026-12-05', 135, 25, 50, 375, 'Scaled half', ?)`
  ).run(now);
}

describe('Backup & Restore (Track 1)', () => {
  beforeEach(() => {
    resetAndSeedJournal();
  });

  after(() => {
    try {
      db.close();
    } catch {
      // Ignore already closed
    }
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  });

  it('exports and restores a > 25 MB backup (exceeding old 25 MB JSON limit) with byte-for-byte chart integrity', async () => {
    // 3 charts x 9.5 MB = 28.5 MB raw -> ~38 MB encoded NDJSON (> 25 MB limit)
    const chart1 = { filename: 'chart-a.png', bytes: makeFakePng(9.5 * 1024 * 1024, 0x41) };
    const chart2 = { filename: 'chart-b.png', bytes: makeFakePng(9.5 * 1024 * 1024, 0x42) };
    const chart3 = { filename: 'chart-c.png', bytes: makeFakePng(9.5 * 1024 * 1024, 0x43) };

    resetAndSeedJournal({ charts: [chart1, chart2] });

    // Add a 2nd trade using chart3
    const now = '2026-12-10T10:05:00.000Z';
    fs.writeFileSync(path.join(UPLOADS_DIR, chart3.filename), chart3.bytes);
    db.prepare(
      `INSERT INTO trades (
        id, ticker, company_name, sector, status, timeframe,
        entry_date, entry_price, current_price, position_size_usd, shares, remaining_shares,
        stop_loss_price, entry_chart_path, created_at, updated_at
      ) VALUES (11, 'AMD', 'AMD Inc', 'Semiconductors', 'OPEN', '1D',
        '2026-12-03', 140, 145, 2800, 20, 20, 133, ?, ?, ?)`
    ).run(`/uploads/${chart3.filename}`, now, now);

    const srv = await startTestServer();
    try {
      const exportRes = await fetch(`${srv.baseUrl}/api/backup/export`);
      assert.equal(exportRes.status, 200);
      const declaredLen = Number(exportRes.headers.get('content-length'));
      const backupBuf = Buffer.from(await exportRes.arrayBuffer());

      assert.equal(backupBuf.length, declaredLen);
      assert.ok(backupBuf.length > 35 * 1024 * 1024, `Expected >35 MB backup, got ${backupBuf.length}`);

      // Wipe journal completely before restoring
      db.exec('DELETE FROM monthly_notes; DELETE FROM trade_executions; DELETE FROM trades; DELETE FROM etf_holdings;');
      for (const name of fs.readdirSync(UPLOADS_DIR)) {
        fs.unlinkSync(path.join(UPLOADS_DIR, name));
      }
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM trades').get().c, 0);

      const importRes = await fetch(`${srv.baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: backupBuf,
      });
      const importJson = await importRes.json();
      assert.equal(importRes.status, 200, importJson.error);
      assert.equal(importJson.imported, true);
      assert.equal(importJson.trades, 2);
      assert.equal(importJson.images, 3);

      const restoredTrades = db.prepare('SELECT * FROM trades ORDER BY id ASC').all();
      assert.equal(restoredTrades.length, 2);
      assert.match(restoredTrades[0].entry_chart_path, /^\/uploads\/restore-[0-9a-f]+-1-chart-a\.png$/);
      assert.match(restoredTrades[0].exit_chart_path, /^\/uploads\/restore-[0-9a-f]+-2-chart-b\.png$/);
      assert.match(restoredTrades[1].entry_chart_path, /^\/uploads\/restore-[0-9a-f]+-3-chart-c\.png$/);

      // Verify restored image bytes via HTTP /uploads static route
      const img1Res = await fetch(`${srv.baseUrl}${restoredTrades[0].entry_chart_path}`);
      const img2Res = await fetch(`${srv.baseUrl}${restoredTrades[0].exit_chart_path}`);
      const img3Res = await fetch(`${srv.baseUrl}${restoredTrades[1].entry_chart_path}`);
      assert.equal(Buffer.compare(Buffer.from(await img1Res.arrayBuffer()), chart1.bytes), 0);
      assert.equal(Buffer.compare(Buffer.from(await img2Res.arrayBuffer()), chart2.bytes), 0);
      assert.equal(Buffer.compare(Buffer.from(await img3Res.arrayBuffer()), chart3.bytes), 0);

      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM trade_executions').get().c, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM etf_holdings').get().c, 1);
      assert.equal(db.prepare('SELECT content FROM monthly_notes WHERE month_key = ?').get('2026-12').content, 'Disciplined entries only');
    } finally {
      await srv.close();
    }
  });

  it('export and import agree at exact limit (N bytes) and reject at 1 byte over limit (N - 1)', async () => {
    const chart = { filename: 'limit-test.png', bytes: makeFakePng(2048, 0x33) };
    resetAndSeedJournal({ charts: [chart] });

    // First export with generous limits to get exact encoded byte length N
    const measureSrv = await startTestServer();
    let backupBuf;
    try {
      const res = await fetch(`${measureSrv.baseUrl}/api/backup/export`);
      assert.equal(res.status, 200);
      backupBuf = Buffer.from(await res.arrayBuffer());
      assert.equal(backupBuf.length, Number(res.headers.get('content-length')));
    } finally {
      await measureSrv.close();
    }

    const exactBytes = backupBuf.length;

    // 1. Right AT the limit (maxBackupBytes === N): export check, export, and import all succeed
    const atLimitSrv = await startTestServer({ limits: { maxBackupBytes: exactBytes } });
    try {
      const checkRes = await fetch(`${atLimitSrv.baseUrl}/api/backup/export?check=1`);
      assert.equal(checkRes.status, 200);
      const checkJson = await checkRes.json();
      assert.equal(checkJson.totalBytes, exactBytes);

      const expRes = await fetch(`${atLimitSrv.baseUrl}/api/backup/export`);
      assert.equal(expRes.status, 200);
      const expBuf = Buffer.from(await expRes.arrayBuffer());
      assert.equal(expBuf.length, exactBytes);

      const impRes = await fetch(`${atLimitSrv.baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: expBuf,
      });
      assert.equal(impRes.status, 200);
    } finally {
      await atLimitSrv.close();
    }

    // Re-seed with a known marker trade so we verify failed 1-byte-over import leaves it intact
    resetAndSeedJournal({ charts: [chart] });
    const markerBefore = db.prepare('SELECT ticker, entry_chart_path FROM trades WHERE id = 10').get();

    // 2. Just OVER the limit by 1 byte (maxBackupBytes === N - 1): export check, export, and import all return 413
    const overLimitSrv = await startTestServer({ limits: { maxBackupBytes: exactBytes - 1 } });
    try {
      const checkRes = await fetch(`${overLimitSrv.baseUrl}/api/backup/export?check=1`);
      assert.equal(checkRes.status, 413);
      const checkJson = await checkRes.json();
      assert.match(checkJson.error, /exceeds/i);

      const expRes = await fetch(`${overLimitSrv.baseUrl}/api/backup/export`);
      assert.equal(expRes.status, 413);
      const expJson = await expRes.json();
      assert.match(expJson.error, /exceeds/i);

      const impRes = await fetch(`${overLimitSrv.baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: backupBuf,
      });
      assert.equal(impRes.status, 413);
      const impJson = await impRes.json();
      assert.match(impJson.error, /exceeds/i);

      const markerAfter = db.prepare('SELECT ticker, entry_chart_path FROM trades WHERE id = 10').get();
      assert.deepEqual(markerAfter, markerBefore);
    } finally {
      await overLimitSrv.close();
    }
  });

  it('caps per-line size before buffering (both Line 1 DB snapshot and image lines)', async () => {
    const chart = { filename: 'line-cap.png', bytes: makeFakePng(4096, 0x44) };
    resetAndSeedJournal({ charts: [chart] });

    const measureSrv = await startTestServer();
    let lines;
    let fullBackup;
    try {
      const res = await fetch(`${measureSrv.baseUrl}/api/backup/export`);
      fullBackup = Buffer.from(await res.arrayBuffer());
      lines = fullBackup.toString('utf8').trimEnd().split('\n');
      assert.equal(lines.length, 2);
    } finally {
      await measureSrv.close();
    }

    const line1Bytes = Buffer.byteLength(`${lines[0]}\n`, 'utf8');
    const line2Bytes = Buffer.byteLength(`${lines[1]}\n`, 'utf8');

    // A) Snapshot line cap exceeded (even when maxBackupBytes is huge)
    const snapCapSrv = await startTestServer({
      limits: {
        maxBackupBytes: 1024 * 1024,
        maxSnapshotLineBytes: line1Bytes - 1,
      },
    });
    try {
      const expRes = await fetch(`${snapCapSrv.baseUrl}/api/backup/export`);
      assert.equal(expRes.status, 413);

      // Even a streaming Line 1 with NO newline yet must abort cleanly at cap
      const hugeNoNewline = Buffer.concat([
        Buffer.from(`{"format":"${BACKUP_FORMAT_V2}","version":${BACKUP_VERSION_V2},"pad":"`),
        Buffer.alloc(line1Bytes, 0x61),
      ]);
      const impRes = await fetch(`${snapCapSrv.baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: hugeNoNewline,
      });
      assert.equal(impRes.status, 413);
      assert.match((await impRes.json()).error, /snapshot line/i);
    } finally {
      await snapCapSrv.close();
    }

    // B) Image line cap exceeded (even when maxBackupBytes is huge)
    const imgCapSrv = await startTestServer({
      limits: {
        maxBackupBytes: 1024 * 1024,
        maxSnapshotLineBytes: line1Bytes + 1024,
        maxImageLineBytes: line2Bytes - 1,
      },
    });
    try {
      const expRes = await fetch(`${imgCapSrv.baseUrl}/api/backup/export`);
      assert.equal(expRes.status, 413);

      const impRes = await fetch(`${imgCapSrv.baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: fullBackup,
      });
      assert.equal(impRes.status, 413);
      assert.match((await impRes.json()).error, /image line/i);
    } finally {
      await imgCapSrv.close();
    }
  });

  it('supports legacy v1.0.0 JSON backup restore and enforces legacy JSON limit', async () => {
    const legacyImg = makeFakePng(1024, 0x55);
    const seedTrade = db.prepare('SELECT * FROM trades WHERE id = 10').get();
    const legacyPayload = JSON.stringify({
      version: 1,
      exported_at: '2026-12-01T00:00:00.000Z',
      portfolio_config: {
        id: 1,
        total_capital: 75000,
        swing_target_pct: 55,
        etf_target_pct: 30,
        cash_target_pct: 15,
        base_max_pos_pct: 20,
      },
      etf_holdings: [],
      trades: [
        {
          ...seedTrade,
          id: 42,
          ticker: 'AAPL',
          company_name: 'Apple Inc',
          sector: 'Tech',
          status: 'OPEN',
          timeframe: '4H+1D',
          entry_date: '2026-11-20',
          entry_price: 220,
          current_price: 230,
          position_size_usd: 4400,
          shares: 20,
          remaining_shares: 20,
          stop_loss_price: 209,
          entry_chart_path: '/uploads/legacy-aapl.png',
          exit_chart_path: null,
          created_at: '2026-11-20T00:00:00.000Z',
          updated_at: '2026-11-20T00:00:00.000Z',
        },
      ],
      trade_executions: [],
      monthly_notes: [],
      embedded_images: {
        '/uploads/legacy-aapl.png': `data:image/png;base64,${legacyImg.toString('base64')}`,
      },
    });

    const srv = await startTestServer();
    try {
      const res = await fetch(`${srv.baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: legacyPayload,
      });
      const json = await res.json();
      assert.equal(res.status, 200, json.error);
      assert.equal(json.trades, 1);
      assert.equal(json.images, 1);

      const trade = db.prepare('SELECT * FROM trades WHERE id = 42').get();
      assert.equal(trade.ticker, 'AAPL');
      assert.match(trade.entry_chart_path, /^\/uploads\/restore-[0-9a-f]+-1-legacy-aapl\.png$/);
      const diskBytes = fs.readFileSync(
        path.join(UPLOADS_DIR, path.basename(trade.entry_chart_path))
      );
      assert.equal(Buffer.compare(diskBytes, legacyImg), 0);
    } finally {
      await srv.close();
    }

    // Reject oversized legacy JSON
    const capSrv = await startTestServer({
      limits: { maxLegacyJsonBytes: Buffer.byteLength(legacyPayload, 'utf8') - 1 },
    });
    try {
      const res = await fetch(`${capSrv.baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: legacyPayload,
      });
      assert.equal(res.status, 413);
    } finally {
      await capSrv.close();
    }
  });

  it('leaves old journal and old chart files completely intact if an image move/rename fails', async () => {
    const oldChartBytes = makeFakePng(1024, 0x11);
    resetAndSeedJournal({ charts: [{ filename: 'old-chart.png', bytes: oldChartBytes }] });
    const seedTrade = db.prepare('SELECT * FROM trades WHERE id = 10').get();

    const newImg1 = makeFakePng(1024, 0x22);
    const newImg2 = makeFakePng(1024, 0x33);

    const badRestorePayload = [
      JSON.stringify({
        format: BACKUP_FORMAT_V2,
        version: BACKUP_VERSION_V2,
        exported_at: '2026-12-10T12:00:00.000Z',
        portfolio_config: {
          id: 1,
          total_capital: 99999,
          swing_target_pct: 55,
          etf_target_pct: 30,
          cash_target_pct: 15,
          base_max_pos_pct: 20,
        },
        etf_holdings: [],
        trades: [
          {
            ...seedTrade,
            id: 77,
            ticker: 'MSFT',
            sector: 'Tech',
            status: 'OPEN',
            timeframe: '1D',
            entry_date: '2026-12-10',
            entry_price: 400,
            current_price: 410,
            position_size_usd: 4000,
            shares: 10,
            remaining_shares: 10,
            stop_loss_price: 380,
            entry_chart_path: '/uploads/old-chart.png',
            exit_chart_path: '/uploads/second-chart.png',
            created_at: '2026-12-10T12:00:00.000Z',
            updated_at: '2026-12-10T12:00:00.000Z',
          },
        ],
        trade_executions: [],
        monthly_notes: [],
      }),
      JSON.stringify({
        type: 'image',
        path: '/uploads/old-chart.png',
        mime: 'image/png',
        data: newImg1.toString('base64'),
      }),
      JSON.stringify({
        type: 'image',
        path: '/uploads/second-chart.png',
        mime: 'image/png',
        data: newImg2.toString('base64'),
      }),
    ].join('\n');

    let renameAttempts = 0;
    const srv = await startTestServer({
      renameFile: (src, dst) => {
        renameAttempts += 1;
        if (renameAttempts === 2) {
          const err = new Error('EPERM: simulated Windows file lock on move');
          err.code = 'EPERM';
          throw err;
        }
        fs.renameSync(src, dst);
      },
    });

    try {
      const res = await fetch(`${srv.baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: badRestorePayload,
      });
      assert.equal(res.status, 500);
      const json = await res.json();
      assert.match(json.error, /simulated Windows file lock/);

      // Old DB rows completely untouched
      const cap = db.prepare('SELECT total_capital FROM portfolio_config WHERE id = 1').get();
      assert.equal(cap.total_capital, 50000);
      const oldTrade = db.prepare('SELECT ticker, entry_chart_path FROM trades WHERE id = 10').get();
      assert.equal(oldTrade.ticker, 'NVDA');
      assert.equal(oldTrade.entry_chart_path, '/uploads/old-chart.png');
      assert.equal(db.prepare('SELECT * FROM trades WHERE id = 77').get(), undefined);

      // Uploads directory contains ONLY old-chart.png with original bytes (no orphan tmp or restore files)
      const files = fs.readdirSync(UPLOADS_DIR);
      assert.deepEqual(files, ['old-chart.png']);
      assert.equal(
        Buffer.compare(fs.readFileSync(path.join(UPLOADS_DIR, 'old-chart.png')), oldChartBytes),
        0
      );
    } finally {
      await srv.close();
    }
  });

  it('leaves old journal and old chart files completely intact if SQLite insert fails', async () => {
    const oldChartBytes = makeFakePng(1024, 0x19);
    resetAndSeedJournal({ charts: [{ filename: 'old-chart.png', bytes: oldChartBytes }] });
    const seedTrade = db.prepare('SELECT * FROM trades WHERE id = 10').get();

    const newImg = makeFakePng(1024, 0x29);

    const badDbPayload = [
      JSON.stringify({
        format: BACKUP_FORMAT_V2,
        version: BACKUP_VERSION_V2,
        exported_at: '2026-12-10T12:00:00.000Z',
        portfolio_config: {
          id: 1,
          total_capital: 88888,
          swing_target_pct: 55,
          etf_target_pct: 30,
          cash_target_pct: 15,
          base_max_pos_pct: 20,
        },
        etf_holdings: [],
        trades: [
          {
            ...seedTrade,
            id: 50,
            ticker: 'TSLA',
            sector: 'Auto',
            status: 'OPEN',
            timeframe: '1D',
            entry_date: '2026-12-10',
            entry_price: 300,
            current_price: 310,
            position_size_usd: 3000,
            shares: 10,
            remaining_shares: 10,
            stop_loss_price: 285,
            entry_chart_path: '/uploads/old-chart.png',
            exit_chart_path: null,
            created_at: '2026-12-10T12:00:00.000Z',
            updated_at: '2026-12-10T12:00:00.000Z',
          },
        ],
        // FK violation: trade_id 999999 does not exist in trades
        trade_executions: [
          {
            id: 1,
            trade_id: 999999,
            execution_type: 'PARTIAL_EXIT',
            execution_date: '2026-12-10',
            price: 315,
            shares: 5,
            realized_pnl_usd: 75,
          },
        ],
        monthly_notes: [],
      }),
      JSON.stringify({
        type: 'image',
        path: '/uploads/old-chart.png',
        mime: 'image/png',
        data: newImg.toString('base64'),
      }),
    ].join('\n');

    const srv = await startTestServer();
    try {
      const res = await fetch(`${srv.baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: badDbPayload,
      });
      assert.equal(res.status, 400);
      const json = await res.json();
      assert.ok(json.error);

      // SQLite rolled back cleanly
      const cap = db.prepare('SELECT total_capital FROM portfolio_config WHERE id = 1').get();
      assert.equal(cap.total_capital, 50000);
      const oldTrade = db.prepare('SELECT ticker, entry_chart_path FROM trades WHERE id = 10').get();
      assert.equal(oldTrade.ticker, 'NVDA');
      assert.equal(oldTrade.entry_chart_path, '/uploads/old-chart.png');
      assert.equal(db.prepare('SELECT * FROM trades WHERE id = 50').get(), undefined);

      // Uploads directory contains ONLY old-chart.png with original bytes
      const files = fs.readdirSync(UPLOADS_DIR);
      assert.deepEqual(files, ['old-chart.png']);
      assert.equal(
        Buffer.compare(fs.readFileSync(path.join(UPLOADS_DIR, 'old-chart.png')), oldChartBytes),
        0
      );
    } finally {
      await srv.close();
    }
  });
});
