import fs from 'node:fs';
import path from 'node:path';
import { app, ipcMain } from 'electron';
import electronUpdater from 'electron-updater';

const { autoUpdater } = electronUpdater;

function isUpdaterConfigured(rootDir) {
  if (!app.isPackaged) {
    return { ok: false, reason: 'Auto-updates only run in packaged builds.' };
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    const publishList = Array.isArray(pkg?.build?.publish)
      ? pkg.build.publish
      : pkg?.build?.publish
        ? [pkg.build.publish]
        : [];
    const first = publishList[0];
    if (!first || !first.owner || first.owner === 'YOUR_GITHUB_USERNAME') {
      return {
        ok: false,
        reason: 'GitHub release repo not configured yet (see RELEASE_GUIDE.md).',
      };
    }
    return { ok: true, reason: '' };
  } catch {
    return { ok: false, reason: 'Could not read updater configuration.' };
  }
}

export function initUpdater({ getMainWindow, rootDir, dataDir }) {
  let state = { status: 'idle' };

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

  const configCheck = isUpdaterConfigured(rootDir);
  if (!configCheck.ok) {
    state = { status: 'disabled', message: configCheck.reason };
  } else {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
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
      broadcast({ status: 'available', version: info?.version });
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

  ipcMain.handle('updater:install', () => {
    if (state.status === 'downloaded') {
      autoUpdater.quitAndInstall(true, true);
    }
  });

  if (configCheck.ok) {
    setTimeout(() => {
      autoUpdater.checkForUpdates().catch((err) => {
        writeLog(`Background check skipped: ${err?.message || String(err)}`);
      });
    }, 5000);
  }
}
