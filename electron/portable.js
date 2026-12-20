import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PORTABLE_MARKER_FILE = 'portable.json';
export const PC_BACKUP_CONFIG_FILE = 'pc-backup-config.json';
export const DEFAULT_MAX_SNAPSHOTS = 15;
export const MIN_MAX_SNAPSHOTS = 1;
export const MAX_MAX_SNAPSHOTS = 100;

export function getHostLocalDir({
  env = process.env,
  homedir = os.homedir(),
  platform = process.platform,
} = {}) {
  if (env.LOCALAPPDATA) {
    return path.join(env.LOCALAPPDATA, 'WavyTradeJournal');
  }
  if (platform === 'darwin') {
    return path.join(homedir, 'Library', 'Application Support', 'WavyTradeJournal');
  }
  return path.join(homedir, '.wavy-trade-journal');
}

export function getHostPortableCacheDir({
  env = process.env,
  homedir = os.homedir(),
  platform = process.platform,
} = {}) {
  if (env.LOCALAPPDATA) {
    return path.join(env.LOCALAPPDATA, 'WavyTradeJournal-PortableCache');
  }
  if (platform === 'darwin') {
    return path.join(homedir, 'Library', 'Caches', 'WavyTradeJournal-PortableCache');
  }
  return path.join(homedir, '.wavy-trade-journal-portable-cache');
}

export function getDefaultPcBackupDir({ documentsDir = '', homedir = os.homedir() } = {}) {
  const baseDocs = documentsDir && String(documentsDir).trim()
    ? path.resolve(String(documentsDir).trim())
    : path.join(homedir, 'Documents');
  return path.join(baseDocs, 'WavyTradeJournal-Backups');
}

export function clampMaxSnapshots(raw, fallback = DEFAULT_MAX_SNAPSHOTS) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_MAX_SNAPSHOTS, Math.max(MIN_MAX_SNAPSHOTS, Math.round(n)));
}

function hasPortableMarker(dir) {
  try {
    return fs.existsSync(path.join(dir, PORTABLE_MARKER_FILE));
  } catch {
    return false;
  }
}

/**
 * Resolves dataDir, portable mode, and Electron userData path.
 * Priority:
 *  1. Explicit WTJ_DATA_DIR / APEXSWING_DATA_DIR override (dev / tests)
 *  2. Explicit WTJ_PORTABLE_ROOT override
 *  3. Auto-detected portable.json in `<exeDir>/../data` (clean app\ + data\ layout)
 *     or `<exeDir>/data` (flat layout) when packaged
 *  4. Default installed `%LOCALAPPDATA%\WavyTradeJournal`
 */
export function resolveRuntimePaths({
  execPath = process.execPath,
  isPackaged = false,
  env = process.env,
  homedir = os.homedir(),
  platform = process.platform,
} = {}) {
  const hostLocalDir = getHostLocalDir({ env, homedir, platform });
  const hostPortableCacheDir = getHostPortableCacheDir({ env, homedir, platform });

  const override = env.WTJ_DATA_DIR || env.APEXSWING_DATA_DIR;
  if (override) {
    const resolvedDir = path.resolve(override);
    const isPortableOverride = env.WTJ_PORTABLE_MODE === '1' || hasPortableMarker(resolvedDir);
    return {
      mode: isPortableOverride ? 'portable' : 'override',
      dataDir: resolvedDir,
      isOverridden: true,
      isPortable: isPortableOverride,
      portableRoot: isPortableOverride ? path.dirname(resolvedDir) : null,
      userDataDir: isPortableOverride
        ? hostPortableCacheDir
        : path.join(resolvedDir, '.electron-userdata'),
      hostLocalDir,
    };
  }

  if (env.WTJ_PORTABLE_ROOT) {
    const root = path.resolve(env.WTJ_PORTABLE_ROOT);
    const dataDir = path.join(root, 'data');
    return {
      mode: 'portable',
      dataDir,
      isOverridden: false,
      isPortable: true,
      portableRoot: root,
      userDataDir: hostPortableCacheDir,
      hostLocalDir,
    };
  }

  if (isPackaged && execPath) {
    const exeDir = path.dirname(path.resolve(execPath));
    const candidates = [
      path.resolve(exeDir, '..', 'data'), // Clean root: <USB>\WavyTradeJournal\app\ + data\
      path.resolve(exeDir, 'data'),       // Flat layout: <USB>\WavyTradeJournal\data\
    ];
    for (const candidate of candidates) {
      if (hasPortableMarker(candidate)) {
        return {
          mode: 'portable',
          dataDir: candidate,
          isOverridden: false,
          isPortable: true,
          portableRoot: path.dirname(candidate),
          userDataDir: hostPortableCacheDir,
          hostLocalDir,
        };
      }
    }
  }

  return {
    mode: 'installed',
    dataDir: hostLocalDir,
    isOverridden: false,
    isPortable: false,
    portableRoot: null,
    userDataDir: null,
    hostLocalDir,
  };
}

