import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell } from 'electron';
import {
  getDefaultPcBackupDir,
  PORTABLE_MARKER_FILE,
  readPcBackupConfig,
  resolveRuntimePaths,
  writePcBackupConfig,
} from './portable.js';
import { initUpdater } from './updater.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function migrateLegacyApexSwingData(targetDir) {
  const legacyDir = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'ApexSwing')
    : path.join(os.homedir(), '.apexswing');

  if (path.resolve(legacyDir) === path.resolve(targetDir)) return;

  const legacyDb = path.join(legacyDir, 'journal.db');
  const targetDb = path.join(targetDir, 'journal.db');

  if (fs.existsSync(targetDb) || !fs.existsSync(legacyDb)) return;

  try {
    let checkpointed = false;
    try {
      const tmpDb = new DatabaseSync(legacyDb);
      tmpDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      tmpDb.close();
      checkpointed = true;
    } catch {
      // Proceed with direct copy (including WAL/SHM if present)
    }

    fs.copyFileSync(legacyDb, targetDb);
    if (!checkpointed) {
      for (const suffix of ['-wal', '-shm']) {
        const srcWal = `${legacyDb}${suffix}`;
        const dstWal = `${targetDb}${suffix}`;
        if (fs.existsSync(srcWal) && !fs.existsSync(dstWal)) {
          fs.copyFileSync(srcWal, dstWal);
        }
      }
    }

    const legacyIbkr = path.join(legacyDir, 'ibkr-flex.json');
    const targetIbkr = path.join(targetDir, 'ibkr-flex.json');
    if (fs.existsSync(legacyIbkr) && !fs.existsSync(targetIbkr)) {
      fs.copyFileSync(legacyIbkr, targetIbkr);
    }

    const legacyUploads = path.join(legacyDir, 'uploads');
    const targetUploads = path.join(targetDir, 'uploads');
    if (fs.existsSync(legacyUploads)) {
      fs.mkdirSync(targetUploads, { recursive: true });
      for (const file of fs.readdirSync(legacyUploads)) {
        const src = path.join(legacyUploads, file);
        const dst = path.join(targetUploads, file);
        if (fs.statSync(src).isFile() && !fs.existsSync(dst)) {
          fs.copyFileSync(src, dst);
        }
      }
    }
  } catch (err) {
    try {
      fs.appendFileSync(
        path.join(targetDir, 'desktop.log'),
        `[${new Date().toISOString()}] Legacy migration warning: ${err?.message || String(err)}\n`
      );
    } catch {
      // Ignore logging failure
    }
  }
}

const runtimePaths = resolveRuntimePaths({
  execPath: process.execPath,
  isPackaged: app.isPackaged,
  env: process.env,
  homedir: os.homedir(),
});

const DATA_DIR = runtimePaths.dataDir;
const IS_DATA_DIR_OVERRIDDEN = runtimePaths.isOverridden;
const IS_PORTABLE = runtimePaths.isPortable;
const HOST_LOCAL_DIR = runtimePaths.hostLocalDir;

process.env.APEXSWING_DATA_DIR = DATA_DIR;
process.env.WTJ_PORTABLE_MODE = IS_PORTABLE ? '1' : '0';
fs.mkdirSync(DATA_DIR, { recursive: true });

if (runtimePaths.userDataDir) {
  app.setPath('userData', runtimePaths.userDataDir);
}
if (!IS_DATA_DIR_OVERRIDDEN && !IS_PORTABLE) {
  migrateLegacyApexSwingData(DATA_DIR);
}

let mainWindow = null;
let serverHandle = null;
let isQuitting = false;
let portableBackupApi = null;
let dbRef = null;
let readRawIbkrConfigRef = null;

