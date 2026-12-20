import fs from 'node:fs';
import { Router } from 'express';
import { DATA_DIR, db, IBKR_CONFIG_PATH, IS_EXTERNAL_DATA_DIR } from '../db.js';
import { fetchFlexStatement, parseFlexXml, reconcileFlexData } from '../services/ibkrFlex.js';
import {
  clearLocalDekCache,
  createPortableTokenEnvelope,
  decryptTokenWithDek,
  hasLocalDekCache,
  isPortableEnvelope,
  PORTABLE_ENCRYPTION_FORMAT,
  reEncryptTokenWithDek,
  resolvePortableToken,
  saveLocalDekCache,
  setMemoryDek,
  unwrapDekWithPassphrase,
} from '../services/portableTokenVault.js';
import {
  decryptTokenWithMeta,
  encryptToken,
  getEncryptionBackend,
  isEncryptionAvailable,
} from '../services/tokenCrypto.js';

const router = Router();

function isPortableMode() {
  return process.env.WTJ_PORTABLE_MODE === '1';
}

export async function readRawIbkrConfig() {
  if (!fs.existsSync(IBKR_CONFIG_PATH)) {
    return null;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(IBKR_CONFIG_PATH, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;

    // Portable AES-256-GCM + scrypt envelope (with optional per-PC DPAPI auto-unlock)
    if (isPortableEnvelope(raw)) {
      const resolved = await resolvePortableToken(raw);
      if (resolved.unlocked) {
        return {
          ...raw,
          token: resolved.token,
          _dek: resolved.dek,
          tokenDecryptFailed: false,
          portableLocked: false,
          deviceAutoUnlockCached: resolved.autoUnlockCached,
        };
      }
      return {
        ...raw,
        token: '',
        _dek: null,
        tokenDecryptFailed: false,
        portableLocked: true,
        deviceAutoUnlockCached: false,
      };
    }

    if (raw.tokenEncrypted) {
      if (await isEncryptionAvailable()) {
        try {
          const { plaintext: decrypted, shouldReEncrypt } = await decryptTokenWithMeta(
            raw.tokenEncrypted
          );
          if (shouldReEncrypt) {
            try {
              const rotated = {
                ...raw,
                tokenEncrypted: await encryptToken(decrypted),
                encryptionVersion: 1,
              };
              fs.writeFileSync(IBKR_CONFIG_PATH, JSON.stringify(rotated, null, 2), 'utf8');
              return { ...rotated, token: decrypted, tokenDecryptFailed: false, portableLocked: false };
            } catch {
              // Non-fatal: return decrypted token even if key-rotation persistence fails
            }
          }
          return { ...raw, token: decrypted, tokenDecryptFailed: false, portableLocked: false };
        } catch {
          return { ...raw, token: '', tokenDecryptFailed: true, portableLocked: false };
        }
      }
      return { ...raw, token: '', tokenDecryptFailed: true, portableLocked: false };
    }

    // Automatic migration: encrypt legacy plaintext token in place when OS crypto is available
    // (Skip auto-converting to machine-bound DPAPI when running in portable mode)
    if (raw.token && !isPortableMode() && (await isEncryptionAvailable())) {
      const migrated = {
        ...raw,
        tokenEncrypted: await encryptToken(raw.token),
        encryptionVersion: 1,
      };
      delete migrated.token;
      fs.writeFileSync(IBKR_CONFIG_PATH, JSON.stringify(migrated, null, 2), 'utf8');
      return { ...migrated, token: String(raw.token), tokenDecryptFailed: false, portableLocked: false };
    }

    return { ...raw, tokenDecryptFailed: false, portableLocked: false };
  } catch {
    return null;
  }
}

async function writeRawConfig(cfg, { portablePassphrase = '', rememberOnDevice = true } = {}) {
  const {
    token,
    tokenDecryptFailed: _ignored1,
    portableLocked: _ignored2,
    deviceAutoUnlockCached: _ignored3,
    _dek: prevDek,
    ...rest
  } = cfg || {};

  // Case 1: Creating or rotating with an explicit portable passphrase
  if (token && portablePassphrase) {
    const envelope = await createPortableTokenEnvelope(token, portablePassphrase, {
      vaultId: rest.vaultId,
    });
    const { dek, ...publicEnvelope } = envelope;
    const payload = {
      ...rest,
      ...publicEnvelope,
    };
    delete payload.tokenEncrypted;
    fs.writeFileSync(IBKR_CONFIG_PATH, JSON.stringify(payload, null, 2), 'utf8');
    setMemoryDek(envelope.vaultId, dek);
    let cached = false;
    if (rememberOnDevice) {
      cached = await saveLocalDekCache(envelope.vaultId, dek);
    }
    return {
      ...payload,
      token: String(token),
      _dek: dek,
      tokenDecryptFailed: false,
      portableLocked: false,
      deviceAutoUnlockCached: cached || hasLocalDekCache(envelope.vaultId),
    };
  }

  // Case 2: Updating an already-unlocked portable envelope (preserves DEK so other PCs stay auto-unlocked!)
  if (token && isPortableEnvelope(rest) && prevDek) {
    const rotated = reEncryptTokenWithDek(rest, prevDek, token);
    delete rotated.tokenEncrypted;
    fs.writeFileSync(IBKR_CONFIG_PATH, JSON.stringify(rotated, null, 2), 'utf8');
    return {
      ...rotated,
      token: String(token),
      _dek: prevDek,
      tokenDecryptFailed: false,
      portableLocked: false,
      deviceAutoUnlockCached: hasLocalDekCache(rotated.vaultId),
    };
  }

  // Case 3: Updating metadata only (e.g. queryId / etfTickers / lastSyncAt) on a portable envelope
  if (!token && isPortableEnvelope(rest)) {
    fs.writeFileSync(IBKR_CONFIG_PATH, JSON.stringify(rest, null, 2), 'utf8');
    return {
      ...rest,
      token: '',
      _dek: prevDek || null,
      tokenDecryptFailed: false,
      portableLocked: !prevDek,
      deviceAutoUnlockCached: hasLocalDekCache(rest.vaultId),
    };
  }

  // Case 4: Standard OS DPAPI encryption
  if (token && (await isEncryptionAvailable())) {
    const payload = {
      ...rest,
      tokenEncrypted: await encryptToken(token),
      encryptionVersion: 1,
    };
    delete payload.encryptionFormat;
    delete payload.wrappedKey;
    delete payload.tokenPortable;
    fs.writeFileSync(IBKR_CONFIG_PATH, JSON.stringify(payload, null, 2), 'utf8');
    return { ...payload, token: String(token), tokenDecryptFailed: false, portableLocked: false };
  }

  const payload = token ? { ...rest, token: String(token) } : { ...rest };
  fs.writeFileSync(IBKR_CONFIG_PATH, JSON.stringify(payload, null, 2), 'utf8');
  return payload;
}

function maskToken(token) {
  const s = String(token || '').trim();
  if (!s) return '';
  if (s.length <= 4) return '••••';
  return `••••${s.slice(-4)}`;
}

function normalizeEtfTickers(list) {
  const raw = Array.isArray(list) ? list : String(list || '').split(',');
  return Array.from(
    new Set(raw.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean))
  );
}

