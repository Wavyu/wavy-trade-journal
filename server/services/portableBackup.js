import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  atomicWriteJson,
  clampMaxSnapshots,
  DEFAULT_MAX_SNAPSHOTS,
  ensurePortableConfig,
  PORTABLE_MARKER_FILE,
} from '../../electron/portable.js';
import { buildExportPlan } from '../routes/backup.js';
import { resolveBackupLimits } from './backupLimits.js';
import {
  createPortableTokenEnvelope,
  isPortableEnvelope,
} from './portableTokenVault.js';

const MIRROR_DIR_NAME = 'latest-mirror';
const SNAPSHOTS_DIR_NAME = 'snapshots';
const MANIFEST_FILE_NAME = 'backup-manifest.json';

function isSubPath(parentDir, candidateDir) {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidateDir));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function atomicCopyFile(srcPath, dstPath) {
  fs.mkdirSync(path.dirname(dstPath), { recursive: true });
  const tmpPath = `${dstPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.copyFileSync(srcPath, tmpPath);
  fs.renameSync(tmpPath, dstPath);
}

function listUploadFiles(uploadsDir) {
  if (!fs.existsSync(uploadsDir)) return [];
  const entries = fs.readdirSync(uploadsDir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fullPath = path.join(uploadsDir, entry.name);
    const stat = fs.statSync(fullPath);
    files.push({
      name: entry.name,
      size: stat.size,
      mtimeMs: Math.round(stat.mtimeMs),
    });
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  return files;
}

export function computeDataFingerprint(dataDir) {
  const dbPath = path.join(dataDir, 'journal.db');
  const dbSha256 = fs.existsSync(dbPath) ? sha256File(dbPath) : '';

  const hash = crypto.createHash('sha256');
  hash.update(`db:${dbSha256}\n`);

  for (const jsonName of ['ui-preferences.json', 'ibkr-flex.json', PORTABLE_MARKER_FILE]) {
    const p = path.join(dataDir, jsonName);
    if (fs.existsSync(p)) {
      hash.update(`${jsonName}:${sha256File(p)}\n`);
    } else {
      hash.update(`${jsonName}:MISSING\n`);
    }
  }

  const uploadFiles = listUploadFiles(path.join(dataDir, 'uploads'));
  for (const f of uploadFiles) {
    hash.update(`upload:${f.name}:${f.size}:${f.mtimeMs}\n`);
  }

  return {
    fingerprint: hash.digest('hex'),
    dbSha256,
    uploadFiles,
  };
}

function formatSnapshotTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return [
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`,
  ].join('_');
}