export function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function readPortableConfig(dataDir) {
  const filePath = path.join(dataDir, PORTABLE_MARKER_FILE);
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      version: Number(parsed.version || 1),
      mode: 'portable',
      vaultId: typeof parsed.vaultId === 'string' && parsed.vaultId.trim() ? parsed.vaultId.trim() : null,
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : null,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
    };
  } catch {
    return null;
  }
}

export function ensurePortableConfig(dataDir, overrides = {}) {
  const existing = readPortableConfig(dataDir);
  const now = new Date().toISOString();
  const next = {
    version: 1,
    mode: 'portable',
    vaultId: overrides.vaultId || existing?.vaultId || crypto.randomUUID(),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  atomicWriteJson(path.join(dataDir, PORTABLE_MARKER_FILE), next);
  return next;
}

export function getPcBackupConfigPath(hostLocalDir) {
  return path.join(hostLocalDir, PC_BACKUP_CONFIG_FILE);
}

export function readPcBackupConfig(
  hostLocalDir,
  { defaultBackupDir, isPortable = false } = {}
) {
  const fallbackDir = defaultBackupDir || getDefaultPcBackupDir();
  const defaults = {
    enabled: Boolean(isPortable),
    backupDir: fallbackDir,
    maxSnapshots: DEFAULT_MAX_SNAPSHOTS,
    lastBackupAt: null,
    lastBackupStatus: null,
    lastBackupMessage: null,
    lastBackupSummary: null,
  };

  const configPath = getPcBackupConfigPath(hostLocalDir);
  try {
    if (!fs.existsSync(configPath)) return defaults;
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (!raw || typeof raw !== 'object') return defaults;
    const enabled =
      typeof raw.enabled === 'boolean'
        ? raw.enabled
        : Boolean(isPortable);
    const backupDir =
      typeof raw.backupDir === 'string' && raw.backupDir.trim()
        ? path.resolve(raw.backupDir.trim())
        : fallbackDir;
    return {
      enabled,
      backupDir,
      maxSnapshots: clampMaxSnapshots(raw.maxSnapshots, DEFAULT_MAX_SNAPSHOTS),
      lastBackupAt: typeof raw.lastBackupAt === 'string' ? raw.lastBackupAt : null,
      lastBackupStatus:
        raw.lastBackupStatus === 'ok' ||
        raw.lastBackupStatus === 'skipped' ||
        raw.lastBackupStatus === 'error'
          ? raw.lastBackupStatus
          : null,
      lastBackupMessage: typeof raw.lastBackupMessage === 'string' ? raw.lastBackupMessage : null,
      lastBackupSummary:
        raw.lastBackupSummary && typeof raw.lastBackupSummary === 'object'
          ? raw.lastBackupSummary
          : null,
    };
  } catch {
    return defaults;
  }
}

export function writePcBackupConfig(
  hostLocalDir,
  updates,
  { defaultBackupDir, isPortable = false } = {}
) {
  const current = readPcBackupConfig(hostLocalDir, { defaultBackupDir, isPortable });
  const next = {
    ...current,
    ...(typeof updates?.enabled === 'boolean' ? { enabled: updates.enabled } : {}),
    ...(typeof updates?.backupDir === 'string' && updates.backupDir.trim()
      ? { backupDir: path.resolve(updates.backupDir.trim()) }
      : {}),
    ...(updates?.maxSnapshots !== undefined
      ? { maxSnapshots: clampMaxSnapshots(updates.maxSnapshots, current.maxSnapshots) }
      : {}),
    ...(updates?.lastBackupAt !== undefined ? { lastBackupAt: updates.lastBackupAt } : {}),
    ...(updates?.lastBackupStatus !== undefined ? { lastBackupStatus: updates.lastBackupStatus } : {}),
    ...(updates?.lastBackupMessage !== undefined ? { lastBackupMessage: updates.lastBackupMessage } : {}),
    ...(updates?.lastBackupSummary !== undefined ? { lastBackupSummary: updates.lastBackupSummary } : {}),
  };
  atomicWriteJson(getPcBackupConfigPath(hostLocalDir), next);
  return next;
}
