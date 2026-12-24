import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { Router } from 'express';
import { DATA_DIR, UPLOADS_DIR } from '../db.js';

const UI_PREFS_PATH = path.join(DATA_DIR, 'ui-preferences.json');
const COMPARE_STATE_PATH = path.join(DATA_DIR, 'compare-state.json');
const MAX_BACKGROUND_BYTES = 20 * 1024 * 1024; // 20 MB

const VALID_CORR_WINDOWS = new Set(['5d', '1m', '3m', '6m', '1y']);
const VALID_RISK_PROFILES = new Set(['risk_off', 'balanced', 'growth']);

const DEFAULT_COMPARE_STATE = {
  tickers: [],
  manualChecklists: {},
  preferences: {
    slotsToFill: null,
    diversifySectors: true,
    maxSwingPool: false,
    riskProfile: 'balanced',
    correlationPreference: -1,
    correlationWindow: '6m',
  },
  bundle: null,
};

function normalizeCompareState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const tickers = Array.isArray(src.tickers)
    ? Array.from(
        new Set(
          src.tickers
            .map((t) => String(t || '').trim().toUpperCase())
            .filter(Boolean)
        )
      ).slice(0, 8)
    : [];

  const manualChecklists =
    src.manualChecklists && typeof src.manualChecklists === 'object' && !Array.isArray(src.manualChecklists)
      ? src.manualChecklists
      : {};

  const rawPrefs =
    src.preferences && typeof src.preferences === 'object' && !Array.isArray(src.preferences)
      ? src.preferences
      : {};
  const rawSlots = rawPrefs.slotsToFill;
  const slotsToFill =
    rawSlots !== null && rawSlots !== undefined && Number.isFinite(Number(rawSlots)) && Number(rawSlots) >= 1
      ? Math.min(8, Math.round(Number(rawSlots)))
      : null;
  const rawCorr = Number(rawPrefs.correlationPreference);
  const correlationPreference = Number.isFinite(rawCorr)
    ? Math.max(-1, Math.min(1, rawCorr))
    : DEFAULT_COMPARE_STATE.preferences.correlationPreference;

  const preferences = {
    slotsToFill,
    diversifySectors:
      typeof rawPrefs.diversifySectors === 'boolean'
        ? rawPrefs.diversifySectors
        : DEFAULT_COMPARE_STATE.preferences.diversifySectors,
    maxSwingPool:
      typeof rawPrefs.maxSwingPool === 'boolean'
        ? rawPrefs.maxSwingPool
        : DEFAULT_COMPARE_STATE.preferences.maxSwingPool,
    riskProfile: VALID_RISK_PROFILES.has(rawPrefs.riskProfile)
      ? rawPrefs.riskProfile
      : DEFAULT_COMPARE_STATE.preferences.riskProfile,
    correlationPreference,
    correlationWindow: VALID_CORR_WINDOWS.has(rawPrefs.correlationWindow)
      ? rawPrefs.correlationWindow
      : DEFAULT_COMPARE_STATE.preferences.correlationWindow,
  };

  const bundle =
    src.bundle && typeof src.bundle === 'object' && Array.isArray(src.bundle.candidates)
      ? src.bundle
      : null;

  return {
    tickers,
    manualChecklists,
    preferences,
    bundle,
  };
}

function readCompareState() {
  try {
    if (!fs.existsSync(COMPARE_STATE_PATH)) {
      return normalizeCompareState(DEFAULT_COMPARE_STATE);
    }
    const raw = fs.readFileSync(COMPARE_STATE_PATH, 'utf8');
    return normalizeCompareState(JSON.parse(raw));
  } catch {
    return normalizeCompareState(DEFAULT_COMPARE_STATE);
  }
}

