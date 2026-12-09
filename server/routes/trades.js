import { Router } from 'express';
import { db, mapTradeRow, runInTransaction, toSqlBool } from '../db.js';

const router = Router();

function getTradeWithExecutions(id) {
  const row = db.prepare('SELECT * FROM trades WHERE id = ?').get(id);
  if (!row) return null;
  const executions = db
    .prepare('SELECT * FROM trade_executions WHERE trade_id = ? ORDER BY execution_date ASC, id ASC')
    .all(id);
  return { ...mapTradeRow(row), executions };
}

function getAllTradesWithExecutions() {
  const rows = db.prepare('SELECT * FROM trades ORDER BY entry_date DESC, id DESC').all();
  const execs = db
    .prepare('SELECT * FROM trade_executions ORDER BY execution_date ASC, id ASC')
    .all();

  const execByTrade = new Map();
  for (const ex of execs) {
    if (!execByTrade.has(ex.trade_id)) execByTrade.set(ex.trade_id, []);
    execByTrade.get(ex.trade_id).push(ex);
  }

  return rows.map((r) => ({
    ...mapTradeRow(r),
    executions: execByTrade.get(r.id) || [],
  }));
}

function nullableNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

router.get('/', (_req, res) => {
  res.json(getAllTradesWithExecutions());
});

router.post('/', (req, res) => {
  const b = req.body || {};
  const ticker = String(b.ticker || '').trim().toUpperCase();
  const entryDate = String(b.entry_date || new Date().toISOString().slice(0, 10));
  const entryPrice = Number(b.entry_price);
  const positionSizeUsd = Number(b.position_size_usd);

  if (!ticker || !Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(positionSizeUsd) || positionSizeUsd <= 0) {
    return res.status(400).json({ error: 'Valid ticker, entry_price, and position_size_usd are required' });
  }

  const shares = positionSizeUsd / entryPrice;
  const currentPrice = Number.isFinite(Number(b.current_price)) && Number(b.current_price) > 0
    ? Number(b.current_price)
    : entryPrice;
  const stopLossPrice = Number.isFinite(Number(b.stop_loss_price)) && Number(b.stop_loss_price) > 0
    ? Number(b.stop_loss_price)
    : Number((entryPrice * 0.95).toFixed(4));

  const now = new Date().toISOString();

  const info = db.prepare(`
    INSERT INTO trades (
      ticker, company_name, sector, correlation_group, status, timeframe,
      entry_date, entry_price, current_price, position_size_usd, shares, remaining_shares,
      market_cap_m, beta_1y, analyst_rating, rsi_14, dd_score, fear_greed_index,
      entry_line_type, htf_bounce_confirmed, ltf_confluence, no_body_cross_confirmed,
      historical_respects_count, local_low_price, bounce_5pct_confirmed,
      l1_price, h1_price, l2_price, h2_price, l3_price,
      below_vrvp_poc, vrvp_poc_price, below_3ema, market_structure,
      volume_absorption, ssl_sweep, clear_low_vol_setup,
      tp_safe_price, tp_max_price, stop_loss_price, secondary_ltf_stop_price,
      ema10_under_2days, ema21_failed_close, ema50_hit_magnet,
      exit_date, exit_price, realized_pnl_usd, realized_pnl_pct, r_multiple,
      exit_reason, sold_too_early, reversed_after_exit,
      dd_notes, reddit_key_stats, team_checked, lessons_learned,
      entry_chart_path, exit_chart_path, is_demo, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, 'OPEN', ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?,
      NULL, NULL, 0, 0, 0,
      NULL, 0, 0,
      ?, ?, ?, ?,
      ?, ?, ?, ?, ?
    )
  `).run(
    ticker,
    String(b.company_name || '').trim(),
    String(b.sector || 'General').trim(),
    String(b.correlation_group || '').trim(),
    String(b.timeframe || '4H+1D'),
    entryDate,
    entryPrice,
    currentPrice,
    positionSizeUsd,
    shares,
    shares,
    Number(b.market_cap_m ?? 0),
    Number(b.beta_1y ?? 1.0),
    String(b.analyst_rating || 'Strong Buy'),
    Number(b.rsi_14 ?? 40),
    Number(b.dd_score ?? 6),
    nullableNum(b.fear_greed_index),
    String(b.entry_line_type || 'HTF_LTF_CONFLUENCE'),
    toSqlBool(b.htf_bounce_confirmed),
    toSqlBool(b.ltf_confluence),
    toSqlBool(b.no_body_cross_confirmed),
    Number(b.historical_respects_count ?? 0),
    nullableNum(b.local_low_price),
    toSqlBool(b.bounce_5pct_confirmed),
    nullableNum(b.l1_price),
    nullableNum(b.h1_price),
    nullableNum(b.l2_price),
    nullableNum(b.h2_price),
    nullableNum(b.l3_price),
    toSqlBool(b.below_vrvp_poc),
    nullableNum(b.vrvp_poc_price),
    toSqlBool(b.below_3ema),
    String(b.market_structure || 'BULLISH_ACCUM'),
    toSqlBool(b.volume_absorption),
    toSqlBool(b.ssl_sweep),
    toSqlBool(b.clear_low_vol_setup),
    nullableNum(b.tp_safe_price),
    nullableNum(b.tp_max_price),
    stopLossPrice,
    nullableNum(b.secondary_ltf_stop_price),
    toSqlBool(b.ema10_under_2days),
    toSqlBool(b.ema21_failed_close),
    toSqlBool(b.ema50_hit_magnet),
    String(b.dd_notes || ''),
    String(b.reddit_key_stats || ''),
    toSqlBool(b.team_checked),
    String(b.lessons_learned || ''),
    b.entry_chart_path ? String(b.entry_chart_path) : null,
    b.exit_chart_path ? String(b.exit_chart_path) : null,
    toSqlBool(b.is_demo),
    now,
    now
  );

  res.status(201).json(getTradeWithExecutions(Number(info.lastInsertRowid)));
});