function syncIncrementalMirror(dataDir, mirrorDir, uploadFiles) {
  fs.mkdirSync(mirrorDir, { recursive: true });
  const mirrorUploadsDir = path.join(mirrorDir, 'uploads');
  fs.mkdirSync(mirrorUploadsDir, { recursive: true });

  // 1. Copy SQLite DB atomically and remove any stale WAL/SHM files in mirror
  const srcDb = path.join(dataDir, 'journal.db');
  const dstDb = path.join(mirrorDir, 'journal.db');
  atomicCopyFile(srcDb, dstDb);
  for (const suffix of ['-wal', '-shm']) {
    const stale = `${dstDb}${suffix}`;
    if (fs.existsSync(stale)) {
      try {
        fs.unlinkSync(stale);
      } catch {
        // Best-effort cleanup
      }
    }
  }

  // 2. Mirror small JSON config/state files
  for (const jsonName of ['ui-preferences.json', 'ibkr-flex.json', PORTABLE_MARKER_FILE]) {
    const src = path.join(dataDir, jsonName);
    const dst = path.join(mirrorDir, jsonName);
    if (fs.existsSync(src)) {
      atomicCopyFile(src, dst);
    } else if (fs.existsSync(dst)) {
      try {
        fs.unlinkSync(dst);
      } catch {
        // Best-effort cleanup
      }
    }
  }

  // 3. Incrementally mirror uploads/ (copy only new or modified files, prune deleted ones)
  const srcUploadsDir = path.join(dataDir, 'uploads');
  const expectedNames = new Set(uploadFiles.map((f) => f.name));
  let uploadsCopied = 0;

  for (const f of uploadFiles) {
    const srcFile = path.join(srcUploadsDir, f.name);
    const dstFile = path.join(mirrorUploadsDir, f.name);
    let needsCopy = true;
    if (fs.existsSync(dstFile)) {
      try {
        const dstStat = fs.statSync(dstFile);
        if (dstStat.isFile() && dstStat.size === f.size && Math.round(dstStat.mtimeMs) === f.mtimeMs) {
          needsCopy = false;
        }
      } catch {
        needsCopy = true;
      }
    }
    if (needsCopy) {
      atomicCopyFile(srcFile, dstFile);
      try {
        const srcStat = fs.statSync(srcFile);
        fs.utimesSync(dstFile, srcStat.atime, srcStat.mtime);
      } catch {
        // Ignore mtime preservation failure
      }
      uploadsCopied += 1;
    }
  }

  // Remove orphaned uploads no longer in source
  for (const entry of fs.readdirSync(mirrorUploadsDir, { withFileTypes: true })) {
    if (entry.isFile() && !expectedNames.has(entry.name)) {
      try {
        fs.unlinkSync(path.join(mirrorUploadsDir, entry.name));
      } catch {
        // Ignore cleanup failure
      }
    }
  }

  return {
    uploadsCopied,
    uploadsTotal: uploadFiles.length,
  };
}

