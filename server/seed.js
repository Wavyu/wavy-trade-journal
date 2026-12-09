import { runInTransaction } from './db.js';

function daysAgoIso(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/**
 * Ensures a clean, empty portfolio_config row exists on fresh installations
 * without inserting any personal ETFs or demo trades.
 */
export function ensureBlankPortfolioConfig(db) {
  const existingConfig = db.prepare('SELECT id FROM portfolio_config WHERE id = 1').get();
  if (existingConfig) {
    return false;
  }

  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO portfolio_config (
      id, total_capital, swing_target_pct, etf_target_pct, cash_target_pct, base_max_pos_pct, onboarding_completed, updated_at
    ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
  `).run(10000, 55, 30, 15, 20, 0, now);

  return true;
}

/**
 * Deletes only demonstrative sample trades (is_demo = 1), preserving all real user trades.
 */
export function clearDemoData(db) {
  return runInTransaction(() => {
    const info = db.prepare('DELETE FROM trades WHERE COALESCE(is_demo, 0) = 1').run();
    return { deletedTrades: Number(info.changes || 0) };
  });
}

/**
 * Loads generic demonstrative trades (is_demo = 1).
 * When replaceAll is false (default), preserves all real user trades and existing ETFs.
 */
export function seedDemoData(db, { replaceAll = false } = {}) {
  const now = new Date().toISOString();

  runInTransaction(() => {
    if (replaceAll) {
      db.exec('DELETE FROM monthly_notes; DELETE FROM trade_executions; DELETE FROM trades; DELETE FROM etf_holdings; DELETE FROM portfolio_config;');
      db.prepare(`
        INSERT INTO portfolio_config (
          id, total_capital, swing_target_pct, etf_target_pct, cash_target_pct, base_max_pos_pct, onboarding_completed, updated_at
        ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
      `).run(50000, 55, 30, 15, 20, 1, now);
    } else {
      ensureBlankPortfolioConfig(db);
      db.prepare('UPDATE portfolio_config SET onboarding_completed = 1, updated_at = ? WHERE id = 1').run(now);
      db.exec('DELETE FROM trades WHERE COALESCE(is_demo, 0) = 1;');
    }

    const etfCountRow = db.prepare('SELECT COUNT(*) AS cnt FROM etf_holdings').get();
    if (replaceAll || Number(etfCountRow?.cnt || 0) === 0) {
      const insertEtf = db.prepare(`
        INSERT INTO etf_holdings (ticker, name, shares, avg_cost, value_usd, notes, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);

      insertEtf.run('VOO', 'Vanguard S&P 500 ETF', 10, 500.0, 5000, 'Core US large-cap allocation (30% ETF bucket)', now);
      insertEtf.run('VXUS', 'Vanguard Total International Stock ETF', 80, 62.5, 5000, 'Core ex-US equity allocation (30% ETF bucket)', now);
      insertEtf.run('BND', 'Vanguard Total Bond Market ETF', 68, 73.53, 5000, 'Core fixed-income allocation (30% ETF bucket)', now);
    }

    const insertTrade = db.prepare(`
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
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?
      )
    `);

    // 1. BTDR — Active Open sample modeled on L1-L2-L3 + VRVP POC + Indicative TP Safe/Max zones
    const btdrShares = 3200 / 7.6;
    insertTrade.run(
      'BTDR', 'Bitdeer Technologies Group', 'Crypto Mining', 'Crypto Infrastructure', 'OPEN', '1D',
      daysAgoIso(18), 7.60, 10.42, 3200, btdrShares, btdrShares,
      1420, 2.35, 'Strong Buy', 38, 5, 34,
      'HTF_LTF_CONFLUENCE', 1, 1, 1,
      4, 7.18, 1,
      7.15, 26.90, 7.18, 26.50, 7.18,
      1, 12.00, 1, 'BULLISH_ACCUM',
      1, 1, 1,
      23.50, 26.50, 7.22, 6.95,
      0, 0, 0,
      null, null, 0, 0, 0,
      null, 0, 0,
      'DD Score 5 (<6): High-beta momentum crypto miner play. Strong price action potential from L3 demand zone, but cyclical hashprice risk means do NOT hold long-term — watch EMA reversal signals closely.',
      'Market Cap ~$1.42B, Strong Buy consensus, high short interest/beta 2.35; Reddit notes strong self-mining expansion.',
      1, '',
      null, null, 1, now, now
    );

    // 2. SOFI — Closed Win with 50% partial exit at TP Safe and final exit on 21 EMA reversal warning
    const sofiSize = 4000;
    const sofiShares = sofiSize / 11.40;
    const sofiHalfShares = sofiShares * 0.5;
    const sofiPartialPnl = (14.20 - 11.40) * sofiHalfShares;
    const sofiFinalPnl = (15.10 - 11.40) * sofiHalfShares;
    const sofiTotalPnl = Number((sofiPartialPnl + sofiFinalPnl).toFixed(2));
    const sofiPct = Number(((sofiTotalPnl / sofiSize) * 100).toFixed(2));
    const sofiRisk = (11.40 - 10.83) * sofiShares;
    const sofiR = Number((sofiTotalPnl / sofiRisk).toFixed(2));

    const sofiRes = insertTrade.run(
      'SOFI', 'SoFi Technologies', 'Fintech', 'Digital Banking', 'CLOSED', '4H+1D',
      daysAgoIso(42), 11.40, 15.10, sofiSize, sofiShares, 0,
      14200, 1.85, 'Strong Buy', 39, 8, 41,
      'HTF_LTF_CONFLUENCE', 1, 1, 1,
      3, 10.80, 1,
      10.40, 16.20, 10.80, 16.00, 11.15,
      1, 13.40, 1, 'BULLISH_ACCUM',
      1, 1, 1,
      14.20, 16.00, 10.83, 10.50,
      0, 1, 0,
      daysAgoIso(18), 15.10, sofiTotalPnl, sofiPct, sofiR,
      '21 EMA Rule', 0, 0,
      'DD Score 8 (>=6): Profitable member growth, GAAP net income inflection, safe to hold through normal 4H consolidation.',
      'Consistent deposits growth; Reddit sentiment bullish on loan platform monetization.',
      1, 'Scaled 50% at TP Safe ($14.20) when momentum spiked, then respected the {21} EMA failed close at $15.10 before it hit TP Max. Reversal sign exit protected gains cleanly.',
      null, null, 1, now, now
    );

    db.prepare(`
      INSERT INTO trade_executions (
        trade_id, execution_type, execution_date, price, shares, pct_of_position, ema_level, realized_pnl_usd, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      sofiRes.lastInsertRowid,
      'PARTIAL_EXIT',
      daysAgoIso(27),
      14.20,
      sofiHalfShares,
      50,
      null,
      Number(sofiPartialPnl.toFixed(2)),
      'Took 50% off near indicative TP Safe resistance zone after rapid push above POC.',
      now
    );

    // 3. CELH — Closed Loss on Red Dashed Safe Line, stopped out at -5% and later reversed
    const celhSize = 3500;
    const celhShares = celhSize / 32.00;
    const celhPnl = Number(((30.40 - 32.00) * celhShares).toFixed(2));
    insertTrade.run(
      'CELH', 'Celsius Holdings', 'Consumer Staples', 'Beverages', 'CLOSED', '4H',
      daysAgoIso(30), 32.00, 30.40, celhSize, celhShares, 0,
      7800, 1.65, 'Strong Buy', 43, 7, 37,
      'SAFE_LINE', 0, 0, 1,
      3, 30.40, 1,
      28.80, 45.00, 29.40, 44.50, 30.20,
      1, 35.50, 1, 'BULLISH_ACCUM',
      1, 0, 1,
      41.00, 44.50, 30.40, 29.60,
      1, 0, 0,
      daysAgoIso(24), 30.40, celhPnl, -5.00, -1.00,
      '-5% Stop Loss', 1, 1,
      'DD Score 7 (>=6): Strong international growth runway, solid balance sheet.',
      'Inventory destocking headline weighed on short-term sentiment.',
      1, 'Entered on the Red Dashed Safe Line instead of waiting for the lower Yellow HTF Min Line ($29.40). Stopped out at -5% right as price wicked down to L3 and bounced. Validates: safe line is riskier when buying!',
      null, null, 1, now, now
    );
  });

  return true;
}

export function seedDatabase(db, { force = false } = {}) {
  return seedDemoData(db, { replaceAll: force });
}