router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM trades WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: 'Trade not found' });
  }

  const b = req.body || {};
  const now = new Date().toISOString();

  const nextEntryPrice = b.entry_price !== undefined ? Number(b.entry_price) : Number(existing.entry_price);
  const nextPositionSize = b.position_size_usd !== undefined ? Number(b.position_size_usd) : Number(existing.position_size_usd);
  let nextShares = Number(existing.shares);
  let nextRemaining = Number(existing.remaining_shares);

  // Recalculate shares if OPEN (no partial executions yet) and entry_price or position_size changed
  if (existing.status === 'OPEN' && (b.entry_price !== undefined || b.position_size_usd !== undefined)) {
    if (nextEntryPrice > 0 && nextPositionSize > 0) {
      nextShares = nextPositionSize / nextEntryPrice;
      nextRemaining = nextShares;
    }
  }

  db.prepare(`
    UPDATE trades SET
      ticker = ?, company_name = ?, sector = ?, correlation_group = ?, timeframe = ?,
      entry_date = ?, entry_price = ?, current_price = ?, position_size_usd = ?, shares = ?, remaining_shares = ?,
      market_cap_m = ?, beta_1y = ?, analyst_rating = ?, rsi_14 = ?, dd_score = ?, fear_greed_index = ?,
      entry_line_type = ?, htf_bounce_confirmed = ?, ltf_confluence = ?, no_body_cross_confirmed = ?,
      historical_respects_count = ?, local_low_price = ?, bounce_5pct_confirmed = ?,
      l1_price = ?, h1_price = ?, l2_price = ?, h2_price = ?, l3_price = ?,
      below_vrvp_poc = ?, vrvp_poc_price = ?, below_3ema = ?, market_structure = ?,
      volume_absorption = ?, ssl_sweep = ?, clear_low_vol_setup = ?,
      tp_safe_price = ?, tp_max_price = ?, stop_loss_price = ?, secondary_ltf_stop_price = ?,
      ema10_under_2days = ?, ema21_failed_close = ?, ema50_hit_magnet = ?,
      dd_notes = ?, reddit_key_stats = ?, team_checked = ?, lessons_learned = ?,
      sold_too_early = ?, reversed_after_exit = ?,
      entry_chart_path = ?, exit_chart_path = ?, is_demo = ?, updated_at = ?
    WHERE id = ?
  `).run(
    String(b.ticker ?? existing.ticker).trim().toUpperCase(),
    String(b.company_name ?? existing.company_name ?? '').trim(),
    String(b.sector ?? existing.sector).trim(),
    String(b.correlation_group ?? existing.correlation_group ?? '').trim(),
    String(b.timeframe ?? existing.timeframe),
    String(b.entry_date ?? existing.entry_date),
    nextEntryPrice,
    b.current_price !== undefined ? Number(b.current_price) : Number(existing.current_price),
    nextPositionSize,
    nextShares,
    nextRemaining,
    b.market_cap_m !== undefined ? Number(b.market_cap_m) : Number(existing.market_cap_m),
    b.beta_1y !== undefined ? Number(b.beta_1y) : Number(existing.beta_1y),
    String(b.analyst_rating ?? existing.analyst_rating),
    b.rsi_14 !== undefined ? Number(b.rsi_14) : Number(existing.rsi_14),
    b.dd_score !== undefined ? Number(b.dd_score) : Number(existing.dd_score),
    b.fear_greed_index !== undefined ? nullableNum(b.fear_greed_index) : existing.fear_greed_index,
    String(b.entry_line_type ?? existing.entry_line_type),
    toSqlBool(b.htf_bounce_confirmed !== undefined ? b.htf_bounce_confirmed : existing.htf_bounce_confirmed),
    toSqlBool(b.ltf_confluence !== undefined ? b.ltf_confluence : existing.ltf_confluence),
    toSqlBool(b.no_body_cross_confirmed !== undefined ? b.no_body_cross_confirmed : existing.no_body_cross_confirmed),
    b.historical_respects_count !== undefined ? Number(b.historical_respects_count) : Number(existing.historical_respects_count),
    b.local_low_price !== undefined ? nullableNum(b.local_low_price) : existing.local_low_price,
    toSqlBool(b.bounce_5pct_confirmed !== undefined ? b.bounce_5pct_confirmed : existing.bounce_5pct_confirmed),
    b.l1_price !== undefined ? nullableNum(b.l1_price) : existing.l1_price,
    b.h1_price !== undefined ? nullableNum(b.h1_price) : existing.h1_price,
    b.l2_price !== undefined ? nullableNum(b.l2_price) : existing.l2_price,
    b.h2_price !== undefined ? nullableNum(b.h2_price) : existing.h2_price,
    b.l3_price !== undefined ? nullableNum(b.l3_price) : existing.l3_price,
    toSqlBool(b.below_vrvp_poc !== undefined ? b.below_vrvp_poc : existing.below_vrvp_poc),
    b.vrvp_poc_price !== undefined ? nullableNum(b.vrvp_poc_price) : existing.vrvp_poc_price,
    toSqlBool(b.below_3ema !== undefined ? b.below_3ema : existing.below_3ema),
    String(b.market_structure ?? existing.market_structure),
    toSqlBool(b.volume_absorption !== undefined ? b.volume_absorption : existing.volume_absorption),
    toSqlBool(b.ssl_sweep !== undefined ? b.ssl_sweep : existing.ssl_sweep),
    toSqlBool(b.clear_low_vol_setup !== undefined ? b.clear_low_vol_setup : existing.clear_low_vol_setup),
    b.tp_safe_price !== undefined ? nullableNum(b.tp_safe_price) : existing.tp_safe_price,
    b.tp_max_price !== undefined ? nullableNum(b.tp_max_price) : existing.tp_max_price,
    b.stop_loss_price !== undefined ? Number(b.stop_loss_price) : Number(existing.stop_loss_price),
    b.secondary_ltf_stop_price !== undefined ? nullableNum(b.secondary_ltf_stop_price) : existing.secondary_ltf_stop_price,
    toSqlBool(b.ema10_under_2days !== undefined ? b.ema10_under_2days : existing.ema10_under_2days),
    toSqlBool(b.ema21_failed_close !== undefined ? b.ema21_failed_close : existing.ema21_failed_close),
    toSqlBool(b.ema50_hit_magnet !== undefined ? b.ema50_hit_magnet : existing.ema50_hit_magnet),
    String(b.dd_notes ?? existing.dd_notes ?? ''),
    String(b.reddit_key_stats ?? existing.reddit_key_stats ?? ''),
    toSqlBool(b.team_checked !== undefined ? b.team_checked : existing.team_checked),
    String(b.lessons_learned ?? existing.lessons_learned ?? ''),
    toSqlBool(b.sold_too_early !== undefined ? b.sold_too_early : existing.sold_too_early),
    toSqlBool(b.reversed_after_exit !== undefined ? b.reversed_after_exit : existing.reversed_after_exit),
    b.entry_chart_path !== undefined ? (b.entry_chart_path ? String(b.entry_chart_path) : null) : existing.entry_chart_path,
    b.exit_chart_path !== undefined ? (b.exit_chart_path ? String(b.exit_chart_path) : null) : existing.exit_chart_path,
    toSqlBool(b.is_demo !== undefined ? b.is_demo : existing.is_demo),
    now,
    id
  );

  res.json(getTradeWithExecutions(id));
});