function logDesktop(prefix, errOrMsg) {
  try {
    const detail = errOrMsg instanceof Error ? errOrMsg.stack || errOrMsg.message : String(errOrMsg);
    fs.appendFileSync(
      path.join(DATA_DIR, 'desktop.log'),
      `[${new Date().toISOString()}] ${prefix}: ${detail}\n`
    );
  } catch {
    // Ignore logging failure
  }
}

function getDefaultBackupDirSafe() {
  let docsDir = '';
  try {
    docsDir = app.getPath('documents');
  } catch {
    docsDir = path.join(os.homedir(), 'Documents');
  }
  return getDefaultPcBackupDir({ documentsDir: docsDir, homedir: os.homedir() });
}

function buildPortableStatusPayload() {
  const defaultBackupDir = getDefaultBackupDirSafe();
  const cfg = readPcBackupConfig(HOST_LOCAL_DIR, {
    defaultBackupDir,
    isPortable: IS_PORTABLE,
  });
  const snapshotCount = portableBackupApi ? portableBackupApi.listSnapshots(cfg.backupDir).length : 0;

  return {
    isPortable: IS_PORTABLE,
    mode: runtimePaths.mode,
    dataDir: DATA_DIR,
    portableRoot: runtimePaths.portableRoot,
    autoBackup: {
      enabled: cfg.enabled,
      backupDir: cfg.backupDir,
      defaultBackupDir,
      maxSnapshots: cfg.maxSnapshots,
      snapshotCount,
      lastBackupAt: cfg.lastBackupAt,
      lastBackupStatus: cfg.lastBackupStatus,
      lastBackupMessage: cfg.lastBackupMessage,
      lastBackupSummary: cfg.lastBackupSummary,
    },
  };
}

function runConfiguredPcBackup({ force = false, checkpointDb = false } = {}) {
  if (!portableBackupApi) return null;
  const defaultBackupDir = getDefaultBackupDirSafe();
  const cfg = readPcBackupConfig(HOST_LOCAL_DIR, {
    defaultBackupDir,
    isPortable: IS_PORTABLE,
  });

  if (!force && !cfg.enabled) {
    return { status: 'disabled' };
  }

  const checkpointFn =
    checkpointDb && dbRef
      ? () => {
          try {
            dbRef.exec('PRAGMA wal_checkpoint(TRUNCATE);');
          } catch {
            // Ignore live checkpoint error
          }
        }
      : null;

  try {
    const result = portableBackupApi.runPcBackup({
      dataDir: DATA_DIR,
      backupDir: cfg.backupDir,
      maxSnapshots: cfg.maxSnapshots,
      force,
      checkpointFn,
    });

    if (result.status === 'ok') {
      writePcBackupConfig(
        HOST_LOCAL_DIR,
        {
          lastBackupAt: result.backedUpAt || new Date().toISOString(),
          lastBackupStatus: 'ok',
          lastBackupMessage: result.message,
          lastBackupSummary: {
            trades: result.trades ?? 0,
            uploadsCopied: result.uploadsCopied ?? 0,
            uploadsTotal: result.uploadsTotal ?? 0,
            snapshotFile: result.snapshotFile ?? null,
            snapshotCount: result.snapshotCount ?? 0,
            durationMs: result.durationMs ?? 0,
          },
        },
        { defaultBackupDir, isPortable: IS_PORTABLE }
      );
    } else if (result.status === 'skipped') {
      writePcBackupConfig(
        HOST_LOCAL_DIR,
        {
          lastBackupStatus: 'skipped',
          lastBackupMessage: result.message,
        },
        { defaultBackupDir, isPortable: IS_PORTABLE }
      );
    }
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logDesktop('PC auto-backup error', err);
    writePcBackupConfig(
      HOST_LOCAL_DIR,
      {
        lastBackupStatus: 'error',
        lastBackupMessage: msg,
      },
      { defaultBackupDir, isPortable: IS_PORTABLE }
    );
    return { status: 'error', error: msg };
  }
}

