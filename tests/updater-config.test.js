import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { isUpdaterConfigured } from '../electron/updaterConfig.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wtj-updater-test-'));

describe('Electron Auto-Updater Configuration Detection', () => {
  after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('detects GitHub feed from resources/app-update.yml even when electron-builder strips build from package.json', () => {
    const appDir = path.join(tmpRoot, 'app');
    const resourcesDir = path.join(tmpRoot, 'resources');
    fs.mkdirSync(appDir, { recursive: true });
    fs.mkdirSync(resourcesDir, { recursive: true });

    // Packaged app.asar/package.json has no "build" key
    fs.writeFileSync(
      path.join(appDir, 'package.json'),
      JSON.stringify({ name: 'wavy-trade-journal', version: '1.1.1' }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(resourcesDir, 'app-update.yml'),
      'owner: Wavyu\nrepo: wavy-trade-journal\nprovider: github\nupdaterCacheDirName: wavy-trade-journal-updater\n',
      'utf8'
    );

    const res = isUpdaterConfigured(appDir, { isPackaged: true, resourcesPath: resourcesDir });
    assert.equal(res.ok, true);
    assert.equal(res.releaseUrl, 'https://github.com/Wavyu/wavy-trade-journal/releases/latest');
  });

  it('disables auto-updater in unpackaged dev runs', () => {
    const res = isUpdaterConfigured(tmpRoot, { isPackaged: false, resourcesPath: tmpRoot });
    assert.equal(res.ok, false);
    assert.equal(res.releaseUrl, null);
  });
});
