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
    try {
      const tmpDb = new DatabaseSync(legacyDb);
      tmpDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      tmpDb.close();
    } catch {
      // Proceed with direct copy if checkpoint cannot run
    }

    fs.copyFileSync(legacyDb, targetDb);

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
if (!IS_DATA_DIR_OVERRIDDEN) {
  migrateLegacyApexSwingData(DATA_DIR);
}

let mainWindow = null;
let serverHandle = null;
let isQuitting = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function createWindow(appUrl) {
  const iconPath = path.join(ROOT_DIR, 'build', 'icon.ico');

  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    title: 'Wavy Trade Journal (WTJ)',
    backgroundColor: '#0A0A0C',
    show: false,
    autoHideMenuBar: true,
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  const localOrigin = new URL(appUrl).origin;

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      if (!url.startsWith(localOrigin)) {
        shell.openExternal(url).catch(() => {});
        return { action: 'deny' };
      }
    }
    return { action: 'allow' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(localOrigin)) {
      event.preventDefault();
      if (url.startsWith('http://') || url.startsWith('https://')) {
        shell.openExternal(url).catch(() => {});
      }
    }
  });

  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (_event, input) => {
      if (input.key === 'F12' && input.type === 'keyDown') {
        win.webContents.toggleDevTools();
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
  if (safeStorage.isEncryptionAvailable()) {
    setTokenCryptoProvider({
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      backendName: process.platform === 'win32' ? 'Windows DPAPI' : 'OS Keyring',
      encrypt: (plaintext) => safeStorage.encryptString(String(plaintext)).toString('base64'),
      decrypt: (ciphertext) =>
        safeStorage.decryptString(Buffer.from(String(ciphertext), 'base64')),
    });
  }

  const { startServer } = await import('../server/index.js');
  serverHandle = await startServer({
    host: '127.0.0.1',
    port: 0,
    writePidFile: false,
  });

  ipcMain.handle('app:get-version', () => app.getVersion());

  mainWindow = createWindow(serverHandle.url);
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
      mainWindow = createWindow(serverHandle.url);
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
