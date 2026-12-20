import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  decryptTokenWithMeta,
  encryptToken,
  isEncryptionAvailable,
} from './tokenCrypto.js';

export const PORTABLE_ENCRYPTION_FORMAT = 'portable-scrypt-aes256gcm';
export const MIN_PASSPHRASE_LENGTH = 4;

const DEFAULT_SCRYPT_N = 16384;
const DEFAULT_SCRYPT_R = 8;
const DEFAULT_SCRYPT_P = 1;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const SALT_BYTES = 16;

// In-memory DEK cache for the current process lifetime (vaultId -> Buffer)
const unlockedDekCache = new Map();

export function sanitizeVaultId(vaultId) {
  const s = String(vaultId || '').trim();
  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(s)) return null;
  return s;
}

export function getLocalUnlockDir() {
  if (process.env.WTJ_PORTABLE_UNLOCK_DIR) {
    return path.resolve(process.env.WTJ_PORTABLE_UNLOCK_DIR);
  }
  const hostLocal = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'WavyTradeJournal')
    : process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support', 'WavyTradeJournal')
    : path.join(os.homedir(), '.wavy-trade-journal');
  return path.join(hostLocal, 'portable-unlock');
}

function getLocalDekCachePath(vaultId) {
  const safeId = sanitizeVaultId(vaultId);
  if (!safeId) return null;
  return path.join(getLocalUnlockDir(), `${safeId}.json`);
}

function deriveKek(passphrase, saltBuf, { N = DEFAULT_SCRYPT_N, r = DEFAULT_SCRYPT_R, p = DEFAULT_SCRYPT_P } = {}) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      String(passphrase),
      saltBuf,
      KEY_BYTES,
      { N, r, p, maxmem: 64 * 1024 * 1024 },
      (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey);
      }
    );
  });
}

