import fs from 'node:fs';
import path from 'node:path';
import { app, ipcMain, shell } from 'electron';
import electronUpdater from 'electron-updater';
import { isUpdaterConfigured } from './updaterConfig.js';

const { autoUpdater } = electronUpdater;

export function initUpdater({
  getMainWindow,
  rootDir,
  dataDir,
  isPortable = false,
  platform = process.platform,
}) {
  let state = { status: 'idle' };
  // Unsigned macOS builds cannot use Squirrel.Mac's in-place installer, so we
  // still check GitHub Releases for new versions and open the Releases page on click.
  const isManualMacUpdater = platform === 'darwin';

  const logFile = path.join(dataDir, 'updater.log');
  const writeLog = (msg) => {
    try {
      fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${msg}\n`);
    } catch {
      // Ignore log write failure
    }
  };

  const broadcast = (next) => {
    state = next;
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('updater:state', state);
    }
  };

  const configCheck = isPortable
    ? {
        ok: false,
        reason: 'Portable USB mode: update by replacing the app\\ folder (your data\\ folder stays intact).',
        releaseUrl: null,
      }
    : isUpdaterConfigured(rootDir, {
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
      });
  if (!configCheck.ok) {
    state = { status: 'disabled', message: configCheck.reason };
  } else {
    autoUpdater.autoDownload = !isManualMacUpdater;
    autoUpdater.autoInstallOnAppQuit = !isManualMacUpdater;
    autoUpdater.logger = {
      info: (m) => writeLog(`INFO: ${m}`),
      warn: (m) => writeLog(`WARN: ${m}`),
      error: (m) => writeLog(`ERROR: ${m}`),
      debug: () => {},
    };

    autoUpdater.on('checking-for-update', () => {
      broadcast({ status: 'checking' });
    });

    autoUpdater.on('update-available', (info) => {
      broadcast({
        status: 'available',
        version: info?.version,
        ...(isManualMacUpdater && configCheck.releaseUrl
          ? { manualDownloadUrl: configCheck.releaseUrl }
          : {}),
      });
    });

    autoUpdater.on('update-not-available', (info) => {
      broadcast({ status: 'not-available', version: info?.version });
    });

    autoUpdater.on('download-progress', (progress) => {
      broadcast({
        status: 'downloading',
        version: state.version,
        percent: Number(progress?.percent || 0),
      });
    });

    autoUpdater.on('update-downloaded', (info) => {
      broadcast({ status: 'downloaded', version: info?.version });
    });

    autoUpdater.on('error', (err) => {
      writeLog(`Updater error: ${err?.message || String(err)}`);
      broadcast({
        status: 'error',
        message: err?.message || 'Failed to check for updates',
      });
    });
  }

  ipcMain.handle('updater:get-state', () => state);

  ipcMain.handle('updater:check', async () => {
    if (!configCheck.ok) {
      return state;
    }
    try {
      await autoUpdater.checkForUpdates();
    } catch (err) {
      writeLog(`Manual check error: ${err?.message || String(err)}`);
    }
    return state;
  });

  ipcMain.handle('updater:install', async () => {
    if (state.status === 'downloaded') {
      autoUpdater.quitAndInstall(true, true);
    } else if (state.status === 'available' && state.manualDownloadUrl) {
      await shell.openExternal(state.manualDownloadUrl);
    }
  });

  if (configCheck.ok) {
    const runBackgroundCheck = () => {
      if (state.status === 'downloading' || state.status === 'downloaded') return;
      autoUpdater.checkForUpdates().catch((err) => {
        writeLog(`Background check skipped: ${err?.message || String(err)}`);
      });
    };
    setTimeout(runBackgroundCheck, 5000);
    const interval = setInterval(runBackgroundCheck, 4 * 60 * 60 * 1000);
    if (typeof interval.unref === 'function') interval.unref();
  }
}
