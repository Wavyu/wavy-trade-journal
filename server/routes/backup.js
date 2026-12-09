import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { db, mapTradeRow, runInTransaction, toSqlBool, TRADE_BOOL_FIELDS, UPLOADS_DIR } from '../db.js';
import { clearDemoData, seedDemoData } from '../seed.js';

const router = Router();

function csvEscape(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

router.get('/export', (_req, res) => {
  const portfolio_config = db.prepare('SELECT * FROM portfolio_config WHERE id = 1').get();
  const etf_holdings = db.prepare('SELECT * FROM etf_holdings ORDER BY id ASC').all();
  const trades = db.prepare('SELECT * FROM trades ORDER BY id ASC').all().map(mapTradeRow);
  const trade_executions = db.prepare('SELECT * FROM trade_executions ORDER BY id ASC').all();
  const monthly_notes = db.prepare('SELECT * FROM monthly_notes ORDER BY month_key ASC').all();

  const embedded_images = {};
  for (const t of trades) {
    for (const imgPath of [t.entry_chart_path, t.exit_chart_path]) {
      if (imgPath && typeof imgPath === 'string' && imgPath.startsWith('/uploads/')) {
        const filename = path.basename(imgPath);
        const abs = path.join(UPLOADS_DIR, filename);
        if (fs.existsSync(abs)) {
          const ext = path.extname(filename).slice(1).toLowerCase() || 'png';
          const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
          const b64 = fs.readFileSync(abs).toString('base64');
          embedded_images[imgPath] = `data:${mime};base64,${b64}`;
        }
      }
    }
  }

  const payload = {
    version: 1,
    exported_at: new Date().toISOString(),
    portfolio_config,
    etf_holdings,
    trades,
    trade_executions,
    monthly_notes,
    embedded_images,
  };

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="swing-journal-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.send(JSON.stringify(payload, null, 2));
});

router.post('/import', (req, res) => {
  const data = req.body || {};
  if (!data.portfolio_config || !Array.isArray(data.trades)) {
    return res.status(400).json({ error: 'Invalid backup JSON format' });
  }

  // Restore embedded images
  const embedded = data.embedded_images || {};
  for (const [relPath, dataUrl] of Object.entries(embedded)) {
    if (typeof relPath === 'string' && relPath.startsWith('/uploads/') && typeof dataUrl === 'string') {
      const match = /^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/.exec(dataUrl);
      if (match) {
        const filename = path.basename(relPath);
        fs.writeFileSync(path.join(UPLOADS_DIR, filename), Buffer.from(match[2], 'base64'));
      }
    }
  }

  runInTransaction(() => {
    db.exec('DELETE FROM monthly_notes; DELETE FROM trade_executions; DELETE FROM trades; DELETE FROM etf_holdings; DELETE FROM portfolio_config;');

    const cfg = data.portfolio_config;
    db.prepare(`
      INSERT INTO portfolio_config (
        id, total_capital, swing_target_pct, etf_target_pct, cash_target_pct, base_max_pos_pct, onboarding_completed, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      Number(cfg.total_capital ?? 10000),
      Number(cfg.swing_target_pct ?? 55),
      Number(cfg.etf_target_pct ?? 30),
      Number(cfg.cash_target_pct ?? 15),
      Number(cfg.base_max_pos_pct ?? 20),
      1,
      String(cfg.updated_at || new Date().toISOString())
    );

    const insertEtf = db.prepare(`
      INSERT INTO etf_holdings (id, ticker, name, shares, avg_cost, value_usd, notes, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const etf of data.etf_holdings || []) {
      insertEtf.run(
        Number(etf.id),
        String(etf.ticker),
        String(etf.name || etf.ticker),
        Number(etf.shares ?? 0),
        Number(etf.avg_cost ?? 0),
        Number(etf.value_usd ?? 0),
        String(etf.notes ?? ''),
        String(etf.updated_at || new Date().toISOString())
      );
    }

    const tradeCols = [
      'id', 'ticker', 'company_name', 'sector', 'correlation_group', 'status', 'timeframe',
      'entry_date', 'entry_price', 'current_price', 'position_size_usd', 'shares', 'remaining_shares',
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
      'entry_chart_path', 'exit_chart_path', 'is_demo', 'ibkr_source', 'ibkr_trade_ids', 'created_at', 'updated_at',
    ];

    const placeholders = tradeCols.map(() => '?').join(', ');
    const insertTrade = db.prepare(`INSERT INTO trades (${tradeCols.join(', ')}) VALUES (${placeholders})`);

    for (const t of data.trades) {
      const vals = tradeCols.map((col) => {
        if (TRADE_BOOL_FIELDS.includes(col)) return toSqlBool(t[col]);
        if (col === 'ibkr_trade_ids' && t[col] === undefined) return '';
        return t[col] === undefined ? null : t[col];
      });
      insertTrade.run(...vals);
    }

    const insertExec = db.prepare(`
      INSERT INTO trade_executions (
        id, trade_id, execution_type, execution_date, price, shares, pct_of_position, ema_level, realized_pnl_usd, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const ex of data.trade_executions || []) {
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
        String(ex.notes ?? ''),
        String(ex.created_at || new Date().toISOString())
      );
    }

    const insertNote = db.prepare(`
      INSERT INTO monthly_notes (month_key, content, updated_at)
      VALUES (?, ?, ?)
    `);
    for (const note of data.monthly_notes || []) {
      if (note && typeof note.month_key === 'string' && /^\d{4}-\d{2}$/.test(note.month_key)) {
        insertNote.run(
          note.month_key,
          String(note.content ?? ''),
          String(note.updated_at || new Date().toISOString())
        );
      }
    }
  });

  res.json({ imported: true, trades: data.trades.length });
});

router.get('/export-csv', (_req, res) => {
  const trades = db.prepare('SELECT * FROM trades ORDER BY entry_date DESC, id DESC').all().map(mapTradeRow);
  const headers = [
    'id', 'ticker', 'company_name', 'sector', 'correlation_group', 'status', 'timeframe',
    'entry_date', 'entry_price', 'current_price', 'position_size_usd', 'market_cap_m',
    'beta_1y', 'analyst_rating', 'rsi_14', 'dd_score', 'entry_line_type',
    'historical_respects_count', 'bounce_5pct_confirmed', 'below_vrvp_poc', 'vrvp_poc_price',
    'below_3ema', 'market_structure', 'tp_safe_price', 'tp_max_price', 'stop_loss_price',
    'exit_date', 'exit_price', 'realized_pnl_usd', 'realized_pnl_pct', 'r_multiple',
    'exit_reason', 'sold_too_early', 'reversed_after_exit', 'lessons_learned', 'is_demo',
  ];

  const lines = [
    headers.join(','),
    ...trades.map((t) => headers.map((h) => csvEscape(t[h])).join(',')),
  ];

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="swing-trades-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(lines.join('\r\n'));
});

router.post('/load-demo', (_req, res) => {
  seedDemoData(db, { replaceAll: false });
  res.json({ loaded: true });
});

router.post('/clear-demo', (_req, res) => {
  const result = clearDemoData(db);
  res.json({ cleared: true, ...result });
});

router.post('/reseed', (_req, res) => {
  seedDemoData(db, { replaceAll: true });
  res.json({ reseeded: true });
});

export default router;