async function buildPublicStatus(raw) {
  const existingEtfs = db
    .prepare('SELECT ticker FROM etf_holdings ORDER BY ticker ASC')
    .all()
    .map((r) => String(r.ticker).toUpperCase());

  const encryptionAvailable = await isEncryptionAvailable();
  const osBackend = await getEncryptionBackend();
  const isPortable = isPortableEnvelope(raw);
  const encryptionBackend = isPortable
    ? raw?.deviceAutoUnlockCached
      ? 'Portable AES-256-GCM · Auto-Unlock'
      : 'Portable AES-256-GCM'
    : osBackend;

  if (!raw || (!raw.token && !raw.tokenEncrypted && !isPortable) || !raw.queryId) {
    return {
      configured: false,
      tokenMasked: '',
      queryId: raw?.queryId || '',
      etfTickers: raw?.etfTickers?.length ? raw.etfTickers : existingEtfs,
      syncCapital: raw?.syncCapital ?? true,
      importClosedTrades: raw?.importClosedTrades ?? true,
      lastSyncAt: raw?.lastSyncAt || null,
      lastSyncSummary: raw?.lastSyncSummary || null,
      dataDir: DATA_DIR,
      isExternalDataDir: IS_EXTERNAL_DATA_DIR,
      isPortableMode: isPortableMode(),
      tokenEncrypted: false,
      encryptionAvailable,
      encryptionBackend,
      tokenDecryptFailed: Boolean(raw?.tokenDecryptFailed),
      portableVault: isPortable,
      portableLocked: Boolean(raw?.portableLocked),
      deviceAutoUnlockCached: Boolean(raw?.deviceAutoUnlockCached),
    };
  }

  return {
    configured: Boolean(raw.token),
    tokenMasked: raw.token ? maskToken(raw.token) : '••••',
    queryId: String(raw.queryId),
    etfTickers: raw?.etfTickers?.length ? raw.etfTickers : existingEtfs,
    syncCapital: raw.syncCapital ?? true,
    importClosedTrades: raw.importClosedTrades ?? true,
    lastSyncAt: raw.lastSyncAt || null,
    lastSyncSummary: raw.lastSyncSummary || null,
    dataDir: DATA_DIR,
    isExternalDataDir: IS_EXTERNAL_DATA_DIR,
    isPortableMode: isPortableMode(),
    tokenEncrypted: Boolean(raw.tokenEncrypted || isPortable),
    encryptionAvailable,
    encryptionBackend,
    tokenDecryptFailed: Boolean(raw.tokenDecryptFailed),
    portableVault: isPortable,
    portableLocked: Boolean(raw.portableLocked),
    deviceAutoUnlockCached: Boolean(raw.deviceAutoUnlockCached),
  };
}

