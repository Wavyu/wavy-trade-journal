import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell } from 'electron';
import { initUpdater } from './updater.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function resolveDataDir() {
  const override = process.env.WTJ_DATA_DIR || process.env.APEXSWING_DATA_DIR;
  if (override) {
    return { dir: path.resolve(override), isOverridden: true };
  }
  const defaultDir = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'WavyTradeJournal')
    : path.join(os.homedir(), '.wavy-trade-journal');
  return { dir: defaultDir, isOverridden: false };
}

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

const { dir: DATA_DIR, isOverridden: IS_DATA_DIR_OVERRIDDEN } = resolveDataDir();
process.env.APEXSWING_DATA_DIR = DATA_DIR;
fs.mkdirSync(DATA_DIR, { recursive: true });
if (IS_DATA_DIR_OVERRIDDEN) {
  app.setPath('userData', path.join(DATA_DIR, '.electron-userdata'));
} else {
  migrateLegacyApexSwingData(DATA_DIR);
}

let mainWindow = null;
let serverHandle = null;
let isQuitting = false;

const gotLock = IS_DATA_DIR_OVERRIDDEN ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else if (!IS_DATA_DIR_OVERRIDDEN) {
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

function createWindow(appUrl, { isDevInstance = false } = {}) {
  const devIconPath = path.join(ROOT_DIR, 'build', 'dev-icon.ico');
  const prodIconPath = path.join(ROOT_DIR, 'build', 'icon.ico');
  const iconPath = isDevInstance && fs.existsSync(devIconPath) ? devIconPath : prodIconPath;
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
    titleBarStyle: 'hidden',
    ...(process.platform !== 'darwin'
      ? { titleBarOverlay: getTitleBarOverlayOptions('dark') }
      : {}),
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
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
  Menu.setApplicationMenu(null);

  const { setTokenCryptoProvider } = await import('../server/services/tokenCrypto.js');
  if (await safeStorage.isAsyncEncryptionAvailable()) {
    setTokenCryptoProvider({
      isAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
      backendName: process.platform === 'win32' ? 'Windows DPAPI' : 'OS Keyring',
      encrypt: async (plaintext) =>
        (await safeStorage.encryptStringAsync(String(plaintext))).toString('base64'),
      decrypt: async (ciphertext) =>
        safeStorage.decryptStringAsync(Buffer.from(String(ciphertext), 'base64')),
    });
  }

  const { startServer } = await import('../server/index.js');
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
    isDevInstance: !app.isPackaged && (Boolean(process.env.WTJ_DEV_URL) || IS_DATA_DIR_OVERRIDDEN),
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

  const devUrl = !app.isPackaged && process.env.WTJ_DEV_URL ? process.env.WTJ_DEV_URL : '';
  const windowUrl = devUrl || serverHandle.url;
  const isDevInstance = !app.isPackaged && (Boolean(devUrl) || IS_DATA_DIR_OVERRIDDEN);

  mainWindow = createWindow(windowUrl, { isDevInstance });
  initUpdater({
    getMainWindow: () => mainWindow,
    rootDir: ROOT_DIR,
    dataDir: DATA_DIR,
  });
}

if (gotLock) {
  app.whenReady().then(() => {
    boot().catch((err) => {
      const msg = err?.stack || String(err);
      try {
        fs.appendFileSync(path.join(DATA_DIR, 'desktop.log'), `[${new Date().toISOString()}] BOOT ERROR:\n${msg}\n`);
      } catch {
        // Ignore logging failure
      }
      dialog.showErrorBox('Wavy Trade Journal Startup Error', err?.message || String(err));
      app.quit();
    });
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && serverHandle) {
      const devUrl = !app.isPackaged && process.env.WTJ_DEV_URL ? process.env.WTJ_DEV_URL : '';
      const windowUrl = devUrl || serverHandle.url;
      const isDevInstance = !app.isPackaged && (Boolean(devUrl) || IS_DATA_DIR_OVERRIDDEN);
      mainWindow = createWindow(windowUrl, { isDevInstance });
    }
  });

  app.on('before-quit', (event) => {
    if (serverHandle && !isQuitting) {
      event.preventDefault();
      isQuitting = true;
      serverHandle
        .close()
        .catch(() => {})
        .finally(() => {
          serverHandle = null;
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
