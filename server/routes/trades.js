import { Router } from 'express';
import { db, mapTradeRow, runInTransaction, toSqlBool } from '../db.js';
import { normalizeCurrency } from '../services/marketData.js';

const router = Router();

function getPortfolioBaseCurrency() {
  const row = db.prepare('SELECT base_currency FROM portfolio_config WHERE id = 1').get();
  return normalizeCurrency(row?.base_currency, 'USD');
}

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

function finiteNum(v, fallback) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeIsoDate(raw) {
  const trimmed = String(raw || '').trim();
  if (trimmed) return trimmed;
  return new Date().toISOString().slice(0, 10);
}

export function addTradingDaysIso(isoDate, tradingDays = 10) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!match) return null;
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(dt.getTime())) return null;
  let remaining = Math.max(0, Math.round(Number(tradingDays) || 0));
  while (remaining > 0) {
    dt.setUTCDate(dt.getUTCDate() + 1);
    const day = dt.getUTCDay();
    if (day !== 0 && day !== 6) remaining -= 1;
  }
  return dt.toISOString().slice(0, 10);
}

function normalizePlanFollowed(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (raw === true || raw === 1 || raw === '1' || raw === 'true') return 1;
  if (raw === false || raw === 0 || raw === '0' || raw === 'false') return 0;
  return null;
}

function normalizeSkipVerdict(raw) {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null };
  const clean = String(raw).trim().toUpperCase();
  if (clean === 'GOOD_PASS' || clean === 'MISSED_OPPORTUNITY') {
    return { ok: true, value: clean };
  }
  return { ok: false, value: null };
}

function normalizeOptionalIsoDate(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return { ok: true, value: null };
  const trimmed = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return { ok: true, value: trimmed };
  return { ok: false, value: null };
}

export function calcPlannedRiskUsd(entryPrice, stopLossPrice, positionSizeUsd) {
  const entry = Number(entryPrice);
  const stop = Number(stopLossPrice);
  const size = Number(positionSizeUsd);
  const floor = Math.max(1, Number.isFinite(size) && size > 0 ? size * 0.01 : 1);
  if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(size) || size <= 0) {
    return floor;
  }
  const rawRisk =
    Number.isFinite(stop) && stop > 0 && entry > stop
      ? ((entry - stop) / entry) * size
      : 0;
  return Math.max(floor, rawRisk);
}

router.get('/', (_req, res) => {
  res.json(getAllTradesWithExecutions());
});