router.get('/config', async (_req, res) => {
  res.json(await buildPublicStatus(await readRawIbkrConfig()));
});

router.put('/config', async (req, res) => {
  const prev = (await readRawIbkrConfig()) || {};
  const b = req.body || {};

  const incomingToken = String(b.token || '').trim();
  const nextToken = incomingToken || String(prev.token || '').trim();
  const nextQueryId = String(b.queryId ?? prev.queryId ?? '').trim();
  const portablePassphrase = String(b.portablePassphrase || '');
  const rememberOnDevice = b.rememberOnDevice !== false;

  if (!nextQueryId) {
    return res.status(400).json({ error: 'IBKR Activity Flex Query ID is required' });
  }

  if (!nextToken && !isPortableEnvelope(prev)) {
    return res.status(400).json({ error: 'Both IBKR Flex Token and Query ID are required' });
  }

  // In Portable Mode, if saving a new token without an existing unlocked portable vault, require a passphrase
  if (
    isPortableMode() &&
    incomingToken &&
    !portablePassphrase &&
    !(isPortableEnvelope(prev) && prev._dek)
  ) {
    return res.status(400).json({
      error: 'In Portable USB Mode, please enter a USB passphrase (4+ characters) to protect your Flex Token across PCs.',
    });
  }

  const nextConfig = {
    ...prev,
    token: nextToken,
    queryId: nextQueryId,
    etfTickers: normalizeEtfTickers(b.etfTickers ?? prev.etfTickers),
    syncCapital: b.syncCapital !== undefined ? Boolean(b.syncCapital) : (prev.syncCapital ?? true),
    importClosedTrades:
      b.importClosedTrades !== undefined ? Boolean(b.importClosedTrades) : (prev.importClosedTrades ?? true),
    lastSyncAt: prev.lastSyncAt || null,
    lastSyncSummary: prev.lastSyncSummary || null,
  };

  try {
    const savedConfig = await writeRawConfig(nextConfig, {
      portablePassphrase,
      rememberOnDevice,
    });
    res.json(await buildPublicStatus(savedConfig));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save IBKR settings' });
  }
});

router.post('/unlock', async (req, res) => {
  const b = req.body || {};
  const passphrase = String(b.passphrase || '');
  const rememberOnDevice = b.rememberOnDevice !== false;

  if (!fs.existsSync(IBKR_CONFIG_PATH)) {
    return res.status(404).json({ error: 'No IBKR Flex configuration found.' });
  }

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(IBKR_CONFIG_PATH, 'utf8'));
  } catch {
    return res.status(400).json({ error: 'Could not read IBKR configuration file.' });
  }

  if (!isPortableEnvelope(raw)) {
    return res.status(400).json({ error: 'IBKR configuration is not using a portable passphrase vault.' });
  }

  try {
    const dek = await unwrapDekWithPassphrase(raw, passphrase);
    const token = decryptTokenWithDek(raw, dek);
    setMemoryDek(raw.vaultId, dek);

    let cached = false;
    if (rememberOnDevice) {
      cached = await saveLocalDekCache(raw.vaultId, dek);
    }

    const status = await buildPublicStatus({
      ...raw,
      token,
      _dek: dek,
      tokenDecryptFailed: false,
      portableLocked: false,
      deviceAutoUnlockCached: cached || hasLocalDekCache(raw.vaultId),
    });
    return res.json(status);
  } catch (err) {
    return res.status(401).json({
      error: err instanceof Error ? err.message : 'Incorrect passphrase for portable IBKR token.',
    });
  }
});