const skipSingleInstanceLock = IS_DATA_DIR_OVERRIDDEN && !IS_PORTABLE;
const gotLock = skipSingleInstanceLock ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else if (!skipSingleInstanceLock) {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

const TITLEBAR_OVERLAY_HEIGHT = 55;

function getTitleBarOverlayOptions(theme = 'dark') {
  if (theme === 'light') {
    return {
      color: '#00000000',
      symbolColor: '#1D1D1F',
      height: TITLEBAR_OVERLAY_HEIGHT,
    };
  }
  return {
    color: '#00000000',
    symbolColor: '#F5F5F7',
    height: TITLEBAR_OVERLAY_HEIGHT,
  };
}

function setupApplicationMenu() {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }

  // macOS requires an Edit menu for standard Cmd+C/V/X/A/Z shortcuts and an App menu for Cmd+Q/H.
  const template = [
    { role: 'appMenu' },
    { role: 'editMenu' },
    {
      role: 'viewMenu',
      submenu: [
        ...(!app.isPackaged
          ? [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' }]
          : []),
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(appUrl, { isDevInstance = false } = {}) {
  const isMac = process.platform === 'darwin';
  const devIconPath = path.join(ROOT_DIR, 'build', 'dev-icon.ico');
  const usbIconAsarPath = path.join(ROOT_DIR, 'build', 'usb-icon.ico');
  const usbIconExePath = path.join(path.dirname(process.execPath), 'usb-icon.ico');
  const prodIconPath = path.join(ROOT_DIR, 'build', 'icon.ico');
  const iconPath = isDevInstance && fs.existsSync(devIconPath)
    ? devIconPath
    : IS_PORTABLE && fs.existsSync(usbIconExePath)
    ? usbIconExePath
    : IS_PORTABLE && fs.existsSync(usbIconAsarPath)
    ? usbIconAsarPath
    : prodIconPath;
  const baseTitle = isDevInstance
    ? '[DEV] Wavy Trade Journal (WTJ)'
    : 'Wavy Trade Journal (WTJ)';

  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    title: baseTitle,
    backgroundColor: '#0A0A0C',
    show: false,
    autoHideMenuBar: true,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 16, y: 20 } }
      : { titleBarOverlay: getTitleBarOverlayOptions('dark') }),
    ...(!isMac && fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (isDevInstance) {
    win.on('page-title-updated', (event, pageTitle) => {
      if (!pageTitle.startsWith('[DEV] ')) {
        event.preventDefault();
        win.setTitle(`[DEV] ${pageTitle}`);
      }
    });
  }

  win.once('ready-to-show', () => {
    win.show();
  });

  const localOrigin = new URL(appUrl).origin;
  const isSameLocalOrigin = (targetUrl) => {
    try {
      return new URL(targetUrl).origin === localOrigin;
    } catch {
      return false;
    }
  };

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSameLocalOrigin(url)) {
      return { action: 'allow' };
    }
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (!isSameLocalOrigin(url)) {
      event.preventDefault();
      if (url.startsWith('http://') || url.startsWith('https://')) {
        shell.openExternal(url).catch(() => {});
      }
    }
  });

  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      if (input.key === 'F12') {
        win.webContents.toggleDevTools();
      } else if (input.key === 'F5' || ((input.control || input.meta) && input.key.toLowerCase() === 'r')) {
        event.preventDefault();
        if (input.shift) {
          win.webContents.reloadIgnoringCache();
        } else {
          win.webContents.reload();
        }
      }
    });
  }

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  win.loadURL(appUrl);
  return win;
}