function aesGcmEncrypt(keyBuf, plaintextBuf, aad) {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plaintextBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

function aesGcmDecrypt(keyBuf, payload, aad) {
  const iv = Buffer.from(String(payload?.iv || ''), 'base64');
  const tag = Buffer.from(String(payload?.tag || ''), 'base64');
  const ciphertext = Buffer.from(String(payload?.ciphertext || ''), 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
  if (aad) decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function isPortableEnvelope(raw) {
  return Boolean(
    raw &&
      typeof raw === 'object' &&
      raw.encryptionFormat === PORTABLE_ENCRYPTION_FORMAT &&
      raw.vaultId &&
      raw.wrappedKey &&
      raw.tokenPortable
  );
}

/**
 * Creates a portable passphrase-protected envelope using a two-key (KEK + DEK) design:
 *  - Random 32-byte DEK encrypts the IBKR Flex token (AES-256-GCM).
 *  - Passphrase derives a KEK via scrypt that wraps the DEK (AES-256-GCM).
 * Each trusted PC can locally cache the DPAPI-encrypted DEK for zero-prompt auto-unlock.
 */
export async function createPortableTokenEnvelope(plaintext, passphrase, { vaultId } = {}) {
  const tokenStr = String(plaintext || '').trim();
  const passStr = String(passphrase || '');
  if (!tokenStr) {
    throw new Error('IBKR Flex token is required to create a portable vault.');
  }
  if (passStr.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  }

  const resolvedVaultId = sanitizeVaultId(vaultId) || crypto.randomUUID();
  const dek = crypto.randomBytes(KEY_BYTES);
  const salt = crypto.randomBytes(SALT_BYTES);
  const kek = await deriveKek(passStr, salt);

  const wrapped = aesGcmEncrypt(kek, dek, `wtj-dek:${resolvedVaultId}`);
  const encryptedToken = aesGcmEncrypt(
    dek,
    Buffer.from(tokenStr, 'utf8'),
    `wtj-ibkr-token:${resolvedVaultId}`
  );

  return {
    vaultId: resolvedVaultId,
    encryptionVersion: 2,
    encryptionFormat: PORTABLE_ENCRYPTION_FORMAT,
    wrappedKey: {
      kdf: 'scrypt',
      N: DEFAULT_SCRYPT_N,
      r: DEFAULT_SCRYPT_R,
      p: DEFAULT_SCRYPT_P,
      salt: salt.toString('base64'),
      ...wrapped,
    },
    tokenPortable: {
      alg: 'aes-256-gcm',
      ...encryptedToken,
    },
    dek,
  };
}

export async function unwrapDekWithPassphrase(envelope, passphrase) {
  if (!isPortableEnvelope(envelope)) {
    throw new Error('Not a valid portable token envelope.');
  }
  const passStr = String(passphrase || '');
  if (!passStr) {
    throw new Error('Passphrase is required.');
  }
  const wk = envelope.wrappedKey;
  const salt = Buffer.from(String(wk.salt || ''), 'base64');
  const kek = await deriveKek(passStr, salt, {
    N: Number(wk.N) || DEFAULT_SCRYPT_N,
    r: Number(wk.r) || DEFAULT_SCRYPT_R,
    p: Number(wk.p) || DEFAULT_SCRYPT_P,
  });

  try {
    const dek = aesGcmDecrypt(kek, wk, `wtj-dek:${envelope.vaultId}`);
    if (dek.length !== KEY_BYTES) {
      throw new Error('Invalid decrypted vault key length.');
    }
    return dek;
  } catch {
    throw new Error('Incorrect passphrase for portable IBKR token.');
  }
}

export function decryptTokenWithDek(envelope, dekBuf) {
  if (!isPortableEnvelope(envelope) || !Buffer.isBuffer(dekBuf) || dekBuf.length !== KEY_BYTES) {
    throw new Error('Invalid portable envelope or vault key.');
  }
  const plaintextBuf = aesGcmDecrypt(
    dekBuf,
    envelope.tokenPortable,
    `wtj-ibkr-token:${envelope.vaultId}`
  );
  return plaintextBuf.toString('utf8');
}

export function reEncryptTokenWithDek(envelope, dekBuf, nextPlaintext) {
  if (!isPortableEnvelope(envelope) || !Buffer.isBuffer(dekBuf) || dekBuf.length !== KEY_BYTES) {
    throw new Error('Invalid portable envelope or vault key.');
  }
  const tokenStr = String(nextPlaintext || '').trim();
  if (!tokenStr) {
    throw new Error('IBKR Flex token cannot be empty.');
  }
  const encryptedToken = aesGcmEncrypt(
    dekBuf,
    Buffer.from(tokenStr, 'utf8'),
    `wtj-ibkr-token:${envelope.vaultId}`
  );
  return {
    ...envelope,
    tokenPortable: {
      alg: 'aes-256-gcm',
      ...encryptedToken,
    },
  };
}

export function setMemoryDek(vaultId, dekBuf) {
  const safeId = sanitizeVaultId(vaultId);
  if (!safeId || !Buffer.isBuffer(dekBuf) || dekBuf.length !== KEY_BYTES) return;
  unlockedDekCache.set(safeId, Buffer.from(dekBuf));
}

export function getMemoryDek(vaultId) {
  const safeId = sanitizeVaultId(vaultId);
  if (!safeId) return null;
  const cached = unlockedDekCache.get(safeId);
  return cached ? Buffer.from(cached) : null;
}

export function resetUnlockedDekCache() {
  unlockedDekCache.clear();
}

export function hasLocalDekCache(vaultId) {
  const cachePath = getLocalDekCachePath(vaultId);
  if (!cachePath) return false;
  try {
    return fs.existsSync(cachePath);
  } catch {
    return false;
  }
}

export async function saveLocalDekCache(vaultId, dekBuf) {
  const cachePath = getLocalDekCachePath(vaultId);
  if (!cachePath || !Buffer.isBuffer(dekBuf) || dekBuf.length !== KEY_BYTES) return false;
  if (!(await isEncryptionAvailable())) return false;

  const wrappedKeyEncrypted = await encryptToken(dekBuf.toString('base64'));
  const dir = path.dirname(cachePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${cachePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(
    tmpPath,
    JSON.stringify(
      {
        vaultId,
        wrappedKeyEncrypted,
        updatedAt: new Date().toISOString(),
      },
      null,
      2
    ),
    'utf8'
  );
  fs.renameSync(tmpPath, cachePath);
  return true;
}

export async function loadLocalDekCache(vaultId) {
  const cachePath = getLocalDekCachePath(vaultId);
  if (!cachePath || !fs.existsSync(cachePath)) return null;
  if (!(await isEncryptionAvailable())) return null;

  try {
    const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    if (!raw?.wrappedKeyEncrypted) return null;
    const { plaintext, shouldReEncrypt } = await decryptTokenWithMeta(raw.wrappedKeyEncrypted);
    const dek = Buffer.from(String(plaintext || ''), 'base64');
    if (dek.length !== KEY_BYTES) return null;

    if (shouldReEncrypt) {
      try {
        await saveLocalDekCache(vaultId, dek);
      } catch {
        // Non-fatal rotation error
      }
    }
    setMemoryDek(vaultId, dek);
    return dek;
  } catch {
    return null;
  }
}

export function clearLocalDekCache(vaultId) {
  const safeId = sanitizeVaultId(vaultId);
  if (safeId) {
    unlockedDekCache.delete(safeId);
  }
  const cachePath = getLocalDekCachePath(vaultId);
  if (cachePath && fs.existsSync(cachePath)) {
    try {
      fs.unlinkSync(cachePath);
    } catch {
      // Ignore cleanup error
    }
  }
}

/**
 * Attempts to unlock a portable IBKR envelope using in-memory DEK or this PC's local DPAPI cache.
 */
export async function resolvePortableToken(envelope) {
  if (!isPortableEnvelope(envelope)) {
    return { unlocked: false, token: '', dek: null, autoUnlockCached: false };
  }
  const { vaultId } = envelope;
  let dek = getMemoryDek(vaultId);
  if (!dek) {
    dek = await loadLocalDekCache(vaultId);
  }
  if (!dek) {
    return { unlocked: false, token: '', dek: null, autoUnlockCached: false };
  }

  try {
    const token = decryptTokenWithDek(envelope, dek);
    return {
      unlocked: true,
      token,
      dek,
      autoUnlockCached: hasLocalDekCache(vaultId),
    };
  } catch {
    // Cached DEK doesn't match this vault -> clear memory cache
    unlockedDekCache.delete(vaultId);
    return { unlocked: false, token: '', dek: null, autoUnlockCached: false };
  }
}