router.post('/forget-device', async (_req, res) => {
  if (fs.existsSync(IBKR_CONFIG_PATH)) {
    try {
      const raw = JSON.parse(fs.readFileSync(IBKR_CONFIG_PATH, 'utf8'));
      if (isPortableEnvelope(raw)) {
        clearLocalDekCache(raw.vaultId);
      }
    } catch {
      // Ignore parse error
    }
  }
  res.json(await buildPublicStatus(await readRawIbkrConfig()));
});

router.delete('/config', async (_req, res) => {
  if (fs.existsSync(IBKR_CONFIG_PATH)) {
    try {
      const raw = JSON.parse(fs.readFileSync(IBKR_CONFIG_PATH, 'utf8'));
      if (isPortableEnvelope(raw)) {
        clearLocalDekCache(raw.vaultId);
      }
    } catch {
      // Ignore parse error
    }
    fs.unlinkSync(IBKR_CONFIG_PATH);
  }
  res.json(await buildPublicStatus(null));
});

router.post('/sync', async (req, res) => {
  const b = req.body || {};
  const saved = await readRawIbkrConfig();

  const token = String(b.token || '').trim() || String(saved?.token || '').trim();
  const queryId = String(b.queryId || '').trim() || String(saved?.queryId || '').trim();
  const dryRun = Boolean(b.dryRun);

  if (!token && saved?.portableLocked) {
    return res.status(401).json({
      error: 'Your portable IBKR Flex token is locked on this PC. Enter your USB passphrase in Settings → IBKR Sync to unlock it once.',
    });
  }

  if (!token || !queryId) {
    return res.status(400).json({ error: 'IBKR Flex Token and Query ID must be configured first' });
  }

  const options = {
    etfTickers: normalizeEtfTickers(b.etfTickers ?? saved?.etfTickers),
    syncCapital: b.syncCapital !== undefined ? Boolean(b.syncCapital) : (saved?.syncCapital ?? true),
    importClosedTrades:
      b.importClosedTrades !== undefined ? Boolean(b.importClosedTrades) : (saved?.importClosedTrades ?? true),
  };

  try {
    const xml = await fetchFlexStatement(token, queryId);
    const parsed = parseFlexXml(xml);
    const result = reconcileFlexData(db, parsed, options, { dryRun });

    if (!dryRun && saved) {
      const updated = {
        ...saved,
        lastSyncAt: new Date().toISOString(),
        lastSyncSummary: {
          accountMasked: result.accountMasked,
          navUsd: result.navUsd,
          etfsCount: result.etfsUpdated.length,
          openCount: result.openSwings.length,
          closedCount: result.closedSwings.length,
        },
      };
      await writeRawConfig(updated);
    }

    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'IBKR Flex sync failed';
    const isClientErr = /invalid|required|xml/i.test(msg);
    res.status(isClientErr ? 400 : 502).json({ error: msg });
  }
});

router.post('/import-xml', async (req, res) => {
  const b = req.body || {};
  const xml = String(b.xml || '');
  const dryRun = Boolean(b.dryRun);
  const saved = await readRawIbkrConfig();

  if (!xml.trim()) {
    return res.status(400).json({ error: 'Flex XML content is required' });
  }

  const options = {
    etfTickers: normalizeEtfTickers(b.etfTickers ?? saved?.etfTickers),
    syncCapital: b.syncCapital !== undefined ? Boolean(b.syncCapital) : (saved?.syncCapital ?? true),
    importClosedTrades:
      b.importClosedTrades !== undefined ? Boolean(b.importClosedTrades) : (saved?.importClosedTrades ?? true),
  };

  try {
    const parsed = parseFlexXml(xml);
    const result = reconcileFlexData(db, parsed, options, { dryRun });

    if (!dryRun && saved) {
      const updated = {
        ...saved,
        lastSyncAt: new Date().toISOString(),
        lastSyncSummary: {
          accountMasked: result.accountMasked,
          navUsd: result.navUsd,
          etfsCount: result.etfsUpdated.length,
          openCount: result.openSwings.length,
          closedCount: result.closedSwings.length,
        },
      };
      await writeRawConfig(updated);
    }

    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to parse IBKR Flex XML' });
  }
});

export { PORTABLE_ENCRYPTION_FORMAT };
export default router;