router.post('/', (req, res) => {
  const b = req.body || {};
  const ticker = String(b.ticker || '').trim().toUpperCase();
  const entryDate = normalizeIsoDate(b.entry_date);
  const entryPrice = Number(b.entry_price);
  const positionSizeUsd = Number(b.position_size_usd);

  if (!ticker || !Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(positionSizeUsd) || positionSizeUsd <= 0) {
    return res.status(400).json({ error: 'Valid ticker, entry_price, and position_size_usd are required' });
  }

  const rawFees = b.fees_usd === undefined || b.fees_usd === null || b.fees_usd === '' ? 0 : Number(b.fees_usd);
  if (!Number.isFinite(rawFees) || rawFees < 0) {
    return res.status(400).json({ error: 'fees_usd must be a non-negative number' });
  }
  const feesUsd = Number(rawFees.toFixed(2));
  const feesEstimated = feesUsd > 0 ? toSqlBool(b.fees_estimated) : 0;
  const rawPlanned = nullableNum(b.planned_entry_price);
  if (b.planned_entry_price !== undefined && b.planned_entry_price !== null && b.planned_entry_price !== '' && (rawPlanned === null || rawPlanned <= 0)) {
    return res.status(400).json({ error: 'planned_entry_price must be a positive number' });
  }
  const plannedEntryPrice = rawPlanned !== null && rawPlanned > 0 ? rawPlanned : null;

  const baseCurrency = getPortfolioBaseCurrency();
  const tradeCurrency = normalizeCurrency(b.currency, baseCurrency);
  const rawFx = Number(b.fx_rate_to_base);
  const fxRateToBase =
    tradeCurrency === baseCurrency ? 1 : Number.isFinite(rawFx) && rawFx > 0 ? rawFx : 1;

  const shares = positionSizeUsd / entryPrice;
  const currentPrice = Number.isFinite(Number(b.current_price)) && Number(b.current_price) > 0
    ? Number(b.current_price)
    : entryPrice;
  const stopLossPrice = Number.isFinite(Number(b.stop_loss_price)) && Number(b.stop_loss_price) > 0
    ? Number(b.stop_loss_price)
    : Number((entryPrice * 0.95).toFixed(4));

  const isPaper = toSqlBool(b.is_paper);
  const planFollowed = normalizePlanFollowed(b.plan_followed);
  const skipReason = String(b.skip_reason || '').trim();
  const verdictCheck = normalizeSkipVerdict(b.skip_verdict);
  if (!verdictCheck.ok) {
    return res.status(400).json({ error: 'skip_verdict must be GOOD_PASS, MISSED_OPPORTUNITY, or null' });
  }
  const dueDateCheck = normalizeOptionalIsoDate(b.review_due_date);
  if (!dueDateCheck.ok) {
    return res.status(400).json({ error: 'review_due_date must be YYYY-MM-DD' });
  }
  const reviewDueDate =
    dueDateCheck.value !== null
      ? dueDateCheck.value
      : isPaper
      ? addTradingDaysIso(entryDate, 10)
      : null;
  const skipReviewNotes = String(b.skip_review_notes || '').trim();

  const now = new Date().toISOString();

  const info = db.prepare(`
    INSERT INTO trades (
      ticker, company_name, currency, fx_rate_to_base, sector, correlation_group, status, timeframe,
      entry_date, entry_price, planned_entry_price, current_price, position_size_usd, fees_usd, fees_estimated, shares, remaining_shares,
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
      entry_chart_path, exit_chart_path, is_demo, is_paper, plan_followed,
      skip_reason, review_due_date, skip_verdict, skip_review_notes, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, 'OPEN', ?,
      ?, ?, ?, ?, ?, ?, ?, ?, ?,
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
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?
    )
  `).run(
    ticker,
    String(b.company_name || '').trim(),
    tradeCurrency,
    fxRateToBase,
    String(b.sector || 'General').trim(),
    String(b.correlation_group || '').trim(),
    String(b.timeframe || '4H+1D'),
    entryDate,
    entryPrice,
    plannedEntryPrice,
    currentPrice,
    positionSizeUsd,
    feesUsd,
    feesEstimated,
    shares,
    shares,
    finiteNum(b.market_cap_m, 0),
    finiteNum(b.beta_1y, 1.0),
    String(b.analyst_rating || 'Strong Buy'),
    finiteNum(b.rsi_14, 40),
    Math.max(1, Math.min(10, Math.round(finiteNum(b.dd_score, 6)))),
    nullableNum(b.fear_greed_index),
    String(b.entry_line_type || 'HTF_LTF_CONFLUENCE'),
    toSqlBool(b.htf_bounce_confirmed),
    toSqlBool(b.ltf_confluence),
    toSqlBool(b.no_body_cross_confirmed),
    Math.max(0, Math.round(finiteNum(b.historical_respects_count, 0))),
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
    isPaper,
    planFollowed,
    skipReason,
    reviewDueDate,
    verdictCheck.value,
    skipReviewNotes,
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

  const nextTicker = b.ticker !== undefined ? String(b.ticker).trim().toUpperCase() : String(existing.ticker).trim().toUpperCase();
  if (!nextTicker) {
    return res.status(400).json({ error: 'Ticker symbol cannot be empty' });
  }

  const nextEntryPrice = b.entry_price !== undefined ? Number(b.entry_price) : Number(existing.entry_price);
  const nextPositionSize = b.position_size_usd !== undefined ? Number(b.position_size_usd) : Number(existing.position_size_usd);
  const nextCurrentPrice = b.current_price !== undefined ? Number(b.current_price) : Number(existing.current_price);
  const nextStopLossPrice = b.stop_loss_price !== undefined ? Number(b.stop_loss_price) : Number(existing.stop_loss_price);

  if (!Number.isFinite(nextEntryPrice) || nextEntryPrice <= 0) {
    return res.status(400).json({ error: 'entry_price must be a positive number' });
  }
  if (!Number.isFinite(nextPositionSize) || nextPositionSize <= 0) {
    return res.status(400).json({ error: 'position_size_usd must be a positive number' });
  }
  if (!Number.isFinite(nextCurrentPrice) || nextCurrentPrice <= 0) {
    return res.status(400).json({ error: 'current_price must be a positive number' });
  }
  if (!Number.isFinite(nextStopLossPrice) || nextStopLossPrice < 0) {
    return res.status(400).json({ error: 'stop_loss_price must be a non-negative number' });
  }

  const nextFeesUsdRaw =
    b.fees_usd !== undefined && b.fees_usd !== null && b.fees_usd !== ''
      ? Number(b.fees_usd)
      : Number(existing.fees_usd ?? 0);
  if (!Number.isFinite(nextFeesUsdRaw) || nextFeesUsdRaw < 0) {
    return res.status(400).json({ error: 'fees_usd must be a non-negative number' });
  }
  const nextFeesUsd = Number(nextFeesUsdRaw.toFixed(2));
  const nextFeesEstimated =
    b.fees_estimated !== undefined
      ? (nextFeesUsd > 0 ? toSqlBool(b.fees_estimated) : 0)
      : b.fees_usd !== undefined && Math.abs(nextFeesUsd - Number(existing.fees_usd ?? 0)) > 1e-6
      ? 0
      : Number(existing.fees_estimated ?? 0);

  let nextPlannedEntryPrice = existing.planned_entry_price ?? null;
  if (b.planned_entry_price !== undefined) {
    if (b.planned_entry_price === null || b.planned_entry_price === '') {
      nextPlannedEntryPrice = null;
    } else {
      const parsedPlanned = Number(b.planned_entry_price);
      if (!Number.isFinite(parsedPlanned) || parsedPlanned <= 0) {
        return res.status(400).json({ error: 'planned_entry_price must be a positive number' });
      }
      nextPlannedEntryPrice = parsedPlanned;
    }
  }

  const execCountRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM trade_executions WHERE trade_id = ?')
    .get(id);
  const hasExecutions = Number(execCountRow?.cnt || 0) > 0;
  const entryChanged = Math.abs(nextEntryPrice - Number(existing.entry_price)) > 1e-6;
  const sizeChanged = Math.abs(nextPositionSize - Number(existing.position_size_usd)) > 1e-6;
  const sharesLocked =
    existing.status !== 'OPEN' ||
    hasExecutions ||
    Math.abs(Number(existing.shares) - Number(existing.remaining_shares)) > 1e-6;

  if (sharesLocked && (entryChanged || sizeChanged)) {
    return res.status(400).json({
      error: 'Cannot modify entry price or position size after partial exits, buybacks, or closing.',
    });
  }

  let nextShares = Number(existing.shares);
  let nextRemaining = Number(existing.remaining_shares);

  // Recalculate shares only for clean OPEN trades when entry_price or position_size_usd actually changed
  if (!sharesLocked && (entryChanged || sizeChanged)) {
    nextShares = nextPositionSize / nextEntryPrice;
    nextRemaining = nextShares;
  }

  let nextRMultiple = Number(existing.r_multiple);
  if (existing.status === 'CLOSED' && Math.abs(nextStopLossPrice - Number(existing.stop_loss_price)) > 1e-6) {
    const plannedRiskUsd = calcPlannedRiskUsd(nextEntryPrice, nextStopLossPrice, nextPositionSize);
    nextRMultiple = Number((Number(existing.realized_pnl_usd) / plannedRiskUsd).toFixed(2));
  }

  const baseCurrency = getPortfolioBaseCurrency();
  const nextCurrency =
    b.currency !== undefined
      ? normalizeCurrency(b.currency, baseCurrency)
      : normalizeCurrency(existing.currency, baseCurrency);
  const rawNextFx = b.fx_rate_to_base !== undefined ? Number(b.fx_rate_to_base) : Number(existing.fx_rate_to_base);
  const nextFxRateToBase =
    nextCurrency === baseCurrency ? 1 : Number.isFinite(rawNextFx) && rawNextFx > 0 ? rawNextFx : 1;

  const nextEntryDate = b.entry_date !== undefined ? normalizeIsoDate(b.entry_date) : String(existing.entry_date);
  const nextIsPaper = b.is_paper !== undefined ? toSqlBool(b.is_paper) : Number(existing.is_paper ? 1 : 0);
  if (nextIsPaper && existing.ibkr_source) {
    return res.status(400).json({ error: 'Cannot mark an IBKR-synced real trade as a paper trade' });
  }
  const nextPlanFollowed =
    b.plan_followed !== undefined ? normalizePlanFollowed(b.plan_followed) : existing.plan_followed ?? null;
  const nextSkipReason =
    b.skip_reason !== undefined ? String(b.skip_reason || '').trim() : String(existing.skip_reason ?? '');

  let nextReviewDueDate = existing.review_due_date ?? null;
  if (b.review_due_date !== undefined) {
    const dueCheck = normalizeOptionalIsoDate(b.review_due_date);
    if (!dueCheck.ok) {
      return res.status(400).json({ error: 'review_due_date must be YYYY-MM-DD' });
    }
    nextReviewDueDate = dueCheck.value;
  } else if (nextIsPaper && !nextReviewDueDate) {
    nextReviewDueDate = addTradingDaysIso(nextEntryDate, 10);
  } else if (!nextIsPaper && b.is_paper !== undefined) {
    nextReviewDueDate = null;
  }

  let nextSkipVerdict = existing.skip_verdict ?? null;
  if (b.skip_verdict !== undefined) {
    const verdictCheck = normalizeSkipVerdict(b.skip_verdict);
    if (!verdictCheck.ok) {
      return res.status(400).json({ error: 'skip_verdict must be GOOD_PASS, MISSED_OPPORTUNITY, or null' });
    }
    nextSkipVerdict = verdictCheck.value;
  }
  const nextSkipReviewNotes =
    b.skip_review_notes !== undefined
      ? String(b.skip_review_notes || '').trim()
      : String(existing.skip_review_notes ?? '');

  db.prepare(`
    UPDATE trades SET
      ticker = ?, company_name = ?, currency = ?, fx_rate_to_base = ?, sector = ?, correlation_group = ?, timeframe = ?,
      entry_date = ?, entry_price = ?, planned_entry_price = ?, current_price = ?, position_size_usd = ?, fees_usd = ?, fees_estimated = ?, shares = ?, remaining_shares = ?,
      market_cap_m = ?, beta_1y = ?, analyst_rating = ?, rsi_14 = ?, dd_score = ?, fear_greed_index = ?,
      entry_line_type = ?, htf_bounce_confirmed = ?, ltf_confluence = ?, no_body_cross_confirmed = ?,
      historical_respects_count = ?, local_low_price = ?, bounce_5pct_confirmed = ?,
      l1_price = ?, h1_price = ?, l2_price = ?, h2_price = ?, l3_price = ?,
      below_vrvp_poc = ?, vrvp_poc_price = ?, below_3ema = ?, market_structure = ?,
      volume_absorption = ?, ssl_sweep = ?, clear_low_vol_setup = ?,
      tp_safe_price = ?, tp_max_price = ?, stop_loss_price = ?, secondary_ltf_stop_price = ?,
      ema10_under_2days = ?, ema21_failed_close = ?, ema50_hit_magnet = ?,
      r_multiple = ?,
      dd_notes = ?, reddit_key_stats = ?, team_checked = ?, lessons_learned = ?,
      sold_too_early = ?, reversed_after_exit = ?,
      entry_chart_path = ?, exit_chart_path = ?, is_demo = ?, is_paper = ?, plan_followed = ?,
      skip_reason = ?, review_due_date = ?, skip_verdict = ?, skip_review_notes = ?, updated_at = ?
    WHERE id = ?
  `).run(
    nextTicker,
    String(b.company_name ?? existing.company_name ?? '').trim(),
    nextCurrency,
    nextFxRateToBase,
    String(b.sector ?? existing.sector ?? '').trim(),
    String(b.correlation_group ?? existing.correlation_group ?? '').trim(),
    String(b.timeframe ?? existing.timeframe),
    nextEntryDate,
    nextEntryPrice,
    nextPlannedEntryPrice,
    nextCurrentPrice,
    nextPositionSize,
    nextFeesUsd,
    nextFeesEstimated,
    nextShares,
    nextRemaining,
    b.market_cap_m !== undefined ? finiteNum(b.market_cap_m, Number(existing.market_cap_m)) : Number(existing.market_cap_m),
    b.beta_1y !== undefined ? finiteNum(b.beta_1y, Number(existing.beta_1y)) : Number(existing.beta_1y),
    String(b.analyst_rating ?? existing.analyst_rating),
    b.rsi_14 !== undefined ? finiteNum(b.rsi_14, Number(existing.rsi_14)) : Number(existing.rsi_14),
    b.dd_score !== undefined ? Math.max(1, Math.min(10, Math.round(finiteNum(b.dd_score, Number(existing.dd_score))))) : Number(existing.dd_score),
    b.fear_greed_index !== undefined ? nullableNum(b.fear_greed_index) : existing.fear_greed_index,
    String(b.entry_line_type ?? existing.entry_line_type),
    toSqlBool(b.htf_bounce_confirmed !== undefined ? b.htf_bounce_confirmed : existing.htf_bounce_confirmed),
    toSqlBool(b.ltf_confluence !== undefined ? b.ltf_confluence : existing.ltf_confluence),
    toSqlBool(b.no_body_cross_confirmed !== undefined ? b.no_body_cross_confirmed : existing.no_body_cross_confirmed),
    b.historical_respects_count !== undefined
      ? Math.max(0, Math.round(finiteNum(b.historical_respects_count, Number(existing.historical_respects_count))))
      : Number(existing.historical_respects_count),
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
    nextStopLossPrice,
    b.secondary_ltf_stop_price !== undefined ? nullableNum(b.secondary_ltf_stop_price) : existing.secondary_ltf_stop_price,
    toSqlBool(b.ema10_under_2days !== undefined ? b.ema10_under_2days : existing.ema10_under_2days),
    toSqlBool(b.ema21_failed_close !== undefined ? b.ema21_failed_close : existing.ema21_failed_close),
    toSqlBool(b.ema50_hit_magnet !== undefined ? b.ema50_hit_magnet : existing.ema50_hit_magnet),
    nextRMultiple,
    String(b.dd_notes ?? existing.dd_notes ?? ''),
    String(b.reddit_key_stats ?? existing.reddit_key_stats ?? ''),
    toSqlBool(b.team_checked !== undefined ? b.team_checked : existing.team_checked),
    String(b.lessons_learned ?? existing.lessons_learned ?? ''),
    toSqlBool(b.sold_too_early !== undefined ? b.sold_too_early : existing.sold_too_early),
    toSqlBool(b.reversed_after_exit !== undefined ? b.reversed_after_exit : existing.reversed_after_exit),
    b.entry_chart_path !== undefined ? (b.entry_chart_path ? String(b.entry_chart_path) : null) : existing.entry_chart_path,
    b.exit_chart_path !== undefined ? (b.exit_chart_path ? String(b.exit_chart_path) : null) : existing.exit_chart_path,
    toSqlBool(b.is_demo !== undefined ? b.is_demo : existing.is_demo),
    nextIsPaper,
    nextPlanFollowed,
    nextSkipReason,
    nextReviewDueDate,
    nextSkipVerdict,
    nextSkipReviewNotes,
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
    execution_date,
    price,
    pct_of_remaining = 50,
    exit_reason,
    fees_usd = 0,
    fees_estimated,
    notes = '',
  } = req.body || {};

  const cleanDate = normalizeIsoDate(execution_date);
  const exitPrice = Number(price);
  const pct = Number(pct_of_remaining);
  const execFeeRaw = fees_usd === undefined || fees_usd === null || fees_usd === '' ? 0 : Number(fees_usd);
  if (!Number.isFinite(exitPrice) || exitPrice <= 0) {
    return res.status(400).json({ error: 'Valid partial exit price is required' });
  }
  if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
    return res.status(400).json({ error: 'pct_of_remaining must be between 1 and 100' });
  }
  if (!Number.isFinite(execFeeRaw) || execFeeRaw < 0) {
    return res.status(400).json({ error: 'fees_usd must be a non-negative number' });
  }
  const execFee = Number(execFeeRaw.toFixed(2));

  const remaining = Number(trade.remaining_shares);
  const sharesSold = remaining * (pct / 100);
  const nextRemaining = Math.max(0, remaining - sharesSold);
  const partialPnl = Number(((exitPrice - Number(trade.entry_price)) * sharesSold).toFixed(2));
  const totalRealized = Number((Number(trade.realized_pnl_usd) + partialPnl).toFixed(2));
  const totalFees = Number((Number(trade.fees_usd || 0) + execFee).toFixed(2));
  const nextFeesEstimated =
    fees_estimated === false && execFee > 0 && !trade.fees_estimated
      ? 0
      : fees_estimated === true && execFee > 0
      ? 1
      : Number(trade.fees_estimated ? 1 : 0);
  const now = new Date().toISOString();

  runInTransaction(() => {
    db.prepare(`
      INSERT INTO trade_executions (
        trade_id, execution_type, execution_date, price, shares, pct_of_position, ema_level, realized_pnl_usd, fees_usd, notes, created_at
      ) VALUES (?, 'PARTIAL_EXIT', ?, ?, ?, ?, NULL, ?, ?, ?, ?)
    `).run(id, cleanDate, exitPrice, sharesSold, pct, partialPnl, execFee, String(notes || ''), now);

    if (nextRemaining <= 0.000001) {
      const totalPct = Number(trade.position_size_usd) > 0
        ? Number(((totalRealized / Number(trade.position_size_usd)) * 100).toFixed(2))
        : 0;
      const riskUsd = calcPlannedRiskUsd(trade.entry_price, trade.stop_loss_price, trade.position_size_usd);
      const rMultiple = Number((totalRealized / riskUsd).toFixed(2));
      const closeReason = String(exit_reason || 'Manual/Sentiment');

      db.prepare(`
        UPDATE trades
        SET status = 'CLOSED', remaining_shares = 0, current_price = ?, exit_date = ?, exit_price = ?,
            realized_pnl_usd = ?, realized_pnl_pct = ?, r_multiple = ?, fees_usd = ?, fees_estimated = ?, exit_reason = ?, updated_at = ?
        WHERE id = ?
      `).run(exitPrice, cleanDate, exitPrice, totalRealized, totalPct, rMultiple, totalFees, nextFeesEstimated, closeReason, now, id);
    } else {
      db.prepare(`
        UPDATE trades
        SET status = 'PARTIAL', remaining_shares = ?, current_price = ?, realized_pnl_usd = ?, fees_usd = ?, fees_estimated = ?, updated_at = ?
        WHERE id = ?
      `).run(nextRemaining, exitPrice, totalRealized, totalFees, nextFeesEstimated, now, id);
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
    execution_date,
    price,
    amount_usd,
    ema_level = '21 EMA',
    fees_usd = 0,
    fees_estimated,
    notes = '',
  } = req.body || {};

  const cleanDate = normalizeIsoDate(execution_date);
  const buyPrice = Number(price);
  const addUsd = Number(amount_usd);
  const execFeeRaw = fees_usd === undefined || fees_usd === null || fees_usd === '' ? 0 : Number(fees_usd);
  if (!Number.isFinite(buyPrice) || buyPrice <= 0 || !Number.isFinite(addUsd) || addUsd <= 0) {
    return res.status(400).json({ error: 'Valid buyback price and amount_usd are required' });
  }
  if (!Number.isFinite(execFeeRaw) || execFeeRaw < 0) {
    return res.status(400).json({ error: 'fees_usd must be a non-negative number' });
  }
  const execFee = Number(execFeeRaw.toFixed(2));

  const addedShares = addUsd / buyPrice;
  const oldRemaining = Number(trade.remaining_shares);
  const newRemaining = oldRemaining + addedShares;
  const blendedEntry = (oldRemaining * Number(trade.entry_price) + addUsd) / newRemaining;
  const newTotalShares = Number(trade.shares) + addedShares;
  const newPositionSizeUsd = Number(trade.position_size_usd) + addUsd;
  const totalFees = Number((Number(trade.fees_usd || 0) + execFee).toFixed(2));
  const nextFeesEstimated =
    fees_estimated === false && execFee > 0 && !trade.fees_estimated
      ? 0
      : fees_estimated === true && execFee > 0
      ? 1
      : Number(trade.fees_estimated ? 1 : 0);
  const now = new Date().toISOString();

  runInTransaction(() => {
    db.prepare(`
      INSERT INTO trade_executions (
        trade_id, execution_type, execution_date, price, shares, pct_of_position, ema_level, realized_pnl_usd, fees_usd, notes, created_at
      ) VALUES (?, 'EMA_BUYBACK', ?, ?, ?, NULL, ?, 0, ?, ?, ?)
    `).run(id, cleanDate, buyPrice, addedShares, String(ema_level), execFee, String(notes || ''), now);

    db.prepare(`
      UPDATE trades
      SET entry_price = ?, current_price = ?, shares = ?, remaining_shares = ?, position_size_usd = ?, fees_usd = ?, fees_estimated = ?, updated_at = ?
      WHERE id = ?
    `).run(Number(blendedEntry.toFixed(4)), buyPrice, newTotalShares, newRemaining, Number(newPositionSizeUsd.toFixed(2)), totalFees, nextFeesEstimated, now, id);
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
    exit_date,
    exit_price,
    exit_reason = 'Reversal Warning Sign',
    sold_too_early = false,
    reversed_after_exit = false,
    plan_followed,
    lessons_learned,
    exit_chart_path,
    exit_fees_usd,
    fees_usd,
    fees_estimated,
  } = req.body || {};

  const cleanExitDate = normalizeIsoDate(exit_date);
  const finalExitPrice = Number(exit_price);
  if (!Number.isFinite(finalExitPrice) || finalExitPrice <= 0) {
    return res.status(400).json({ error: 'Valid exit_price is required' });
  }
  const rawExitFee =
    exit_fees_usd !== undefined && exit_fees_usd !== null && exit_fees_usd !== ''
      ? Number(exit_fees_usd)
      : fees_usd !== undefined && fees_usd !== null && fees_usd !== ''
      ? Number(fees_usd)
      : 0;
  if (!Number.isFinite(rawExitFee) || rawExitFee < 0) {
    return res.status(400).json({ error: 'exit_fees_usd must be a non-negative number' });
  }
  const exitFee = Number(rawExitFee.toFixed(2));
  const totalFees = Number((Number(trade.fees_usd || 0) + exitFee).toFixed(2));
  const nextFeesEstimated =
    fees_estimated === false && exitFee > 0 && !trade.fees_estimated
      ? 0
      : fees_estimated === true && exitFee > 0
      ? 1
      : Number(trade.fees_estimated ? 1 : 0);

  const remaining = Number(trade.remaining_shares);
  const finalLegPnl = (finalExitPrice - Number(trade.entry_price)) * remaining;
  const totalRealizedPnl = Number((Number(trade.realized_pnl_usd) + finalLegPnl).toFixed(2));
  const totalCapitalAllocated = Number(trade.position_size_usd);
  const realizedPct = totalCapitalAllocated > 0
    ? Number(((totalRealizedPnl / totalCapitalAllocated) * 100).toFixed(2))
    : 0;

  const plannedRiskUsd = calcPlannedRiskUsd(trade.entry_price, trade.stop_loss_price, totalCapitalAllocated);
  const rMultiple = Number((totalRealizedPnl / plannedRiskUsd).toFixed(2));
  const nextLessons = lessons_learned !== undefined ? String(lessons_learned) : String(trade.lessons_learned || '');
  const nextPlanFollowed =
    plan_followed !== undefined ? normalizePlanFollowed(plan_followed) : trade.plan_followed ?? null;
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
      fees_usd = ?,
      fees_estimated = ?,
      exit_reason = ?,
      sold_too_early = ?,
      reversed_after_exit = ?,
      plan_followed = ?,
      lessons_learned = ?,
      exit_chart_path = ?,
      updated_at = ?
    WHERE id = ?
  `).run(
    finalExitPrice,
    cleanExitDate,
    finalExitPrice,
    totalRealizedPnl,
    realizedPct,
    rMultiple,
    totalFees,
    nextFeesEstimated,
    String(exit_reason),
    toSqlBool(sold_too_early),
    toSqlBool(reversed_after_exit),
    nextPlanFollowed,
    nextLessons,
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