function writeNdjsonSnapshotFromDbFile(dbPath, uploadsDir, outPath, limits) {
  const effectiveLimits = resolveBackupLimits(limits);
  const tmpPath = `${outPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const readDb = new DatabaseSync(dbPath, { open: true, readOnly: true });
  try {
    const tradesCount = Number(readDb.prepare('SELECT COUNT(*) AS cnt FROM trades').get()?.cnt ?? 0);
    const plan = buildExportPlan(readDb, uploadsDir, effectiveLimits);

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const fd = fs.openSync(tmpPath, 'w');
    try {
      fs.writeSync(fd, plan.headerLine, null, 'utf8');
      for (const item of plan.imagePlan) {
        const b64 = fs.readFileSync(item.abs).toString('base64');
        const line = `${JSON.stringify({
          type: 'image',
          path: item.imgPath,
          mime: item.mime,
          data_base64: b64,
        })}\n`;
        fs.writeSync(fd, line, null, 'utf8');
      }
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, outPath);
    return {
      tradesCount,
      imageCount: plan.imagePlan.length,
      totalBytes: plan.totalBytes,
    };
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup error
      }
    }
    throw err;
  } finally {
    try {
      readDb.close();
    } catch {
      // Ignore close error
    }
  }
}

export function listSnapshots(backupDir) {
  const snapshotsDir = path.join(backupDir, SNAPSHOTS_DIR_NAME);
  if (!fs.existsSync(snapshotsDir)) return [];
  const files = fs
    .readdirSync(snapshotsDir, { withFileTypes: true })
    .filter(
      (e) =>
        e.isFile() &&
        ((e.name.startsWith('wtj-backup-') && e.name.endsWith('.wtj.ndjson')) ||
          (e.name.startsWith('journal-') && e.name.endsWith('.db')))
    )
    .map((e) => e.name)
    .sort((a, b) => b.localeCompare(a)); // newest first
  return files;
}

function pruneSnapshots(backupDir, maxSnapshots) {
  const limit = clampMaxSnapshots(maxSnapshots, DEFAULT_MAX_SNAPSHOTS);
  const snapshotsDir = path.join(backupDir, SNAPSHOTS_DIR_NAME);
  const files = listSnapshots(backupDir);
  let prunedCount = 0;

  for (let i = limit; i < files.length; i += 1) {
    try {
      fs.unlinkSync(path.join(snapshotsDir, files[i]));
      prunedCount += 1;
    } catch {
      // Ignore prune failure
    }
  }

  return {
    keptCount: Math.min(files.length, limit),
    prunedCount,
  };
}

/**
 * Runs an incremental mirror + rolling .wtj.ndjson snapshot backup to the host PC.
 * Designed to run cleanly right after SQLite closes on exit, or on-demand via "Back Up Now".
 */
export function runPcBackup({
  dataDir,
  backupDir,
  maxSnapshots = DEFAULT_MAX_SNAPSHOTS,
  force = false,
  checkpointFn = null,
  limits = undefined,
  machineName = os.hostname(),
  now = new Date(),
} = {}) {
  const startedAt = Date.now();
  const resolvedDataDir = path.resolve(dataDir);
  const resolvedBackupDir = path.resolve(backupDir);

  if (isSubPath(resolvedDataDir, resolvedBackupDir) || isSubPath(resolvedBackupDir, resolvedDataDir)) {
    throw new Error('Backup destination folder cannot overlap with the active journal data folder.');
  }

  if (typeof checkpointFn === 'function') {
    checkpointFn();
  }

  const dbPath = path.join(resolvedDataDir, 'journal.db');
  if (!fs.existsSync(dbPath)) {
    return {
      status: 'skipped',
      changed: false,
      message: 'No journal database found to back up yet.',
      backupDir: resolvedBackupDir,
      snapshotCount: listSnapshots(resolvedBackupDir).length,
      durationMs: Date.now() - startedAt,
    };
  }

  const mirrorDir = path.join(resolvedBackupDir, MIRROR_DIR_NAME);
  const snapshotsDir = path.join(resolvedBackupDir, SNAPSHOTS_DIR_NAME);
  const manifestPath = path.join(mirrorDir, MANIFEST_FILE_NAME);

  const current = computeDataFingerprint(resolvedDataDir);

  let prevManifest = null;
  if (fs.existsSync(manifestPath)) {
    try {
      prevManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      prevManifest = null;
    }
  }

  if (
    !force &&
    prevManifest &&
    prevManifest.fingerprint === current.fingerprint &&
    fs.existsSync(path.join(mirrorDir, 'journal.db'))
  ) {
    const snapshotCount = listSnapshots(resolvedBackupDir).length;
    return {
      status: 'skipped',
      changed: false,
      backedUpAt: prevManifest.backedUpAt || now.toISOString(),
      message: 'No journal changes since last backup on this PC.',
      backupDir: resolvedBackupDir,
      trades: Number(prevManifest.tradesCount ?? 0),
      uploadsCopied: 0,
      uploadsTotal: current.uploadFiles.length,
      snapshotFile: prevManifest.snapshotFile || null,
      snapshotCount,
      durationMs: Date.now() - startedAt,
    };
  }

  // 1. Update incremental latest-mirror/
  const { uploadsCopied, uploadsTotal } = syncIncrementalMirror(
    resolvedDataDir,
    mirrorDir,
    current.uploadFiles
  );

  // 2. Write rolling timestamped .wtj.ndjson snapshot (fallback to timestamped .db if over NDJSON size cap)
  fs.mkdirSync(snapshotsDir, { recursive: true });
  const stamp = formatSnapshotTimestamp(now);
  let snapshotFile = `wtj-backup-${stamp}.wtj.ndjson`;
  let snapshotPath = path.join(snapshotsDir, snapshotFile);
  if (fs.existsSync(snapshotPath)) {
    snapshotFile = `wtj-backup-${stamp}-${crypto.randomBytes(2).toString('hex')}.wtj.ndjson`;
    snapshotPath = path.join(snapshotsDir, snapshotFile);
  }

  let tradesCount = 0;
  let snapshotFormat = 'ndjson';
  const mirrorDbPath = path.join(mirrorDir, 'journal.db');
  const mirrorUploadsDir = path.join(mirrorDir, 'uploads');

  try {
    const snapStats = writeNdjsonSnapshotFromDbFile(mirrorDbPath, mirrorUploadsDir, snapshotPath, limits);
    tradesCount = snapStats.tradesCount;
  } catch {
    // Fallback: raw SQLite DB snapshot so backup never fails due to large chart uploads
    snapshotFormat = 'sqlite-db';
    snapshotFile = `journal-${stamp}.db`;
    snapshotPath = path.join(snapshotsDir, snapshotFile);
    atomicCopyFile(mirrorDbPath, snapshotPath);
    try {
      const readDb = new DatabaseSync(mirrorDbPath, { open: true, readOnly: true });
      try {
        tradesCount = Number(readDb.prepare('SELECT COUNT(*) AS cnt FROM trades').get()?.cnt ?? 0);
      } finally {
        readDb.close();
      }
    } catch {
      tradesCount = 0;
    }
  }

  // 3. Prune older snapshots beyond retention limit
  const { keptCount } = pruneSnapshots(resolvedBackupDir, maxSnapshots);

  // 4. Write backup manifest atomically
  const backedUpAt = now.toISOString();
  const manifest = {
    version: 1,
    backedUpAt,
    machineName,
    fingerprint: current.fingerprint,
    dbSha256: current.dbSha256,
    tradesCount,
    uploadsTotal,
    uploadsCopied,
    snapshotFile,
    snapshotFormat,
  };
  atomicWriteJson(manifestPath, manifest);

  return {
    status: 'ok',
    changed: true,
    backedUpAt,
    message: `Backed up ${tradesCount} trade${tradesCount === 1 ? '' : 's'} & ${uploadsTotal} file${uploadsTotal === 1 ? '' : 's'} to this PC.`,
    backupDir: resolvedBackupDir,
    trades: tradesCount,
    uploadsCopied,
    uploadsTotal,
    snapshotFile,
    snapshotFormat,
    snapshotCount: keptCount,
    durationMs: Date.now() - startedAt,
  };
}

/**
 * One-click migration from PC #1's installed journal to a Portable USB folder.
 * Decrypts nothing itself — caller passes the already-decrypted IBKR config (from PC #1's DPAPI)
 * and a user-chosen passphrase so the Flex token is written in portable AES-256-GCM format.
 */
export async function exportJournalToPortableDir({
  sourceDataDir,
  targetRootDir,
  passphrase = '',
  ibkrConfig = null,
  checkpointFn = null,
} = {}) {
  const resolvedSource = path.resolve(sourceDataDir);
  const rawTarget = path.resolve(targetRootDir);

  if (!rawTarget) {
    throw new Error('Target USB folder is required.');
  }

  // Allow user to pick either `<USB>\WavyTradeJournal` OR `<USB>\WavyTradeJournal\data`
  const pickedDataDirectly =
    path.basename(rawTarget).toLowerCase() === 'data' &&
    (fs.existsSync(path.join(rawTarget, PORTABLE_MARKER_FILE)) ||
      fs.existsSync(path.join(path.dirname(rawTarget), 'app', 'Wavy Trade Journal.exe')));

  const resolvedTargetRoot = pickedDataDirectly ? path.dirname(rawTarget) : rawTarget;
  const resolvedTargetData = pickedDataDirectly ? rawTarget : path.join(rawTarget, 'data');

  if (
    isSubPath(resolvedSource, resolvedTargetData) ||
    isSubPath(resolvedTargetData, resolvedSource)
  ) {
    throw new Error('Target USB folder must be different from your current active journal folder.');
  }

  if (typeof checkpointFn === 'function') {
    checkpointFn();
  }

  const srcDb = path.join(resolvedSource, 'journal.db');
  if (!fs.existsSync(srcDb)) {
    throw new Error('Source journal.db not found.');
  }

  fs.mkdirSync(resolvedTargetData, { recursive: true });
  fs.mkdirSync(path.join(resolvedTargetData, 'uploads'), { recursive: true });

  // 1. Copy cleanly checkpointed SQLite DB + wipe any stale WAL/SHM in target
  const dstDb = path.join(resolvedTargetData, 'journal.db');
  atomicCopyFile(srcDb, dstDb);
  for (const suffix of ['-wal', '-shm']) {
    const stale = `${dstDb}${suffix}`;
    if (fs.existsSync(stale)) {
      try {
        fs.unlinkSync(stale);
      } catch {
        // Ignore cleanup error
      }
    }
  }

  let tradesCount = 0;
  try {
    const readDb = new DatabaseSync(dstDb, { open: true, readOnly: true });
    try {
      tradesCount = Number(readDb.prepare('SELECT COUNT(*) AS cnt FROM trades').get()?.cnt ?? 0);
    } finally {
      readDb.close();
    }
  } catch {
    tradesCount = 0;
  }

  // 2. Copy ui-preferences.json if present
  const srcPrefs = path.join(resolvedSource, 'ui-preferences.json');
  if (fs.existsSync(srcPrefs)) {
    atomicCopyFile(srcPrefs, path.join(resolvedTargetData, 'ui-preferences.json'));
  }

  // 3. Copy all uploads (charts + custom background)
  const uploadFiles = listUploadFiles(path.join(resolvedSource, 'uploads'));
  const srcUploadsDir = path.join(resolvedSource, 'uploads');
  const dstUploadsDir = path.join(resolvedTargetData, 'uploads');
  for (const f of uploadFiles) {
    atomicCopyFile(path.join(srcUploadsDir, f.name), path.join(dstUploadsDir, f.name));
  }

  // 4. Create/preserve portable.json marker + vaultId
  const portableMeta = ensurePortableConfig(resolvedTargetData);

  // 5. Migrate IBKR Flex config into portable passphrase-encrypted envelope (no IBKR login needed!)
  let migratedIbkr = false;
  const dstIbkrPath = path.join(resolvedTargetData, 'ibkr-flex.json');

  if (ibkrConfig && ibkrConfig.token) {
    const envelope = await createPortableTokenEnvelope(ibkrConfig.token, passphrase, {
      vaultId: portableMeta.vaultId,
    });
    const { dek: _omitDek, ...publicEnvelope } = envelope;
    const portableIbkrPayload = {
      queryId: String(ibkrConfig.queryId || ''),
      etfTickers: Array.isArray(ibkrConfig.etfTickers) ? ibkrConfig.etfTickers : [],
      syncCapital: ibkrConfig.syncCapital ?? true,
      importClosedTrades: ibkrConfig.importClosedTrades ?? true,
      lastSyncAt: ibkrConfig.lastSyncAt || null,
      lastSyncSummary: ibkrConfig.lastSyncSummary || null,
      ...publicEnvelope,
    };
    atomicWriteJson(dstIbkrPath, portableIbkrPayload);
    migratedIbkr = true;
  } else if (ibkrConfig && isPortableEnvelope(ibkrConfig)) {
    // Already a portable envelope: copy directly and sync vaultId into portable.json
    const {
      token: _t,
      _dek: _d,
      tokenDecryptFailed: _f,
      portableLocked: _l,
      deviceAutoUnlockCached: _c,
      ...cleanEnvelope
    } = ibkrConfig;
    ensurePortableConfig(resolvedTargetData, { vaultId: cleanEnvelope.vaultId });
    atomicWriteJson(dstIbkrPath, cleanEnvelope);
    migratedIbkr = true;
  }

  const hasAppFolder = fs.existsSync(
    path.join(resolvedTargetRoot, 'app', 'Wavy Trade Journal.exe')
  );

  return {
    ok: true,
    targetRootDir: resolvedTargetRoot,
    targetDataDir: resolvedTargetData,
    vaultId: portableMeta.vaultId,
    tradesCount,
    uploadsCount: uploadFiles.length,
    migratedIbkr,
    hasAppFolder,
  };
}
