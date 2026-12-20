import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import {
  db,
  mapTradeRow,
  runInTransaction,
  toSqlBool,
  TRADE_BOOL_FIELDS,
  UPLOADS_DIR,
} from '../db.js';
import { clearDemoData, seedDemoData } from '../seed.js';
import {
  BACKUP_FORMAT_V2,
  BACKUP_VERSION_V2,
  calculateImageLineBytes,
  formatBytesCompact,
  mimeToExtension,
  normalizeImageMime,
  resolveBackupLimits,
  sanitizeUploadFilename,
} from '../services/backupLimits.js';
import {
  DEFAULT_BENCHMARK_TICKER,
  DEFAULT_MAX_OPEN_RISK_PCT,
  normalizeBenchmarkTicker,
} from '../../shared/portfolioAnalytics.js';

class BackupHttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

function csvEscape(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function writeStreamChunk(res, chunk) {
  return new Promise((resolve, reject) => {
    if (res.destroyed || res.writableEnded) {
      reject(new Error('Response stream closed before export completed'));
      return;
    }
    const ok = res.write(chunk);
    if (ok) {
      resolve();
      return;
    }
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const onClose = () => {
      cleanup();
      reject(new Error('Client disconnected during export'));
    };
    const cleanup = () => {
      res.off('drain', onDrain);
      res.off('error', onError);
      res.off('close', onClose);
    };
    res.once('drain', onDrain);
    res.once('error', onError);
    res.once('close', onClose);
  });
}

function safeUnlink(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Best-effort cleanup
  }
}

function validateAndDecodeBase64(b64, maxImageBytes) {
  if (typeof b64 !== 'string' || b64.length === 0) {
    throw new BackupHttpError(400, 'Image payload is missing base64 data');
  }
  const clean = b64.replace(/\s+/g, '');
  if (clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    throw new BackupHttpError(400, 'Image payload contains invalid base64 data');
  }
  const buf = Buffer.from(clean, 'base64');
  if (buf.length === 0) {
    throw new BackupHttpError(400, 'Image payload decoded to 0 bytes');
  }
  if (buf.length > maxImageBytes) {
    throw new BackupHttpError(
      413,
      `Image exceeds per-image limit (${formatBytesCompact(buf.length)} > ${formatBytesCompact(maxImageBytes)})`
    );
  }
  return buf;
}

