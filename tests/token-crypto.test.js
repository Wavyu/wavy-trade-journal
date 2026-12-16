import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, describe, it } from 'node:test';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtj-token-crypto-test-'));
process.env.WTJ_DATA_DIR = tempDataDir;

const { createApp } = await import('../server/index.js');
const { db, IBKR_CONFIG_PATH } = await import('../server/db.js');
const {
  decryptToken,
  decryptTokenWithMeta,
  encryptToken,
  getEncryptionBackend,
  isEncryptionAvailable,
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

describe('Async Token Crypto & IBKR Config Encryption', () => {
  afterEach(() => {
    resetTokenCryptoProvider();
    if (fs.existsSync(IBKR_CONFIG_PATH)) {
      fs.unlinkSync(IBKR_CONFIG_PATH);
    }
  });

  after(() => {
    try {
      db.close();
    } catch {
      // Ignore already closed
    }
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  });

  it('supports async provider encrypt/decrypt and exposes shouldReEncrypt metadata', async () => {
    assert.equal(await isEncryptionAvailable(), false);
    assert.equal(await getEncryptionBackend(), 'none');

    setTokenCryptoProvider({
      isAvailable: async () => true,
      backendName: 'Windows DPAPI',
      encrypt: async (plaintext) => Buffer.from(`v2:${plaintext}`, 'utf8').toString('base64'),
      decrypt: async (ciphertext) => {
        const decoded = Buffer.from(ciphertext, 'base64').toString('utf8');
        if (decoded.startsWith('v1:')) {
          return { result: decoded.slice(3), shouldReEncrypt: true };
        }
        return { result: decoded.slice(3), shouldReEncrypt: false };
      },
    });

    assert.equal(await isEncryptionAvailable(), true);
    assert.equal(await getEncryptionBackend(), 'Windows DPAPI');

    const encrypted = await encryptToken('secret-flex-token-1234');
    assert.equal(await decryptToken(encrypted), 'secret-flex-token-1234');
    assert.deepEqual(await decryptTokenWithMeta(encrypted), {
      plaintext: 'secret-flex-token-1234',
      shouldReEncrypt: false,
    });

    const legacyCipher = Buffer.from('v1:old-token-5678', 'utf8').toString('base64');
    assert.deepEqual(await decryptTokenWithMeta(legacyCipher), {
      plaintext: 'old-token-5678',
      shouldReEncrypt: true,
    });
  });

  it('encrypts IBKR tokens via async provider and rotates ciphertext when shouldReEncrypt is true', async () => {
    let keyVersion = 1;
    setTokenCryptoProvider({
      isAvailable: async () => true,
      backendName: 'Windows DPAPI',
      encrypt: async (plaintext) =>
        Buffer.from(`k${keyVersion}:${plaintext}`, 'utf8').toString('base64'),
      decrypt: async (ciphertext) => {
        const decoded = Buffer.from(ciphertext, 'base64').toString('utf8');
        const match = decoded.match(/^k(\d+):(.*)$/);
        if (!match) throw new Error('bad ciphertext');
        const ver = Number(match[1]);
        return { result: match[2], shouldReEncrypt: ver < keyVersion };
      },
    });

    const srv = await startTestServer();
    try {
      const putRes = await fetch(`${srv.baseUrl}/api/ibkr/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'my-ibkr-token-9876', queryId: '123456' }),
      });
      assert.equal(putRes.status, 200);
      const putBody = await putRes.json();
      assert.equal(putBody.configured, true);
      assert.equal(putBody.tokenMasked, '••••9876');
      assert.equal(putBody.tokenEncrypted, true);
      assert.equal(putBody.encryptionAvailable, true);
      assert.equal(putBody.encryptionBackend, 'Windows DPAPI');

      const storedV1 = JSON.parse(fs.readFileSync(IBKR_CONFIG_PATH, 'utf8'));
      assert.equal(storedV1.token, undefined);
      assert.equal(
        Buffer.from(storedV1.tokenEncrypted, 'base64').toString('utf8'),
        'k1:my-ibkr-token-9876'
      );

      // Simulate OS key rotation -> next GET should decrypt and transparently re-encrypt with k2
      keyVersion = 2;
      const getRes = await fetch(`${srv.baseUrl}/api/ibkr/config`);
      assert.equal(getRes.status, 200);
      const getBody = await getRes.json();
      assert.equal(getBody.configured, true);
      assert.equal(getBody.tokenMasked, '••••9876');
      assert.equal(getBody.tokenDecryptFailed, false);

      const storedV2 = JSON.parse(fs.readFileSync(IBKR_CONFIG_PATH, 'utf8'));
      assert.equal(
        Buffer.from(storedV2.tokenEncrypted, 'base64').toString('utf8'),
        'k2:my-ibkr-token-9876'
      );

      const delRes = await fetch(`${srv.baseUrl}/api/ibkr/config`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      const delBody = await delRes.json();
      assert.equal(delBody.configured, false);
      assert.equal(delBody.encryptionAvailable, true);
    } finally {
      await srv.close();
    }
  });
});
