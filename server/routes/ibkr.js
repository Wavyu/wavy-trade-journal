import fs from 'node:fs';
import { Router } from 'express';
import { DATA_DIR, db, IBKR_CONFIG_PATH, IS_EXTERNAL_DATA_DIR } from '../db.js';
import { fetchFlexStatement, parseFlexXml, reconcileFlexData } from '../services/ibkrFlex.js';
import {
  decryptToken,
  encryptToken,
  getEncryptionBackend,
  isEncryptionAvailable,
} from '../services/tokenCrypto.js';

const router = Router();

function readRawConfig() {
  if (!fs.existsSync(IBKR_CONFIG_PATH)) {
    return null;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(IBKR_CONFIG_PATH, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;

    if (raw.tokenEncrypted) {
      if (isEncryptionAvailable()) {
        try {
          const decrypted = decryptToken(raw.tokenEncrypted);
          return { ...raw, token: decrypted, tokenDecryptFailed: false };
        } catch {
          return { ...raw, token: '', tokenDecryptFailed: true };
        }
      }
      return { ...raw, token: '', tokenDecryptFailed: true };
    }

    // Automatic migration: encrypt legacy plaintext token in place when OS crypto is available
    if (raw.token && isEncryptionAvailable()) {
      const migrated = {
        ...raw,
        tokenEncrypted: encryptToken(raw.token),
        encryptionVersion: 1,
      };
      delete migrated.token;
      fs.writeFileSync(IBKR_CONFIG_PATH, JSON.stringify(migrated, null, 2), 'utf8');
      return { ...migrated, token: String(raw.token), tokenDecryptFailed: false };
    }

    return raw;
  } catch {
    return null;
  }
}

function writeRawConfig(cfg) {
  const { token, tokenDecryptFailed: _ignored, ...rest } = cfg || {};
  if (token && isEncryptionAvailable()) {
    const payload = {
      ...rest,
      tokenEncrypted: encryptToken(token),
      encryptionVersion: 1,
    };
    fs.writeFileSync(IBKR_CONFIG_PATH, JSON.stringify(payload, null, 2), 'utf8');
    return { ...payload, token: String(token), tokenDecryptFailed: false };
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
  if (!Array.isArray(list)) {
    return String(list || '')
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
  }
  return Array.from(
    new Set(list.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean))
  );
}

function buildPublicStatus(raw) {
  const existingEtfs = db
    .prepare('SELECT ticker FROM etf_holdings ORDER BY ticker ASC')
    .all()
    .map((r) => String(r.ticker).toUpperCase());

  const encryptionAvailable = isEncryptionAvailable();
  const encryptionBackend = getEncryptionBackend();

  if (!raw || (!raw.token && !raw.tokenEncrypted) || !raw.queryId) {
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
      tokenEncrypted: false,
      encryptionAvailable,
      encryptionBackend,
      tokenDecryptFailed: Boolean(raw?.tokenDecryptFailed),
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
    tokenEncrypted: Boolean(raw.tokenEncrypted),
    encryptionAvailable,
    encryptionBackend,
    tokenDecryptFailed: Boolean(raw.tokenDecryptFailed),
  };
}

router.get('/config', (_req, res) => {
  res.json(buildPublicStatus(readRawConfig()));
});

router.put('/config', (req, res) => {
  const prev = readRawConfig() || {};
  const b = req.body || {};

  const nextToken = String(b.token || '').trim() || String(prev.token || '').trim();
  const nextQueryId = String(b.queryId ?? prev.queryId ?? '').trim();

  if (!nextToken || !nextQueryId) {
    return res.status(400).json({ error: 'Both IBKR Flex Token and Query ID are required' });
  }

  const nextConfig = {
    token: nextToken,
    queryId: nextQueryId,
    etfTickers: normalizeEtfTickers(b.etfTickers ?? prev.etfTickers),
    syncCapital: b.syncCapital !== undefined ? Boolean(b.syncCapital) : (prev.syncCapital ?? true),
    importClosedTrades:
      b.importClosedTrades !== undefined ? Boolean(b.importClosedTrades) : (prev.importClosedTrades ?? true),
    lastSyncAt: prev.lastSyncAt || null,
    lastSyncSummary: prev.lastSyncSummary || null,
  };

  const savedConfig = writeRawConfig(nextConfig);
  res.json(buildPublicStatus(savedConfig));
});

router.delete('/config', (_req, res) => {
  if (fs.existsSync(IBKR_CONFIG_PATH)) {
    fs.unlinkSync(IBKR_CONFIG_PATH);
  }
  res.json(buildPublicStatus(null));
});

router.post('/sync', async (req, res) => {
  const b = req.body || {};
  const saved = readRawConfig();

  const token = String(b.token || '').trim() || String(saved?.token || '').trim();
  const queryId = String(b.queryId || '').trim() || String(saved?.queryId || '').trim();
  const dryRun = Boolean(b.dryRun);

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
      writeRawConfig(updated);
    }

    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'IBKR Flex sync failed' });
  }
});

router.post('/import-xml', (req, res) => {
  const b = req.body || {};
  const xml = String(b.xml || '');
  const dryRun = Boolean(b.dryRun);
  const saved = readRawConfig();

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
      writeRawConfig(updated);
    }

    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to parse IBKR Flex XML' });
  }
});

export default router;