export function buildExportPlan(database, uploadsDir, effectiveLimits) {
  const portfolio_config = database.prepare('SELECT * FROM portfolio_config WHERE id = 1').get();
  const etf_holdings = database.prepare('SELECT * FROM etf_holdings ORDER BY id ASC').all();
  const trades = database.prepare('SELECT * FROM trades ORDER BY id ASC').all().map(mapTradeRow);
  const trade_executions = database.prepare('SELECT * FROM trade_executions ORDER BY id ASC').all();
  const monthly_notes = database
    .prepare('SELECT * FROM monthly_notes ORDER BY month_key ASC')
    .all();

  const headerObj = {
    format: BACKUP_FORMAT_V2,
    version: BACKUP_VERSION_V2,
    exported_at: new Date().toISOString(),
    portfolio_config,
    etf_holdings,
    trades,
    trade_executions,
    monthly_notes,
  };
  const headerLine = `${JSON.stringify(headerObj)}\n`;
  const headerBytes = Buffer.byteLength(headerLine, 'utf8');

  if (headerBytes > effectiveLimits.maxSnapshotLineBytes) {
    throw new BackupHttpError(
      413,
      `Journal database snapshot (${formatBytesCompact(headerBytes)}) exceeds limit (${formatBytesCompact(effectiveLimits.maxSnapshotLineBytes)}).`
    );
  }

  const seenPaths = new Set();
  const imagePlan = [];
  let totalBytes = headerBytes;

  for (const t of trades) {
    for (const imgPath of [t.entry_chart_path, t.exit_chart_path]) {
      if (!imgPath || typeof imgPath !== 'string' || seenPaths.has(imgPath)) continue;
      const safeName = sanitizeUploadFilename(imgPath);
      if (!safeName) continue;
      seenPaths.add(imgPath);

      const abs = path.join(uploadsDir, path.posix.basename(imgPath));
      if (!fs.existsSync(abs)) continue;
      const stat = fs.statSync(abs);
      if (!stat.isFile()) continue;

      const rawBytes = stat.size;
      if (rawBytes > effectiveLimits.maxImageBytes) {
        throw new BackupHttpError(
          413,
          `Chart "${safeName}" (${formatBytesCompact(rawBytes)}) exceeds the ${formatBytesCompact(effectiveLimits.maxImageBytes)} per-image limit.`
        );
      }

      const ext = path.posix.extname(safeName).slice(1).toLowerCase() || 'png';
      const mime = normalizeImageMime(ext);
      if (!mime) continue;

      const lineBytes = calculateImageLineBytes(imgPath, mime, rawBytes);
      if (lineBytes > effectiveLimits.maxImageLineBytes) {
        throw new BackupHttpError(
          413,
          `Encoded chart "${safeName}" (${formatBytesCompact(lineBytes)}) exceeds the per-image line limit (${formatBytesCompact(effectiveLimits.maxImageLineBytes)}).`
        );
      }

      totalBytes += lineBytes;
      imagePlan.push({ imgPath, abs, mime, rawBytes, lineBytes });
    }
  }

  if (totalBytes > effectiveLimits.maxBackupBytes) {
    throw new BackupHttpError(
      413,
      `Backup file size (${formatBytesCompact(totalBytes)}, ${totalBytes} bytes) exceeds the ${formatBytesCompact(effectiveLimits.maxBackupBytes)} (${effectiveLimits.maxBackupBytes} bytes) limit.`
    );
  }

  return { headerLine, headerBytes, imagePlan, totalBytes };
}

