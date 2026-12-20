import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wtj-portable-backup-test-'));
const sourceDataDir = path.join(tempRoot, 'source-data');
fs.mkdirSync(sourceDataDir, { recursive: true });
process.env.WTJ_DATA_DIR = sourceDataDir;

const { db, UPLOADS_DIR } = await import('../server/db.js');
const { ensureBlankPortfolioConfig } = await import('../server/seed.js');
const {
  exportJournalToPortableDir,
  listSnapshots,
  runPcBackup,
} = await import('../server/services/portableBackup.js');
const {
  decryptTokenWithDek,
  isPortableEnvelope,
  unwrapDekWithPassphrase,
} = await import('../server/services/portableTokenVault.js');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

describe('Portable On-Close PC Backup & USB Export Engine', () => {
  after(() => {
    try {
      db.close();
    } catch {
      // Ignore already closed
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('creates incremental latest-mirror + rolling .wtj.ndjson snapshots, skips unchanged runs, and prunes old snapshots', () => {
    ensureBlankPortfolioConfig(db);
    const nowIso = new Date().toISOString();

    const chartName = '1700000000000-abcd1234-chart.png';
    fs.writeFileSync(path.join(UPLOADS_DIR, chartName), TINY_PNG);
    fs.writeFileSync(
      path.join(sourceDataDir, 'ui-preferences.json'),
      JSON.stringify({ themeMode: 'dark', panelOpacity: 72 }, null, 2)
    );

    db.prepare(`
      INSERT INTO trades (
        ticker, company_name, sector, status, entry_date, entry_price, current_price,
        position_size_usd, shares, remaining_shares, stop_loss_price, entry_chart_path,
        created_at, updated_at
      ) VALUES (?, ?, ?, 'OPEN', '2026-12-10', 100, 108, 2000, 20, 20, 92, ?, ?, ?)
    `).run('NVDA', 'NVIDIA', 'Technology', `/uploads/${chartName}`, nowIso, nowIso);

    const checkpointFn = () => db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    const backupDir = path.join(tempRoot, 'pc-backups');

    // First run: copies mirror + writes snapshot #1
    const r1 = runPcBackup({
      dataDir: sourceDataDir,
      backupDir,
      maxSnapshots: 2,
      checkpointFn,
      now: new Date('2026-12-18T10:00:00Z'),
    });
    assert.equal(r1.status, 'ok');
    assert.equal(r1.changed, true);
    assert.equal(r1.trades, 1);
    assert.equal(r1.uploadsCopied, 1);
    assert.equal(r1.uploadsTotal, 1);
    assert.equal(r1.snapshotCount, 1);
    assert.ok(r1.snapshotFile.endsWith('.wtj.ndjson'));
    assert.ok(fs.existsSync(path.join(backupDir, 'latest-mirror', 'journal.db')));
    assert.ok(fs.existsSync(path.join(backupDir, 'latest-mirror', 'ui-preferences.json')));
    assert.ok(fs.existsSync(path.join(backupDir, 'latest-mirror', 'uploads', chartName)));

    // Verify generated .wtj.ndjson snapshot has valid header + embedded image line
    const snapText = fs.readFileSync(path.join(backupDir, 'snapshots', r1.snapshotFile), 'utf8').trim();
    const lines = snapText.split('\n');
    assert.equal(lines.length, 2);
    const header = JSON.parse(lines[0]);
    const imgLine = JSON.parse(lines[1]);
    assert.equal(header.format, 'wtj-backup-ndjson');
    assert.equal(header.trades.length, 1);
    assert.equal(header.trades[0].ticker, 'NVDA');
    assert.equal(imgLine.type, 'image');
    assert.equal(imgLine.path, `/uploads/${chartName}`);

    // Second run with NO changes: skips cleanly without creating duplicate snapshot
    const r2 = runPcBackup({
      dataDir: sourceDataDir,
      backupDir,
      maxSnapshots: 2,
      checkpointFn,
      now: new Date('2026-12-18T10:05:00Z'),
    });
    assert.equal(r2.status, 'skipped');
    assert.equal(r2.changed, false);
    assert.equal(listSnapshots(backupDir).length, 1);

    // Add a second upload and modify preferences -> incremental copy copies ONLY the new file
    const chart2 = '1700000000001-beef5678-chart2.png';
    fs.writeFileSync(path.join(UPLOADS_DIR, chart2), TINY_PNG);
    const r3 = runPcBackup({
      dataDir: sourceDataDir,
      backupDir,
      maxSnapshots: 2,
      checkpointFn,
      now: new Date('2026-12-18T11:00:00Z'),
    });
    assert.equal(r3.status, 'ok');
    assert.equal(r3.uploadsCopied, 1); // Only chart2 copied; chart1 skipped!
    assert.equal(r3.uploadsTotal, 2);
    assert.equal(listSnapshots(backupDir).length, 2);

    // Delete chart1 and trigger 3rd snapshot -> mirror removes orphan & prunes snapshots to maxSnapshots=2
    fs.unlinkSync(path.join(UPLOADS_DIR, chartName));
    const r4 = runPcBackup({
      dataDir: sourceDataDir,
      backupDir,
      maxSnapshots: 2,
      checkpointFn,
      now: new Date('2026-12-18T12:00:00Z'),
    });
    assert.equal(r4.status, 'ok');
    assert.equal(r4.snapshotCount, 2);
    assert.equal(listSnapshots(backupDir).length, 2);
    assert.equal(fs.existsSync(path.join(backupDir, 'latest-mirror', 'uploads', chartName)), false);
    assert.equal(fs.existsSync(path.join(backupDir, 'latest-mirror', 'uploads', chart2)), true);

    // Reject overlapping backupDir inside sourceDataDir
    assert.throws(
      () =>
        runPcBackup({
          dataDir: sourceDataDir,
          backupDir: path.join(sourceDataDir, 'nested-backup'),
        }),
      /cannot overlap/i
    );
  });

  it('exports journal, uploads, prefs, and migrates decrypted IBKR token into portable USB vault', async () => {
    const usbRoot = path.join(tempRoot, 'usb-export-target');
    const res = await exportJournalToPortableDir({
      sourceDataDir,
      targetRootDir: usbRoot,
      passphrase: 'migrate-pass-2026',
      ibkrConfig: {
        token: 'my-existing-ibkr-flex-token-7777',
        queryId: '554433',
        etfTickers: ['VOO', 'QQQM'],
        syncCapital: true,
        importClosedTrades: true,
      },
      checkpointFn: () => db.exec('PRAGMA wal_checkpoint(TRUNCATE);'),
    });

    assert.equal(res.ok, true);
    assert.equal(res.migratedIbkr, true);
    assert.equal(res.tradesCount, 1);
    assert.equal(res.targetDataDir, path.join(usbRoot, 'data'));
    assert.ok(fs.existsSync(path.join(usbRoot, 'data', 'portable.json')));
    assert.ok(fs.existsSync(path.join(usbRoot, 'data', 'journal.db')));
    assert.ok(fs.existsSync(path.join(usbRoot, 'data', 'ui-preferences.json')));

    const exportedIbkr = JSON.parse(
      fs.readFileSync(path.join(usbRoot, 'data', 'ibkr-flex.json'), 'utf8')
    );
    assert.equal(exportedIbkr.token, undefined);
    assert.equal(exportedIbkr.tokenEncrypted, undefined);
    assert.equal(isPortableEnvelope(exportedIbkr), true);
    assert.equal(exportedIbkr.queryId, '554433');

    const dek = await unwrapDekWithPassphrase(exportedIbkr, 'migrate-pass-2026');
    assert.equal(decryptTokenWithDek(exportedIbkr, dek), 'my-existing-ibkr-flex-token-7777');
  });
});
