import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import {
  DEFAULT_MAX_SNAPSHOTS,
  ensurePortableConfig,
  getDefaultPcBackupDir,
  readPcBackupConfig,
  resolveRuntimePaths,
  writePcBackupConfig,
} from '../electron/portable.js';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wtj-portable-mode-test-'));

describe('Portable Runtime Path & Config Resolution', () => {
  after(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('auto-detects clean-root USB layout (app\\Wavy Trade Journal.exe + ..\\data\\portable.json)', () => {
    const usbRoot = path.join(tempRoot, 'usb-clean');
    const appDir = path.join(usbRoot, 'app');
    const dataDir = path.join(usbRoot, 'data');
    fs.mkdirSync(appDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    ensurePortableConfig(dataDir);

    const fakeLocalAppData = path.join(tempRoot, 'localappdata');
    const resolved = resolveRuntimePaths({
      execPath: path.join(appDir, 'Wavy Trade Journal.exe'),
      isPackaged: true,
      env: { LOCALAPPDATA: fakeLocalAppData },
      homedir: tempRoot,
    });

    assert.equal(resolved.mode, 'portable');
    assert.equal(resolved.isPortable, true);
    assert.equal(resolved.isOverridden, false);
    assert.equal(resolved.dataDir, dataDir);
    assert.equal(resolved.portableRoot, usbRoot);
    assert.equal(
      resolved.userDataDir,
      path.join(fakeLocalAppData, 'WavyTradeJournal-PortableCache')
    );
  });

  it('auto-detects flat USB layout (<exeDir>\\data\\portable.json)', () => {
    const usbFlat = path.join(tempRoot, 'usb-flat');
    const dataDir = path.join(usbFlat, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    ensurePortableConfig(dataDir);

    const resolved = resolveRuntimePaths({
      execPath: path.join(usbFlat, 'Wavy Trade Journal.exe'),
      isPackaged: true,
      env: { LOCALAPPDATA: path.join(tempRoot, 'localappdata') },
      homedir: tempRoot,
    });

    assert.equal(resolved.mode, 'portable');
    assert.equal(resolved.isPortable, true);
    assert.equal(resolved.dataDir, dataDir);
    assert.equal(resolved.portableRoot, usbFlat);
  });

  it('falls back to installed mode when no portable.json marker exists', () => {
    const installedDir = path.join(tempRoot, 'programs', 'Wavy Trade Journal');
    fs.mkdirSync(installedDir, { recursive: true });
    const fakeLocalAppData = path.join(tempRoot, 'localappdata-std');

    const resolved = resolveRuntimePaths({
      execPath: path.join(installedDir, 'Wavy Trade Journal.exe'),
      isPackaged: true,
      env: { LOCALAPPDATA: fakeLocalAppData },
      homedir: tempRoot,
    });

    assert.equal(resolved.mode, 'installed');
    assert.equal(resolved.isPortable, false);
    assert.equal(resolved.dataDir, path.join(fakeLocalAppData, 'WavyTradeJournal'));
    assert.equal(resolved.userDataDir, null);
  });

  it('uses ~/Library/Application Support/WavyTradeJournal on macOS installed builds', () => {
    const macHome = path.join(tempRoot, 'mac-home');
    const resolved = resolveRuntimePaths({
      execPath: '/Applications/Wavy Trade Journal.app/Contents/MacOS/Wavy Trade Journal',
      isPackaged: true,
      env: {},
      homedir: macHome,
      platform: 'darwin',
    });

    assert.equal(resolved.mode, 'installed');
    assert.equal(resolved.isPortable, false);
    assert.equal(
      resolved.dataDir,
      path.join(macHome, 'Library', 'Application Support', 'WavyTradeJournal')
    );
    assert.equal(resolved.userDataDir, null);
  });

  it('respects explicit WTJ_DATA_DIR override for dev/test profiles', () => {
    const devDir = path.join(tempRoot, 'dev-profile');
    fs.mkdirSync(devDir, { recursive: true });

    const resolved = resolveRuntimePaths({
      execPath: path.join(tempRoot, 'electron.exe'),
      isPackaged: false,
      env: { WTJ_DATA_DIR: devDir, LOCALAPPDATA: path.join(tempRoot, 'localappdata') },
      homedir: tempRoot,
    });

    assert.equal(resolved.mode, 'override');
    assert.equal(resolved.isOverridden, true);
    assert.equal(resolved.isPortable, false);
    assert.equal(resolved.dataDir, devDir);
    assert.equal(resolved.userDataDir, path.join(devDir, '.electron-userdata'));
  });

  it('reads/writes per-PC backup config with Documents default and clamped retention', () => {
    const hostLocalDir = path.join(tempRoot, 'host-local');
    const docsDir = path.join(tempRoot, 'Docs');
    const defaultBackupDir = getDefaultPcBackupDir({ documentsDir: docsDir });

    const initialPortable = readPcBackupConfig(hostLocalDir, {
      defaultBackupDir,
      isPortable: true,
    });
    assert.equal(initialPortable.enabled, true);
    assert.equal(initialPortable.backupDir, path.join(docsDir, 'WavyTradeJournal-Backups'));
    assert.equal(initialPortable.maxSnapshots, DEFAULT_MAX_SNAPSHOTS);

    const updated = writePcBackupConfig(
      hostLocalDir,
      { enabled: true, maxSnapshots: 999, backupDir: path.join(tempRoot, 'CustomBackups') },
      { defaultBackupDir, isPortable: true }
    );
    assert.equal(updated.maxSnapshots, 100);
    assert.equal(updated.backupDir, path.join(tempRoot, 'CustomBackups'));

    const reloaded = readPcBackupConfig(hostLocalDir, {
      defaultBackupDir,
      isPortable: true,
    });
    assert.equal(reloaded.backupDir, path.join(tempRoot, 'CustomBackups'));
    assert.equal(reloaded.maxSnapshots, 100);
  });
});