router.post('/:id/partial-exit', (req, res) => {
  const id = Number(req.params.id);
  const trade = db.prepare('SELECT * FROM trades WHERE id = ?').get(id);
  if (!trade) {
    return res.status(404).json({ error: 'Trade not found' });
  }
  if (trade.status === 'CLOSED' || Number(trade.remaining_shares) <= 0) {
    return res.status(400).json({ error: 'Trade is already closed' });
  }

  const {
    execution_date = new Date().toISOString().slice(0, 10),
    price,
    pct_of_remaining = 50,
    notes = '',
  } = req.body || {};

  const exitPrice = Number(price);
  const pct = Number(pct_of_remaining);
  if (!Number.isFinite(exitPrice) || exitPrice <= 0) {
    return res.status(400).json({ error: 'Valid partial exit price is required' });
  }
  if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
    return res.status(400).json({ error: 'pct_of_remaining must be between 1 and 100' });
  }

  const remaining = Number(trade.remaining_shares);
  const sharesSold = remaining * (pct / 100);
  const nextRemaining = Math.max(0, remaining - sharesSold);
  const partialPnl = Number(((exitPrice - Number(trade.entry_price)) * sharesSold).toFixed(2));
  const totalRealized = Number((Number(trade.realized_pnl_usd) + partialPnl).toFixed(2));
  const now = new Date().toISOString();

  runInTransaction(() => {
    db.prepare(`
      INSERT INTO trade_executions (
        trade_id, execution_type, execution_date, price, shares, pct_of_position, ema_level, realized_pnl_usd, notes, created_at
      ) VALUES (?, 'PARTIAL_EXIT', ?, ?, ?, ?, NULL, ?, ?, ?)
    `).run(id, String(execution_date), exitPrice, sharesSold, pct, partialPnl, String(notes || ''), now);

    if (nextRemaining <= 0.000001) {
      const totalPct = Number(trade.position_size_usd) > 0
        ? Number(((totalRealized / Number(trade.position_size_usd)) * 100).toFixed(2))
        : 0;
      const riskUsd = Math.max(
        Number(trade.position_size_usd) * 0.01,
        Math.abs(Number(trade.entry_price) - Number(trade.stop_loss_price)) * Number(trade.shares)
      );
      const rMultiple = Number((totalRealized / riskUsd).toFixed(2));

      db.prepare(`
        UPDATE trades
        SET status = 'CLOSED', remaining_shares = 0, current_price = ?, exit_date = ?, exit_price = ?,
            realized_pnl_usd = ?, realized_pnl_pct = ?, r_multiple = ?, exit_reason = 'TP Safe 50%', updated_at = ?
        WHERE id = ?
      `).run(exitPrice, String(execution_date), exitPrice, totalRealized, totalPct, rMultiple, now, id);
    } else {
      db.prepare(`
        UPDATE trades
        SET status = 'PARTIAL', remaining_shares = ?, current_price = ?, realized_pnl_usd = ?, updated_at = ?
        WHERE id = ?
      `).run(nextRemaining, exitPrice, totalRealized, now, id);
    }
  });

  res.json(getTradeWithExecutions(id));
});