function insertRestoredSnapshot(database, runTx, data, pathMap) {
  const cfg = data.portfolio_config;
  if (!cfg || typeof cfg !== 'object' || !Array.isArray(data.trades)) {
    throw new BackupHttpError(400, 'Invalid backup format: missing portfolio_config or trades array');
  }

  const previousTradeRows = database
    .prepare('SELECT entry_chart_path, exit_chart_path FROM trades')
    .all();

  const previousChartFiles = new Set();
  for (const row of previousTradeRows) {
    for (const p of [row.entry_chart_path, row.exit_chart_path]) {
      const safe = sanitizeUploadFilename(p);
      if (safe) previousChartFiles.add(path.posix.basename(p));
    }
  }

  runTx(() => {
    database.exec(
      'DELETE FROM monthly_notes; DELETE FROM trade_executions; DELETE FROM trades; DELETE FROM etf_holdings; DELETE FROM portfolio_config;'
    );

    const cfgTotal = Number(cfg.total_capital ?? 10000);
    const cfgSwing = Number(cfg.swing_target_pct ?? 55);
    const cfgEtf = Number(cfg.etf_target_pct ?? 30);
    const cfgCash = Number(cfg.cash_target_pct ?? 15);
    const cfgBaseMax = Number(cfg.base_max_pos_pct ?? 60);
    const cfgRiskPct = Number(cfg.swing_risk_per_trade_pct ?? 3);
    const cfgTargetStocks = Math.round(Number(cfg.target_simultaneous_stocks ?? 4));
    const cfgBenchmarkTicker = normalizeBenchmarkTicker(
      cfg.benchmark_ticker,
      DEFAULT_BENCHMARK_TICKER
    );
    const cfgMaxOpenRiskPct = Number(cfg.max_open_risk_pct ?? DEFAULT_MAX_OPEN_RISK_PCT);

    if (!Number.isFinite(cfgTotal) || cfgTotal <= 0) {
      throw new BackupHttpError(400, 'Invalid backup: portfolio_config.total_capital must be > 0');
    }
    if (
      !Number.isFinite(cfgSwing) ||
      !Number.isFinite(cfgEtf) ||
      !Number.isFinite(cfgCash) ||
      cfgSwing < 0 ||
      cfgSwing > 100 ||
      cfgEtf < 0 ||
      cfgEtf > 100 ||
      cfgCash < 0 ||
      cfgCash > 100 ||
      Math.abs(cfgSwing + cfgEtf + cfgCash - 100) > 0.05
    ) {
      throw new BackupHttpError(400, 'Invalid backup: allocation split must be 0–100% summing to 100%');
    }

    const cfgBaseCurrency =
      typeof cfg.base_currency === 'string' && /^[A-Za-z]{3}$/.test(cfg.base_currency.trim())
        ? cfg.base_currency.trim().toUpperCase()
        : 'USD';

    database
      .prepare(
        `
      INSERT INTO portfolio_config (
        id, total_capital, base_currency, swing_target_pct, etf_target_pct, cash_target_pct, base_max_pos_pct, swing_risk_per_trade_pct, target_simultaneous_stocks, benchmark_ticker, max_open_risk_pct, onboarding_completed, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `
      )
      .run(
        cfgTotal,
        cfgBaseCurrency,
        cfgSwing,
        cfgEtf,
        cfgCash,
        Math.max(5, Math.min(100, Number.isFinite(cfgBaseMax) ? cfgBaseMax : 60)),
        Math.max(0.25, Math.min(25, Number.isFinite(cfgRiskPct) ? cfgRiskPct : 3)),
        Math.max(1, Math.min(20, Number.isFinite(cfgTargetStocks) ? cfgTargetStocks : 4)),
        cfgBenchmarkTicker,
        Math.max(
          1,
          Math.min(
            50,
            Number.isFinite(cfgMaxOpenRiskPct) && cfgMaxOpenRiskPct > 0
              ? cfgMaxOpenRiskPct
              : DEFAULT_MAX_OPEN_RISK_PCT
          )
        ),
        cfg.onboarding_completed !== undefined ? toSqlBool(cfg.onboarding_completed) : 1,
        String(cfg.updated_at || new Date().toISOString())
      );

    const insertEtf = database.prepare(`
      INSERT INTO etf_holdings (id, ticker, name, currency, fx_rate_to_base, shares, avg_cost, value_usd, notes, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const etf of data.etf_holdings || []) {
      const etfCur =
        typeof etf.currency === 'string' && /^[A-Za-z]{3}$/.test(etf.currency.trim())
          ? etf.currency.trim().toUpperCase()
          : cfgBaseCurrency;
      const etfFxRaw = Number(etf.fx_rate_to_base);
      const etfFx = etfCur === cfgBaseCurrency ? 1 : Number.isFinite(etfFxRaw) && etfFxRaw > 0 ? etfFxRaw : 1;
      insertEtf.run(
        Number(etf.id),
        String(etf.ticker),
        String(etf.name || etf.ticker),
        etfCur,
        etfFx,
        Number(etf.shares ?? 0),
        Number(etf.avg_cost ?? 0),
        Number(etf.value_usd ?? 0),
        String(etf.notes ?? ''),
        String(etf.updated_at || new Date().toISOString())
      );
    }

    const tradeCols = [
      'id', 'ticker', 'company_name', 'currency', 'fx_rate_to_base', 'sector', 'correlation_group', 'status', 'timeframe',
      'entry_date', 'entry_price', 'planned_entry_price', 'current_price', 'position_size_usd', 'fees_usd', 'fees_estimated', 'shares', 'remaining_shares',
      'market_cap_m', 'beta_1y', 'analyst_rating', 'rsi_14', 'dd_score', 'fear_greed_index',
      'entry_line_type', 'htf_bounce_confirmed', 'ltf_confluence', 'no_body_cross_confirmed',
      'historical_respects_count', 'local_low_price', 'bounce_5pct_confirmed',
      'l1_price', 'h1_price', 'l2_price', 'h2_price', 'l3_price',
      'below_vrvp_poc', 'vrvp_poc_price', 'below_3ema', 'market_structure',
      'volume_absorption', 'ssl_sweep', 'clear_low_vol_setup',
      'tp_safe_price', 'tp_max_price', 'stop_loss_price', 'secondary_ltf_stop_price',
      'ema10_under_2days', 'ema21_failed_close', 'ema50_hit_magnet',
      'exit_date', 'exit_price', 'realized_pnl_usd', 'realized_pnl_pct', 'r_multiple',
      'exit_reason', 'sold_too_early', 'reversed_after_exit',
      'dd_notes', 'reddit_key_stats', 'team_checked', 'lessons_learned',
      'entry_chart_path', 'exit_chart_path', 'is_demo', 'is_paper', 'plan_followed',
      'skip_reason', 'review_due_date', 'skip_verdict', 'skip_review_notes',
      'ibkr_source', 'ibkr_trade_ids', 'created_at', 'updated_at',
    ];

    const placeholders = tradeCols.map(() => '?').join(', ');
    const insertTrade = database.prepare(
      `INSERT INTO trades (${tradeCols.join(', ')}) VALUES (${placeholders})`
    );

    for (const t of data.trades) {
      const vals = tradeCols.map((col) => {
        if (col === 'entry_chart_path' || col === 'exit_chart_path') {
          const orig = t[col];
          if (typeof orig === 'string' && pathMap.has(orig)) {
            return pathMap.get(orig);
          }
          if (typeof orig === 'string') {
            return sanitizeUploadFilename(orig) ? orig : null;
          }
          return null;
        }
        if (TRADE_BOOL_FIELDS.includes(col)) return toSqlBool(t[col]);
        if (col === 'plan_followed') {
          if (t.plan_followed === null || t.plan_followed === undefined || t.plan_followed === '') return null;
          return toSqlBool(t.plan_followed);
        }
        if (col === 'skip_reason' || col === 'skip_review_notes') {
          return typeof t[col] === 'string' ? t[col] : '';
        }
        if (col === 'review_due_date') {
          return typeof t.review_due_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.review_due_date.trim())
            ? t.review_due_date.trim()
            : null;
        }
        if (col === 'skip_verdict') {
          return t.skip_verdict === 'GOOD_PASS' || t.skip_verdict === 'MISSED_OPPORTUNITY'
            ? t.skip_verdict
            : null;
        }
        if (col === 'currency') {
          return typeof t.currency === 'string' && /^[A-Za-z]{3}$/.test(t.currency.trim())
            ? t.currency.trim().toUpperCase()
            : cfgBaseCurrency;
        }
        if (col === 'fx_rate_to_base') {
          const fx = Number(t.fx_rate_to_base);
          return Number.isFinite(fx) && fx > 0 ? fx : 1;
        }
        if (col === 'ibkr_trade_ids' && t[col] === undefined) return '';
        if (col === 'fees_usd') {
          const fees = Number(t.fees_usd);
          return Number.isFinite(fees) && fees > 0 ? Number(fees.toFixed(2)) : 0;
        }
        if (col === 'planned_entry_price') {
          const planned = Number(t.planned_entry_price);
          return t.planned_entry_price !== null &&
            t.planned_entry_price !== undefined &&
            Number.isFinite(planned) &&
            planned > 0
            ? planned
            : null;
        }
        return t[col] === undefined ? null : t[col];
      });
      insertTrade.run(...vals);
    }

    const insertExec = database.prepare(`
      INSERT INTO trade_executions (
        id, trade_id, execution_type, execution_date, price, shares, pct_of_position, ema_level, realized_pnl_usd, fees_usd, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const ex of data.trade_executions || []) {
      const execFee = Number(ex.fees_usd);
      insertExec.run(
        Number(ex.id),
        Number(ex.trade_id),
        String(ex.execution_type),
        String(ex.execution_date),
        Number(ex.price),
        Number(ex.shares),
        ex.pct_of_position ?? null,
        ex.ema_level ?? null,
        Number(ex.realized_pnl_usd ?? 0),
        Number.isFinite(execFee) && execFee > 0 ? Number(execFee.toFixed(2)) : 0,
        String(ex.notes ?? ''),
        String(ex.created_at || new Date().toISOString())
      );
    }

    const insertNote = database.prepare(`
      INSERT INTO monthly_notes (month_key, content, rule_to_carry_forward, review_completed_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const note of data.monthly_notes || []) {
      if (note && typeof note.month_key === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(note.month_key)) {
        insertNote.run(
          note.month_key,
          String(note.content ?? ''),
          String(note.rule_to_carry_forward ?? ''),
          typeof note.review_completed_at === 'string' && note.review_completed_at.trim()
            ? note.review_completed_at.trim()
            : null,
          String(note.updated_at || new Date().toISOString())
        );
      }
    }
  });

  const newReferencedFiles = new Set();
  for (const t of data.trades) {
    for (const col of ['entry_chart_path', 'exit_chart_path']) {
      const p = t[col];
      const finalPath = typeof p === 'string' && pathMap.has(p) ? pathMap.get(p) : p;
      const safe = sanitizeUploadFilename(finalPath);
      if (safe) newReferencedFiles.add(path.posix.basename(finalPath));
    }
  }

  return { previousChartFiles, newReferencedFiles };
}

export function createBackupRouter(options = {}) {
  const effectiveLimits = resolveBackupLimits(options.limits);
  const renameFile = options.renameFile || fs.renameSync;
  const uploadsDir = options.uploadsDir || UPLOADS_DIR;
  const database = options.database || db;
  const runTx = options.runTx || runInTransaction;

  const router = Router();

  router.get('/limits', (_req, res) => {
    res.json({
      format: BACKUP_FORMAT_V2,
      version: BACKUP_VERSION_V2,
      ...effectiveLimits,
    });
  });

  router.get('/export', async (req, res) => {
    let plan;
    try {
      plan = buildExportPlan(database, uploadsDir, effectiveLimits);
    } catch (err) {
      const status = err instanceof BackupHttpError ? err.statusCode : 500;
      return res.status(status).json({ error: err.message || 'Failed to prepare backup export' });
    }

    if (req.query.check === '1') {
      return res.json({
        ok: true,
        totalBytes: plan.totalBytes,
        maxBackupBytes: effectiveLimits.maxBackupBytes,
        imageCount: plan.imagePlan.length,
      });
    }

    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Length', String(plan.totalBytes));
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="wavy-trade-journal-backup-${new Date().toISOString().slice(0, 10)}.wtj.ndjson"`
    );

    try {
      await writeStreamChunk(res, plan.headerLine);
      for (const item of plan.imagePlan) {
        const b64 = fs.readFileSync(item.abs).toString('base64');
        const line = `${JSON.stringify({
          type: 'image',
          path: item.imgPath,
          mime: item.mime,
          data: b64,
        })}\n`;
        await writeStreamChunk(res, line);
      }
      res.end();
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({ error: err.message || 'Failed to stream backup export' });
      } else if (!res.destroyed) {
        res.destroy(err);
      }
    }
  });

  router.post('/import', (req, res) => {
    fs.mkdirSync(uploadsDir, { recursive: true });

    const restoreId = crypto.randomBytes(6).toString('hex');
    let imageCounter = 0;
    const tempFiles = [];
    const writtenNewFiles = [];
    const pathMap = new Map();

    let settled = false;
    let mode = null; // 'v2-ndjson' | 'v1-legacy-json'
    let sniffCompact = '';
    let totalBytes = 0;

    // NDJSON state
    let lineIndex = 0;
    let currentLineChunks = [];
    let currentLineBytes = 0;
    let snapshot = null;

    // Legacy JSON state
    let legacyChunks = [];

    const cleanupArtifacts = () => {
      for (const f of tempFiles) safeUnlink(f);
      for (const f of writtenNewFiles) safeUnlink(f);
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;

      currentLineChunks = [];
      legacyChunks = [];
      cleanupArtifacts();

      const isSqliteConstraint =
        String(err?.code || '').startsWith('SQLITE_CONSTRAINT') ||
        (err?.code === 'ERR_SQLITE_ERROR' &&
          /constraint failed/i.test(String(err?.errstr || err?.message || '')));
      const status =
        err instanceof BackupHttpError
          ? err.statusCode
          : isSqliteConstraint
          ? 400
          : 500;
      const message = err instanceof Error ? err.message : 'Backup restore failed';

      if (!res.headersSent) {
        res.setHeader('Connection', 'close');
        res.status(status).json({ error: message });
      }
      // Drain remaining request body so HTTP clients receive the error response cleanly instead of ECONNRESET
      req.resume();
    };

    const writeUniqueImage = (relPath, mimeInput, b64Data) => {
      const safeOrig = sanitizeUploadFilename(relPath);
      if (!safeOrig) {
        throw new BackupHttpError(400, `Invalid image path in backup: ${String(relPath)}`);
      }
      const normalizedMime = normalizeImageMime(mimeInput);
      if (!normalizedMime) {
        throw new BackupHttpError(400, `Unsupported image format for ${safeOrig}`);
      }
      const buf = validateAndDecodeBase64(b64Data, effectiveLimits.maxImageBytes);

      imageCounter += 1;
      const extFromOrig = path.posix.extname(safeOrig);
      const safeName = extFromOrig ? safeOrig : `${safeOrig}.${mimeToExtension(normalizedMime)}`;
      const finalName = `restore-${restoreId}-${imageCounter}-${safeName}`;
      const tmpPath = path.join(uploadsDir, `.tmp-${restoreId}-${imageCounter}`);
      const finalPath = path.join(uploadsDir, finalName);

      tempFiles.push(tmpPath);
      fs.writeFileSync(tmpPath, buf);
      renameFile(tmpPath, finalPath);

      const tmpIdx = tempFiles.indexOf(tmpPath);
      if (tmpIdx !== -1) tempFiles.splice(tmpIdx, 1);
      writtenNewFiles.push(finalPath);
      pathMap.set(relPath, `/uploads/${finalName}`);
    };

    const processNdjsonLine = (lineBuf, idx) => {
      const text = lineBuf.toString('utf8').trim();
      if (!text) {
        if (idx === 0) {
          throw new BackupHttpError(400, 'Invalid backup: empty database snapshot line');
        }
        return;
      }

      let obj;
      try {
        obj = JSON.parse(text);
      } catch {
        throw new BackupHttpError(400, `Invalid JSON on backup line ${idx + 1}`);
      }

      if (idx === 0) {
        if (
          !obj ||
          obj.format !== BACKUP_FORMAT_V2 ||
          obj.version !== BACKUP_VERSION_V2 ||
          !obj.portfolio_config ||
          !Array.isArray(obj.trades)
        ) {
          throw new BackupHttpError(400, 'Invalid v2 backup header');
        }
        snapshot = obj;
        return;
      }

      if (!obj || obj.type !== 'image' || typeof obj.path !== 'string' || typeof obj.mime !== 'string') {
        throw new BackupHttpError(400, `Invalid image record on backup line ${idx + 1}`);
      }
      writeUniqueImage(obj.path, obj.mime, obj.data);
    };

    const appendNdjsonSlice = (slice, includesNewline) => {
      const activeCap =
        lineIndex === 0 ? effectiveLimits.maxSnapshotLineBytes : effectiveLimits.maxImageLineBytes;
      const projected = currentLineBytes + slice.length + (includesNewline ? 1 : 0);
      if (projected > activeCap) {
        const label = lineIndex === 0 ? 'database snapshot line' : `image line ${lineIndex + 1}`;
        throw new BackupHttpError(
          413,
          `Backup ${label} exceeds limit (${formatBytesCompact(activeCap)}).`
        );
      }
      if (slice.length > 0) {
        currentLineChunks.push(slice);
        currentLineBytes += slice.length;
      }
    };

    const feedNdjsonChunk = (chunk) => {
      if (totalBytes + chunk.length > effectiveLimits.maxBackupBytes) {
        throw new BackupHttpError(
          413,
          `Backup file exceeds the ${formatBytesCompact(effectiveLimits.maxBackupBytes)} (${effectiveLimits.maxBackupBytes} bytes) limit.`
        );
      }
      totalBytes += chunk.length;

      let offset = 0;
      while (offset < chunk.length) {
        const nlIdx = chunk.indexOf(0x0a, offset);
        if (nlIdx === -1) {
          appendNdjsonSlice(offset === 0 ? chunk : chunk.subarray(offset), false);
          break;
        }
        const slice = chunk.subarray(offset, nlIdx);
        appendNdjsonSlice(slice, true);
        const lineBuf =
          currentLineChunks.length === 1
            ? currentLineChunks[0]
            : Buffer.concat(currentLineChunks, currentLineBytes);
        currentLineChunks = [];
        currentLineBytes = 0;
        processNdjsonLine(lineBuf, lineIndex);
        lineIndex += 1;
        offset = nlIdx + 1;
      }
    };

    const feedLegacyChunk = (chunk) => {
      if (totalBytes + chunk.length > effectiveLimits.maxLegacyJsonBytes) {
        throw new BackupHttpError(
          413,
          `Legacy JSON backup exceeds the ${formatBytesCompact(effectiveLimits.maxLegacyJsonBytes)} limit.`
        );
      }
      totalBytes += chunk.length;
      legacyChunks.push(chunk);
    };

    const detectModeFromChunk = (chunk) => {
      let i = 0;
      // Strip optional UTF-8 BOM at very start
      if (
        totalBytes === 0 &&
        preModeBytes === 0 &&
        chunk.length >= 3 &&
        chunk[0] === 0xef &&
        chunk[1] === 0xbb &&
        chunk[2] === 0xbf
      ) {
        i = 3;
      }
      const scanLimit = Math.min(chunk.length, 4096);
      for (; i < scanLimit; i += 1) {
        const b = chunk[i];
        if (b === 0x20 || b === 0x09 || b === 0x0d) continue;
        if (b === 0x0a) {
          mode = sniffCompact.startsWith('{"format":"wtj-backup-ndjson"')
            ? 'v2-ndjson'
            : 'v1-legacy-json';
          return;
        }
        if (b >= 0x20 && b <= 0x7e) {
          sniffCompact += String.fromCharCode(b);
          if (sniffCompact.length >= 30) {
            mode = sniffCompact.startsWith('{"format":"wtj-backup-ndjson"')
              ? 'v2-ndjson'
              : 'v1-legacy-json';
            return;
          }
        } else {
          mode = 'v1-legacy-json';
          return;
        }
      }
    };

    let preModeChunks = [];
    let preModeBytes = 0;

    req.on('data', (chunk) => {
      if (settled) return;
      try {
        if (mode === null) {
          detectModeFromChunk(chunk);
          if (mode === null) {
            if (preModeBytes + chunk.length > 4096) {
              mode = 'v1-legacy-json';
            } else {
              preModeChunks.push(chunk);
              preModeBytes += chunk.length;
              return;
            }
          }
          const buffered = preModeChunks;
          preModeChunks = [];
          preModeBytes = 0;
          for (const c of buffered) {
            if (mode === 'v2-ndjson') feedNdjsonChunk(c);
            else feedLegacyChunk(c);
          }
          if (mode === 'v2-ndjson') feedNdjsonChunk(chunk);
          else feedLegacyChunk(chunk);
          return;
        }

        if (mode === 'v2-ndjson') {
          feedNdjsonChunk(chunk);
        } else {
          feedLegacyChunk(chunk);
        }
      } catch (err) {
        fail(err);
      }
    });

    req.on('error', (err) => {
      fail(new BackupHttpError(400, err?.message || 'Upload stream error'));
    });

    req.on('aborted', () => {
      if (!settled) {
        settled = true;
        cleanupArtifacts();
      }
    });

    req.on('end', () => {
      if (settled) return;
      try {
        if (mode === null) {
          mode = 'v1-legacy-json';
          const buffered = preModeChunks;
          preModeChunks = [];
          for (const c of buffered) feedLegacyChunk(c);
        }

        if (mode === 'v2-ndjson') {
          if (currentLineBytes > 0) {
            const lineBuf =
              currentLineChunks.length === 1
                ? currentLineChunks[0]
                : Buffer.concat(currentLineChunks, currentLineBytes);
            currentLineChunks = [];
            currentLineBytes = 0;
            processNdjsonLine(lineBuf, lineIndex);
            lineIndex += 1;
          }
          if (!snapshot) {
            throw new BackupHttpError(400, 'Invalid v2 backup: missing snapshot header');
          }
        } else {
          const rawText = Buffer.concat(legacyChunks, totalBytes).toString('utf8').replace(/^\uFEFF/, '');
          legacyChunks = [];
          if (!rawText.trim()) {
            throw new BackupHttpError(400, 'Empty backup file');
          }
          let data;
          try {
            data = JSON.parse(rawText);
          } catch {
            throw new BackupHttpError(400, 'Invalid backup JSON format');
          }
          if (!data || !data.portfolio_config || !Array.isArray(data.trades)) {
            throw new BackupHttpError(400, 'Invalid backup JSON format');
          }

          const embedded = data.embedded_images || {};
          for (const [relPath, dataUrl] of Object.entries(embedded)) {
            if (typeof relPath !== 'string' || !relPath.startsWith('/uploads/') || typeof dataUrl !== 'string') {
              continue;
            }
            const match = /^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/i.exec(dataUrl);
            if (!match) {
              throw new BackupHttpError(400, `Invalid embedded image data URL for ${relPath}`);
            }
            writeUniqueImage(relPath, match[1], match[2]);
          }
          snapshot = data;
        }

        const { previousChartFiles, newReferencedFiles } = insertRestoredSnapshot(
          database,
          runTx,
          snapshot,
          pathMap
        );

        settled = true;

        // Best-effort post-commit cleanup of superseded old chart files
        for (const oldName of previousChartFiles) {
          if (!newReferencedFiles.has(oldName)) {
            safeUnlink(path.join(uploadsDir, oldName));
          }
        }

        res.json({
          imported: true,
          trades: snapshot.trades.length,
          images: pathMap.size,
        });
      } catch (err) {
        fail(err);
      }
    });
  });

  router.get('/export-csv', (_req, res) => {
    const trades = database
      .prepare('SELECT * FROM trades ORDER BY entry_date DESC, id DESC')
      .all()
      .map(mapTradeRow);
    const headers = [
      'id', 'ticker', 'company_name', 'currency', 'fx_rate_to_base', 'sector', 'correlation_group', 'status', 'timeframe',
      'entry_date', 'entry_price', 'planned_entry_price', 'current_price', 'position_size_usd', 'shares', 'remaining_shares', 'fees_usd', 'fees_estimated', 'market_cap_m',
      'beta_1y', 'analyst_rating', 'rsi_14', 'dd_score', 'entry_line_type',
      'historical_respects_count', 'bounce_5pct_confirmed', 'below_vrvp_poc', 'vrvp_poc_price',
      'below_3ema', 'market_structure', 'tp_safe_price', 'tp_max_price', 'stop_loss_price',
      'exit_date', 'exit_price', 'realized_pnl_usd', 'realized_pnl_pct', 'r_multiple',
      'exit_reason', 'sold_too_early', 'reversed_after_exit', 'plan_followed', 'lessons_learned',
      'is_demo', 'is_paper', 'skip_reason', 'review_due_date', 'skip_verdict', 'skip_review_notes',
    ];

    const lines = [
      headers.join(','),
      ...trades.map((t) => headers.map((h) => csvEscape(t[h])).join(',')),
    ];

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="swing-trades-${new Date().toISOString().slice(0, 10)}.csv"`
    );
    res.send(lines.join('\r\n'));
  });

  router.post('/load-demo', (_req, res) => {
    seedDemoData(database, { replaceAll: false });
    res.json({ loaded: true });
  });

  router.post('/clear-demo', (_req, res) => {
    const result = clearDemoData(database);
    res.json({ cleared: true, ...result });
  });

  router.post('/reseed', (_req, res) => {
    seedDemoData(database, { replaceAll: true });
    res.json({ reseeded: true });
  });

  return router;
}

export default createBackupRouter();
