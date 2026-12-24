import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtj-preferences-test-'));
process.env.WTJ_DATA_DIR = tempDataDir;

const { createApp } = await import('../server/index.js');
const { db, UPLOADS_DIR } = await import('../server/db.js');

function startTestServer() {
  const app = createApp();
  const server = http.createServer(app);
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res) => server.close(() => res())),
      });
    });
    server.on('error', reject);
  });
}

describe('Persistent UI Preferences (Blur & Custom Background)', () => {
  after(() => {
    try {
      db.close();
    } catch {
      // Ignore already-closed db
    }
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  });

  it('persists portfolio/PnL blur flags and background settings across server restarts', async () => {
    const srv1 = await startTestServer();
    try {
      const initial = await (await fetch(`${srv1.baseUrl}/api/preferences`)).json();
      assert.equal(initial.blurPortfolio, false);
      assert.equal(initial.blurPnl, false);
      assert.equal(initial.themeMode, 'dark');
      assert.equal(initial.backgroundMode, 'default');
      assert.equal(initial.backgroundSoftBlur, true);
      assert.equal(initial.backgroundImagePath, null);
      assert.equal(initial.panelOpacity, 72);

      const updated = await (
        await fetch(`${srv1.baseUrl}/api/preferences`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            blurPortfolio: true,
            blurPnl: false,
            themeMode: 'system',
            backgroundSoftBlur: false,
            panelOpacity: 42,
          }),
        })
      ).json();
      assert.equal(updated.blurPortfolio, true);
      assert.equal(updated.blurPnl, false);
      assert.equal(updated.themeMode, 'system');
      assert.equal(updated.backgroundSoftBlur, false);
      assert.equal(updated.panelOpacity, 42);

      // Ignore invalid theme modes
      const invalidTheme = await (
        await fetch(`${srv1.baseUrl}/api/preferences`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ themeMode: 'neon-pink' }),
        })
      ).json();
      assert.equal(invalidTheme.themeMode, 'system');

      // Verify clamping bounds (min 20, max 100)
      const clampedLow = await (
        await fetch(`${srv1.baseUrl}/api/preferences`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ panelOpacity: 5 }),
        })
      ).json();
      assert.equal(clampedLow.panelOpacity, 20);

      const clampedHigh = await (
        await fetch(`${srv1.baseUrl}/api/preferences`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ panelOpacity: 150 }),
        })
      ).json();
      assert.equal(clampedHigh.panelOpacity, 100);

      // Set to 38 to verify persistence across restart
      await fetch(`${srv1.baseUrl}/api/preferences`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ panelOpacity: 38 }),
      });
    } finally {
      await srv1.close();
    }

    // Simulate app quit + restart on a brand-new ephemeral port
    const srv2 = await startTestServer();
    try {
      const reloaded = await (await fetch(`${srv2.baseUrl}/api/preferences`)).json();
      assert.equal(reloaded.blurPortfolio, true);
      assert.equal(reloaded.blurPnl, false);
      assert.equal(reloaded.themeMode, 'system');
      assert.equal(reloaded.backgroundSoftBlur, false);
      assert.equal(reloaded.panelOpacity, 38);
    } finally {
      await srv2.close();
    }
  });

  it('uploads, replaces, serves, and deletes a custom background image cleanly', async () => {
    const srv = await startTestServer();
    try {
      const fakePng1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
      const fakePng2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x03, 0x04]);

      // Reject unsupported content type
      const badRes = await fetch(`${srv.baseUrl}/api/preferences/background`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: 'not an image',
      });
      assert.equal(badRes.status, 400);

      // Upload first background
      const res1 = await fetch(`${srv.baseUrl}/api/preferences/background`, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          'X-Filename': encodeURIComponent('alpine peaks.png'),
        },
        body: fakePng1,
      });
      assert.equal(res1.status, 201);
      const prefs1 = await res1.json();
      assert.equal(prefs1.backgroundMode, 'custom');
      assert.equal(prefs1.backgroundImageName, 'alpine peaks.png');
      assert.match(prefs1.backgroundImagePath, /^\/uploads\/background-.*\.png$/);

      const file1 = path.join(UPLOADS_DIR, path.posix.basename(prefs1.backgroundImagePath));
      assert.equal(fs.existsSync(file1), true);

      // Serve via /uploads
      const served = await fetch(`${srv.baseUrl}${prefs1.backgroundImagePath}`);
      assert.equal(served.status, 200);

      // Replace with second background and verify old file is cleaned up
      const res2 = await fetch(`${srv.baseUrl}/api/preferences/background`, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          'X-Filename': encodeURIComponent('night sky.png'),
        },
        body: fakePng2,
      });
      assert.equal(res2.status, 201);
      const prefs2 = await res2.json();
      const file2 = path.join(UPLOADS_DIR, path.posix.basename(prefs2.backgroundImagePath));
      assert.equal(fs.existsSync(file1), false);
      assert.equal(fs.existsSync(file2), true);

      // Delete background
      const delRes = await fetch(`${srv.baseUrl}/api/preferences/background`, {
        method: 'DELETE',
      });
      assert.equal(delRes.status, 200);
      const prefsAfterDel = await delRes.json();
      assert.equal(prefsAfterDel.backgroundMode, 'default');
      assert.equal(prefsAfterDel.backgroundImagePath, null);
      assert.equal(fs.existsSync(file2), false);
    } finally {
      await srv.close();
    }
  });

  it('persists stock comparison shortlist, manual checklists, and preferences across server restarts', async () => {
    const srv1 = await startTestServer();
    try {
      const initial = await (await fetch(`${srv1.baseUrl}/api/preferences/compare`)).json();
      assert.deepEqual(initial.tickers, []);
      assert.equal(initial.preferences.correlationWindow, '6m');
      assert.equal(initial.preferences.correlationPreference, -1);

      const saved = await (
        await fetch(`${srv1.baseUrl}/api/preferences/compare`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tickers: ['meta', 'AMD', 'JNJ', 'META'],
            manualChecklists: {
              META: { below_vrvp_poc: false, dd_score: 9 },
            },
            preferences: {
              slotsToFill: 2,
              diversifySectors: true,
              maxSwingPool: true,
              riskProfile: 'risk_off',
              correlationPreference: -0.5,
              correlationWindow: '1m',
            },
            bundle: null,
          }),
        })
      ).json();
      assert.deepEqual(saved.tickers, ['META', 'AMD', 'JNJ']);
      assert.equal(saved.preferences.riskProfile, 'risk_off');
      assert.equal(saved.preferences.correlationWindow, '1m');
    } finally {
      await srv1.close();
    }

    const srv2 = await startTestServer();
    try {
      const reloaded = await (await fetch(`${srv2.baseUrl}/api/preferences/compare`)).json();
      assert.deepEqual(reloaded.tickers, ['META', 'AMD', 'JNJ']);
      assert.equal(reloaded.manualChecklists.META.dd_score, 9);
      assert.equal(reloaded.preferences.maxSwingPool, true);
      assert.equal(reloaded.preferences.correlationPreference, -0.5);
      assert.equal(reloaded.preferences.correlationWindow, '1m');
    } finally {
      await srv2.close();
    }
  });
});