router.post('/:id/buyback', (req, res) => {
  const id = Number(req.params.id);
  const trade = db.prepare('SELECT * FROM trades WHERE id = ?').get(id);
  if (!trade) {
    return res.status(404).json({ error: 'Trade not found' });
  }
  if (trade.status === 'CLOSED') {
    return res.status(400).json({ error: 'Cannot add EMA buyback to a closed trade' });
  }

  const {
    execution_date = new Date().toISOString().slice(0, 10),
    price,
    amount_usd,
    ema_level = '21 EMA',
    notes = '',
  } = req.body || {};

  const buyPrice = Number(price);
  const addUsd = Number(amount_usd);
  if (!Number.isFinite(buyPrice) || buyPrice <= 0 || !Number.isFinite(addUsd) || addUsd <= 0) {
    return res.status(400).json({ error: 'Valid buyback price and amount_usd are required' });
  }

  const addedShares = addUsd / buyPrice;
  const oldRemaining = Number(trade.remaining_shares);
  const newRemaining = oldRemaining + addedShares;
  const blendedEntry = (oldRemaining * Number(trade.entry_price) + addUsd) / newRemaining;
  const newTotalShares = Number(trade.shares) + addedShares;
  const newPositionSizeUsd = Number(trade.position_size_usd) + addUsd;
  const now = new Date().toISOString();

  runInTransaction(() => {
    db.prepare(`
      INSERT INTO trade_executions (
        trade_id, execution_type, execution_date, price, shares, pct_of_position, ema_level, realized_pnl_usd, notes, created_at
      ) VALUES (?, 'EMA_BUYBACK', ?, ?, ?, NULL, ?, 0, ?, ?)
    `).run(id, String(execution_date), buyPrice, addedShares, String(ema_level), String(notes || ''), now);

    db.prepare(`
      UPDATE trades
      SET entry_price = ?, current_price = ?, shares = ?, remaining_shares = ?, position_size_usd = ?, updated_at = ?
      WHERE id = ?
    `).run(Number(blendedEntry.toFixed(4)), buyPrice, newTotalShares, newRemaining, Number(newPositionSizeUsd.toFixed(2)), now, id);
  });

  res.json(getTradeWithExecutions(id));
});

