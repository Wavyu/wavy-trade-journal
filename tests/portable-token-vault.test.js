import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, describe, it } from 'node:test';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wtj-portable-vault-test-'));
const tempDataDir = path.join(tempRoot, 'usb-data');
const tempUnlockDir = path.join(tempRoot, 'pc-unlock-cache');
fs.mkdirSync(tempDataDir, { recursive: true });
fs.mkdirSync(tempUnlockDir, { recursive: true });

process.env.WTJ_DATA_DIR = tempDataDir;
process.env.WTJ_PORTABLE_MODE = '1';
process.env.WTJ_PORTABLE_UNLOCK_DIR = tempUnlockDir;

const { createApp } = await import('../server/index.js');
const { db, IBKR_CONFIG_PATH } = await import('../server/db.js');
const {
  createPortableTokenEnvelope,
  decryptTokenWithDek,
  reEncryptTokenWithDek,
  resetUnlockedDekCache,
  unwrapDekWithPassphrase,
} = await import('../server/services/portableTokenVault.js');
const {
  resetTokenCryptoProvider,
  setTokenCryptoProvider,
} = await import('../server/services/tokenCrypto.js');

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

function registerMockDpapi(prefix = 'pc1') {
  setTokenCryptoProvider({
    isAvailable: async () => true,
    backendName: 'Windows DPAPI',
    encrypt: async (plaintext) =>
      Buffer.from(`${prefix}:${plaintext}`, 'utf8').toString('base64'),
    decrypt: async (ciphertext) => {
      const decoded = Buffer.from(ciphertext, 'base64').toString('utf8');
      if (!decoded.startsWith(`${prefix}:`)) {
        throw new Error('DPAPI key mismatch for different PC');
      }
      return decoded.slice(prefix.length + 1);
    },
  });
}

describe('Portable IBKR Token Vault (Passphrase + Per-PC DPAPI Auto-Unlock)', () => {
  afterEach(() => {
    resetUnlockedDekCache();
    resetTokenCryptoProvider();
    if (fs.existsSync(IBKR_CONFIG_PATH)) {
      fs.unlinkSync(IBKR_CONFIG_PATH);
    }
    for (const file of fs.readdirSync(tempUnlockDir)) {
      fs.rmSync(path.join(tempUnlockDir, file), { force: true });
    }
  });

  after(() => {
    try {
      db.close();
    } catch {
      // Ignore already closed
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('encrypts with scrypt + AES-256-GCM, rejects wrong passphrases, and preserves DEK across token rotation', async () => {
    const env = await createPortableTokenEnvelope('flex-token-original-1234', 'my-usb-pass');
    assert.equal(env.encryptionFormat, 'portable-scrypt-aes256gcm');

    const dek = await unwrapDekWithPassphrase(env, 'my-usb-pass');
    assert.equal(decryptTokenWithDek(env, dek), 'flex-token-original-1234');

    await assert.rejects(
      () => unwrapDekWithPassphrase(env, 'wrong-pass'),
      /Incorrect passphrase/i
    );

    // Rotate token with the same DEK -> existing DEK on another PC still decrypts the new token
    const rotated = reEncryptTokenWithDek(env, dek, 'flex-token-rotated-9999');
    assert.equal(rotated.vaultId, env.vaultId);
    assert.notEqual(rotated.tokenPortable.iv, env.tokenPortable.iv);
    assert.equal(decryptTokenWithDek(rotated, dek), 'flex-token-rotated-9999');
  });

  it('unlocks once with passphrase, auto-unlocks on restart via PC DPAPI cache, and locks on forget-device', async () => {
    registerMockDpapi('pc2');

    // Simulate a USB ibkr-flex.json exported from PC #1
    const env = await createPortableTokenEnvelope('secret-ibkr-token-4321', 'usb-secret-pin');
    const { dek: _omit, ...publicEnvelope } = env;
    fs.writeFileSync(
      IBKR_CONFIG_PATH,
      JSON.stringify(
        {
          queryId: '778899',
          etfTickers: ['VOO'],
          syncCapital: true,
          importClosedTrades: true,
          ...publicEnvelope,
        },
        null,
        2
      ),
      'utf8'
    );

    const srv = await startTestServer();
    try {
      // 1. Fresh PC #2: locked until passphrase entered once
      const resLocked = await fetch(`${srv.baseUrl}/api/ibkr/config`);
      assert.equal(resLocked.status, 200);
      const lockedBody = await resLocked.json();
      assert.equal(lockedBody.configured, false);
      assert.equal(lockedBody.portableVault, true);
      assert.equal(lockedBody.portableLocked, true);
      assert.equal(lockedBody.deviceAutoUnlockCached, false);

      // 2. Wrong passphrase -> 401
      const resWrong = await fetch(`${srv.baseUrl}/api/ibkr/unlock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: 'bad-password', rememberOnDevice: true }),
      });
      assert.equal(resWrong.status, 401);

      // 3. Correct passphrase with rememberOnDevice -> unlocked & cached in PC #2 DPAPI
      const resUnlock = await fetch(`${srv.baseUrl}/api/ibkr/unlock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: 'usb-secret-pin', rememberOnDevice: true }),
      });
      assert.equal(resUnlock.status, 200);
      const unlockedBody = await resUnlock.json();
      assert.equal(unlockedBody.configured, true);
      assert.equal(unlockedBody.tokenMasked, '••••4321');
      assert.equal(unlockedBody.portableLocked, false);
      assert.equal(unlockedBody.deviceAutoUnlockCached, true);

      // 4. Simulate app restart (wipe in-memory DEK cache): GET /config auto-unlocks silently!
      resetUnlockedDekCache();
      const resRestart = await fetch(`${srv.baseUrl}/api/ibkr/config`);
      const restartBody = await resRestart.json();
      assert.equal(restartBody.configured, true);
      assert.equal(restartBody.tokenMasked, '••••4321');
      assert.equal(restartBody.portableLocked, false);
      assert.equal(restartBody.deviceAutoUnlockCached, true);

      // 5. Updating token while unlocked preserves portable envelope (no plaintext token on USB!)
      const resPut = await fetch(`${srv.baseUrl}/api/ibkr/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: 'updated-flex-token-8888',
          queryId: '778899',
          etfTickers: ['VOO', 'VXUS'],
          syncCapital: true,
          importClosedTrades: true,
        }),
      });
      assert.equal(resPut.status, 200);
      const putBody = await resPut.json();
      assert.equal(putBody.tokenMasked, '••••8888');
      const rawOnDisk = JSON.parse(fs.readFileSync(IBKR_CONFIG_PATH, 'utf8'));
      assert.equal(rawOnDisk.token, undefined);
      assert.equal(rawOnDisk.tokenEncrypted, undefined);
      assert.equal(rawOnDisk.encryptionFormat, 'portable-scrypt-aes256gcm');

      // 6. Forget this PC -> clears local DPAPI cache and locks again
      const resForget = await fetch(`${srv.baseUrl}/api/ibkr/forget-device`, {
        method: 'POST',
      });
      assert.equal(resForget.status, 200);
      const forgetBody = await resForget.json();
      assert.equal(forgetBody.configured, false);
      assert.equal(forgetBody.portableLocked, true);
      assert.equal(forgetBody.deviceAutoUnlockCached, false);
    } finally {
      await srv.close();
    }
  });
});