function writeCompareState(state) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmpPath = `${COMPARE_STATE_PATH}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmpPath, COMPARE_STATE_PATH);
}

const MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/avif': 'avif',
};

const MIN_PANEL_OPACITY = 20;
const MAX_PANEL_OPACITY = 100;
const DEFAULT_PANEL_OPACITY = 72;

function normalizePanelOpacity(raw, fallback = DEFAULT_PANEL_OPACITY) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(MAX_PANEL_OPACITY, Math.max(MIN_PANEL_OPACITY, Math.round(num)));
}

const VALID_THEME_MODES = new Set(['dark', 'light', 'system']);

function normalizeThemeMode(raw, fallback = 'dark') {
  return typeof raw === 'string' && VALID_THEME_MODES.has(raw) ? raw : fallback;
}

const DEFAULT_PREFS = {
  blurPortfolio: false,
  blurPnl: false,
  themeMode: 'dark',
  backgroundMode: 'default',
  backgroundSoftBlur: true,
  backgroundImagePath: null,
  backgroundImageName: null,
  panelOpacity: DEFAULT_PANEL_OPACITY,
};

function resolveBackgroundUploadFile(webPath) {
  if (typeof webPath !== 'string' || !webPath.startsWith('/uploads/')) return null;
  const base = path.posix.basename(webPath);
  if (!base.startsWith('background-') || base.includes('..') || base.includes('/') || base.includes('\\')) {
    return null;
  }
  const absUploads = path.resolve(UPLOADS_DIR);
  const absFile = path.resolve(absUploads, base);
  if (!absFile.startsWith(absUploads + path.sep)) return null;
  return absFile;
}

function safeUnlinkBackground(webPath) {
  const absFile = resolveBackgroundUploadFile(webPath);
  if (!absFile) return;
  try {
    if (fs.existsSync(absFile)) {
      fs.unlinkSync(absFile);
    }
  } catch {
    // Ignore best-effort cleanup error
  }
}

function readPrefs() {
  try {
    if (!fs.existsSync(UI_PREFS_PATH)) return { ...DEFAULT_PREFS };
    const raw = fs.readFileSync(UI_PREFS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    const prefs = {
      blurPortfolio: Boolean(parsed?.blurPortfolio),
      blurPnl: Boolean(parsed?.blurPnl),
      themeMode: normalizeThemeMode(parsed?.themeMode, 'dark'),
      backgroundMode: parsed?.backgroundMode === 'custom' ? 'custom' : 'default',
      backgroundSoftBlur:
        typeof parsed?.backgroundSoftBlur === 'boolean' ? parsed.backgroundSoftBlur : true,
      backgroundImagePath:
        typeof parsed?.backgroundImagePath === 'string' ? parsed.backgroundImagePath : null,
      backgroundImageName:
        typeof parsed?.backgroundImageName === 'string' ? parsed.backgroundImageName : null,
      panelOpacity: normalizePanelOpacity(parsed?.panelOpacity, DEFAULT_PANEL_OPACITY),
    };

    if (prefs.backgroundImagePath) {
      const absFile = resolveBackgroundUploadFile(prefs.backgroundImagePath);
      if (!absFile || !fs.existsSync(absFile)) {
        prefs.backgroundImagePath = null;
        prefs.backgroundImageName = null;
        if (prefs.backgroundMode === 'custom') {
          prefs.backgroundMode = 'default';
        }
      }
    }

    return prefs;
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function writePrefs(prefs) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmpPath = `${UI_PREFS_PATH}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(prefs, null, 2), 'utf8');
  fs.renameSync(tmpPath, UI_PREFS_PATH);
}

const router = Router();

router.get('/', (_req, res) => {
  res.json(readPrefs());
});

router.put('/', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const current = readPrefs();
  const next = {
    ...current,
    ...(typeof body.blurPortfolio === 'boolean' ? { blurPortfolio: body.blurPortfolio } : {}),
    ...(typeof body.blurPnl === 'boolean' ? { blurPnl: body.blurPnl } : {}),
    ...(body.themeMode !== undefined
      ? { themeMode: normalizeThemeMode(body.themeMode, current.themeMode) }
      : {}),
    ...(body.backgroundMode === 'default' || body.backgroundMode === 'custom'
      ? { backgroundMode: body.backgroundMode }
      : {}),
    ...(typeof body.backgroundSoftBlur === 'boolean'
      ? { backgroundSoftBlur: body.backgroundSoftBlur }
      : {}),
    ...(body.panelOpacity !== undefined
      ? { panelOpacity: normalizePanelOpacity(body.panelOpacity, current.panelOpacity) }
      : {}),
  };

  writePrefs(next);
  res.json(next);
});

router.post(
  '/background',
  express.raw({
    type: Object.keys(MIME_TO_EXT),
    limit: MAX_BACKGROUND_BYTES,
  }),
  (req, res) => {
    const contentType = String(req.headers['content-type'] || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    const ext = MIME_TO_EXT[contentType];
    if (!ext) {
      return res.status(400).json({
        error: 'Unsupported image format. Please choose PNG, JPG, WebP, or AVIF.',
      });
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: 'Uploaded background image is empty.' });
    }
    if (req.body.length > MAX_BACKGROUND_BYTES) {
      return res.status(413).json({ error: 'Background image must be 20 MB or smaller.' });
    }

    let displayName = 'Custom background';
    const rawHeaderName = req.headers['x-filename'];
    if (typeof rawHeaderName === 'string' && rawHeaderName.trim()) {
      try {
        displayName = path.basename(decodeURIComponent(rawHeaderName)).slice(0, 120) || displayName;
      } catch {
        displayName = path.basename(rawHeaderName).slice(0, 120) || displayName;
      }
    }

    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    const outName = `background-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
    const outPath = path.join(UPLOADS_DIR, outName);
    fs.writeFileSync(outPath, req.body);

    const current = readPrefs();
    const previousPath = current.backgroundImagePath;
    const next = {
      ...current,
      backgroundMode: 'custom',
      backgroundImagePath: `/uploads/${outName}`,
      backgroundImageName: displayName,
    };

    writePrefs(next);
    if (previousPath && previousPath !== next.backgroundImagePath) {
      safeUnlinkBackground(previousPath);
    }

    return res.status(201).json(next);
  }
);

router.delete('/background', (_req, res) => {
  const current = readPrefs();
  if (current.backgroundImagePath) {
    safeUnlinkBackground(current.backgroundImagePath);
  }
  const next = {
    ...current,
    backgroundMode: 'default',
    backgroundImagePath: null,
    backgroundImageName: null,
  };
  writePrefs(next);
  res.json(next);
});

router.get('/compare', (_req, res) => {
  res.json(readCompareState());
});

router.put('/compare', (req, res) => {
  const next = normalizeCompareState(req.body);
  writeCompareState(next);
  res.json(next);
});

export default router;