router.post('/:id/close', (req, res) => {
  const id = Number(req.params.id);
  const trade = db.prepare('SELECT * FROM trades WHERE id = ?').get(id);
  if (!trade) {
    return res.status(404).json({ error: 'Trade not found' });
  }
  if (trade.status === 'CLOSED') {
    return res.status(400).json({ error: 'Trade is already closed' });
  }

  const {
    exit_date = new Date().toISOString().slice(0, 10),
    exit_price,
    exit_reason = 'Reversal Warning Sign',
    sold_too_early = false,
    reversed_after_exit = false,
    lessons_learned = '',
    exit_chart_path,
  } = req.body || {};

  const finalExitPrice = Number(exit_price);
  if (!Number.isFinite(finalExitPrice) || finalExitPrice <= 0) {
    return res.status(400).json({ error: 'Valid exit_price is required' });
  }

  const remaining = Number(trade.remaining_shares);
  const finalLegPnl = (finalExitPrice - Number(trade.entry_price)) * remaining;
  const totalRealizedPnl = Number((Number(trade.realized_pnl_usd) + finalLegPnl).toFixed(2));
  const totalCapitalAllocated = Number(trade.position_size_usd);
  const realizedPct = totalCapitalAllocated > 0
    ? Number(((totalRealizedPnl / totalCapitalAllocated) * 100).toFixed(2))
    : 0;

  const plannedRiskUsd = Math.max(
    totalCapitalAllocated * 0.01,
    Math.abs(Number(trade.entry_price) - Number(trade.stop_loss_price)) * Number(trade.shares)
  );
  const rMultiple = Number((totalRealizedPnl / plannedRiskUsd).toFixed(2));
  const now = new Date().toISOString();

  db.prepare(`
    UPDATE trades SET
      status = 'CLOSED',
      remaining_shares = 0,
      current_price = ?,
      exit_date = ?,
      exit_price = ?,
      realized_pnl_usd = ?,
      realized_pnl_pct = ?,
      r_multiple = ?,
      exit_reason = ?,
      sold_too_early = ?,
      reversed_after_exit = ?,
      lessons_learned = ?,
      exit_chart_path = ?,
      updated_at = ?
    WHERE id = ?
  `).run(
    finalExitPrice,
    String(exit_date),
    finalExitPrice,
    totalRealizedPnl,
    realizedPct,
    rMultiple,
    String(exit_reason),
    toSqlBool(sold_too_early),
    toSqlBool(reversed_after_exit),
    String(lessons_learned || trade.lessons_learned || ''),
    exit_chart_path !== undefined ? (exit_chart_path ? String(exit_chart_path) : null) : trade.exit_chart_path,
    now,
    id
  );

  res.json(getTradeWithExecutions(id));
});

router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  const info = db.prepare('DELETE FROM trades WHERE id = ?').run(id);
  if (info.changes === 0) {
    return res.status(404).json({ error: 'Trade not found' });
  }
  res.json({ deleted: true, id });
});

export default router;