async function boot() {
  setupApplicationMenu();

  const { setTokenCryptoProvider } = await import('../server/services/tokenCrypto.js');
  if (await safeStorage.isAsyncEncryptionAvailable()) {
    setTokenCryptoProvider({
      isAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
      backendName:
        process.platform === 'win32'
          ? 'Windows DPAPI'
          : process.platform === 'darwin'
            ? 'macOS Keychain'
            : 'OS Keyring',
      encrypt: async (plaintext) =>
        (await safeStorage.encryptStringAsync(String(plaintext))).toString('base64'),
      decrypt: async (ciphertext) =>
        safeStorage.decryptStringAsync(Buffer.from(String(ciphertext), 'base64')),
    });
  }

  const { startServer } = await import('../server/index.js');
  const { db } = await import('../server/db.js');
  const { readRawIbkrConfig } = await import('../server/routes/ibkr.js');
  portableBackupApi = await import('../server/services/portableBackup.js');
  dbRef = db;
  readRawIbkrConfigRef = readRawIbkrConfig;

  const listenPort =
    IS_DATA_DIR_OVERRIDDEN && Number(process.env.WTJ_PORT) > 0
      ? Number(process.env.WTJ_PORT)
      : 0;
  serverHandle = await startServer({
    host: '127.0.0.1',
    port: listenPort,
    writePidFile: false,
  });

  ipcMain.handle('app:get-version', () => app.getVersion());
  ipcMain.handle('app:get-window-meta', () => ({
    isDevInstance: !app.isPackaged && (Boolean(process.env.WTJ_DEV_URL) || (IS_DATA_DIR_OVERRIDDEN && !IS_PORTABLE)),
    isPortable: IS_PORTABLE,
    platform: process.platform,
  }));
  ipcMain.on('window:set-titlebar-theme', (event, theme) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed() && typeof win.setTitleBarOverlay === 'function') {
      try {
        win.setTitleBarOverlay(getTitleBarOverlayOptions(theme === 'light' ? 'light' : 'dark'));
      } catch {
        // Ignore on platforms where titleBarOverlay is unavailable
      }
    }
  });

  // Portable USB & automatic PC backup IPC handlers
  ipcMain.handle('portable:get-status', () => buildPortableStatusPayload());

  ipcMain.handle('portable:update-backup-config', (_event, updates) => {
    const defaultBackupDir = getDefaultBackupDirSafe();
    writePcBackupConfig(HOST_LOCAL_DIR, updates || {}, {
      defaultBackupDir,
      isPortable: IS_PORTABLE,
    });
    return buildPortableStatusPayload();
  });

  ipcMain.handle('portable:choose-backup-folder', async () => {
    const defaultBackupDir = getDefaultBackupDirSafe();
    const cfg = readPcBackupConfig(HOST_LOCAL_DIR, {
      defaultBackupDir,
      isPortable: IS_PORTABLE,
    });
    const res = await dialog.showOpenDialog(mainWindow || undefined, {
      title: 'Choose PC Backup Folder',
      defaultPath: fs.existsSync(cfg.backupDir) ? cfg.backupDir : app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths?.[0]) {
      return { canceled: true, path: null };
    }
    return { canceled: false, path: res.filePaths[0] };
  });

  ipcMain.handle('portable:open-backup-folder', async () => {
    const defaultBackupDir = getDefaultBackupDirSafe();
    const cfg = readPcBackupConfig(HOST_LOCAL_DIR, {
      defaultBackupDir,
      isPortable: IS_PORTABLE,
    });
    fs.mkdirSync(cfg.backupDir, { recursive: true });
    const errStr = await shell.openPath(cfg.backupDir);
    return { ok: !errStr, path: cfg.backupDir, error: errStr || null };
  });

  ipcMain.handle('portable:run-backup-now', () => {
    const result = runConfiguredPcBackup({ force: true, checkpointDb: true });
    return {
      result,
      status: buildPortableStatusPayload(),
    };
  });

  ipcMain.handle('portable:choose-usb-folder', async () => {
    const res = await dialog.showOpenDialog(mainWindow || undefined, {
      title: 'Select Portable USB Folder (e.g. E:\\WavyTradeJournal)',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths?.[0]) {
      return { canceled: true, path: null, hasAppFolder: false, hasExistingData: false };
    }
    const chosen = res.filePaths[0];
    const pickedDataDirectly =
      path.basename(chosen).toLowerCase() === 'data' &&
      (fs.existsSync(path.join(chosen, PORTABLE_MARKER_FILE)) ||
        fs.existsSync(path.join(path.dirname(chosen), 'app', 'Wavy Trade Journal.exe')));
    const rootDir = pickedDataDirectly ? path.dirname(chosen) : chosen;
    const dataDir = pickedDataDirectly ? chosen : path.join(chosen, 'data');
    return {
      canceled: false,
      path: rootDir,
      hasAppFolder: fs.existsSync(path.join(rootDir, 'app', 'Wavy Trade Journal.exe')),
      hasExistingData: fs.existsSync(path.join(dataDir, 'journal.db')),
    };
  });

  ipcMain.handle('portable:export-to-usb', async (_event, payload) => {
    const targetDir = String(payload?.targetDir || '').trim();
    const passphrase = String(payload?.passphrase || '');
    if (!targetDir) {
      throw new Error('Please choose a destination folder on your USB stick.');
    }

    const ibkrConfig = readRawIbkrConfigRef ? await readRawIbkrConfigRef() : null;
    if (ibkrConfig?.tokenDecryptFailed) {
      throw new Error(
        'Your saved IBKR token could not be decrypted on this PC. Re-save it in Settings → IBKR Sync before exporting.'
      );
    }

    return portableBackupApi.exportJournalToPortableDir({
      sourceDataDir: DATA_DIR,
      targetRootDir: targetDir,
      passphrase,
      ibkrConfig,
      checkpointFn: () => {
        if (dbRef) {
          dbRef.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        }
      },
    });
  });

  const devUrl = !app.isPackaged && process.env.WTJ_DEV_URL ? process.env.WTJ_DEV_URL : '';
  const windowUrl = devUrl || serverHandle.url;
  const isDevInstance = !app.isPackaged && (Boolean(devUrl) || (IS_DATA_DIR_OVERRIDDEN && !IS_PORTABLE));

  if (process.platform === 'darwin' && !app.isPackaged && app.dock) {
    const macDevIcon = path.join(ROOT_DIR, 'build', isDevInstance ? 'dev-icon.png' : 'icon.png');
    if (fs.existsSync(macDevIcon)) {
      try {
        app.dock.setIcon(macDevIcon);
      } catch {
        // Ignore dock icon failure in dev
      }
    }
  }

  mainWindow = createWindow(windowUrl, { isDevInstance });
  initUpdater({
    getMainWindow: () => mainWindow,
    rootDir: ROOT_DIR,
    dataDir: DATA_DIR,
    isPortable: IS_PORTABLE,
  });
}

if (gotLock) {
  app.whenReady().then(() => {
    boot().catch((err) => {
      logDesktop('BOOT ERROR', err);
      dialog.showErrorBox('Wavy Trade Journal Startup Error', err?.message || String(err));
      app.quit();
    });
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && serverHandle) {
      const devUrl = !app.isPackaged && process.env.WTJ_DEV_URL ? process.env.WTJ_DEV_URL : '';
      const windowUrl = devUrl || serverHandle.url;
      const isDevInstance = !app.isPackaged && (Boolean(devUrl) || (IS_DATA_DIR_OVERRIDDEN && !IS_PORTABLE));
      mainWindow = createWindow(windowUrl, { isDevInstance });
    }
  });

  app.on('before-quit', (event) => {
    if (serverHandle && !isQuitting) {
      event.preventDefault();
      isQuitting = true;
      const handle = serverHandle;
      serverHandle = null;
      handle
        .close()
        .catch(() => {})
        .then(() => {
          // SQLite is now checkpointed & closed — run automatic PC backup safely
          runConfiguredPcBackup({ force: false, checkpointDb: false });
        })
        .finally(() => {
          app.quit();
        });
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
