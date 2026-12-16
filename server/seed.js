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
      id, total_capital, swing_target_pct, etf_target_pct, cash_target_pct, base_max_pos_pct, swing_risk_per_trade_pct, target_simultaneous_stocks, onboarding_completed, updated_at
    ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(10000, 55, 30, 15, 60, 3, 4, 0, now);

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
          id, total_capital, swing_target_pct, etf_target_pct, cash_target_pct, base_max_pos_pct, swing_risk_per_trade_pct, target_simultaneous_stocks, onboarding_completed, updated_at
        ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(50000, 55, 30, 15, 60, 3, 4, 1, now);
    } else {
      ensureBlankPortfolioConfig(db);
      db.prepare('UPDATE portfolio_config SET onboarding_completed = 1, updated_at = ? WHERE id = 1').run(now);
      db.exec('DELETE FROM trades WHERE COALESCE(is_demo, 0) = 1;');
    }

    if (replaceAll) {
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

    // 2. NVDA — Active Partial sample: 50% scaled out at TP Safe, riding remainder
    const nvdaSize = 4800;
    const nvdaShares = nvdaSize / 118.50;
    const nvdaHalfShares = nvdaShares * 0.5;
    const nvdaPartialPnl = Number(((134.20 - 118.50) * nvdaHalfShares).toFixed(2));
    const nvdaRes = insertTrade.run(
      'NVDA', 'NVIDIA Corp', 'Semiconductors', 'AI Compute', 'PARTIAL', '4H+1D',
      daysAgoIso(21), 118.50, 138.40, nvdaSize, nvdaShares, nvdaHalfShares,
      3250000, 1.62, 'Strong Buy', 37, 9, 39,
      'HTF_LTF_CONFLUENCE', 1, 1, 1,
      5, 112.40, 1,
      108.50, 146.00, 112.40, 144.00, 117.80,
      1, 127.50, 1, 'BULLISH_ACCUM',
      1, 1, 1,
      134.20, 144.00, 112.58, 110.20,
      0, 0, 0,
      null, null, nvdaPartialPnl, 0, 0,
      null, 0, 0,
      'DD Score 9 (>=6): Dominant AI compute platform with strong data-center backlog and high-margin software moat. Safe to trail remaining half with 21 EMA.',
      'Supply chain checks confirm Blackwell ramp; Reddit sentiment focused on hyperscaler capex durability.',
      1, 'Locked in 50% at TP Safe ($134.20) on sharp vertical extension; trailing the remaining 50% toward TP Max ($144.00) while holding above {10} EMA.',
      null, null, 1, now, now
    );

    db.prepare(`
      INSERT INTO trade_executions (
        trade_id, execution_type, execution_date, price, shares, pct_of_position, ema_level, realized_pnl_usd, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      nvdaRes.lastInsertRowid,
      'PARTIAL_EXIT',
      daysAgoIso(9),
      134.20,
      nvdaHalfShares,
      50,
      null,
      nvdaPartialPnl,
      'Scaled 50% at indicative TP Safe zone after rapid 4H expansion above VRVP POC.',
      now
    );

    // 3. CRWD — Active Open sample on HTF Min line
    const crwdSize = 4200;
    const crwdShares = crwdSize / 318.00;
    insertTrade.run(
      'CRWD', 'CrowdStrike Holdings', 'Cybersecurity', 'Enterprise SaaS', 'OPEN', '4H',
      daysAgoIso(11), 318.00, 331.50, crwdSize, crwdShares, crwdShares,
      82000, 1.38, 'Strong Buy', 36, 8, 35,
      'HTF_MIN', 1, 0, 1,
      4, 302.50, 1,
      292.00, 368.00, 302.50, 364.00, 316.50,
      1, 341.00, 1, 'BULLISH_ACCUM',
      1, 1, 1,
      352.00, 364.00, 302.10, 298.00,
      0, 0, 0,
      null, null, 0, 0, 0,
      null, 0, 0,
      'DD Score 8 (>=6): Sticky enterprise endpoint security ARR, strong free-cash-flow conversion and multi-module expansion.',
      'Institutional accumulation noted around $315 demand shelf; low-volatility coil prior to +5% rebound.',
      1, '',
      null, null, 1, now, now
    );

    // 4. SOFI — Closed Win with 50% partial exit at TP Safe and final exit on 21 EMA reversal warning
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

    // 5. CELH — Closed Loss on Safe Line, stopped out at -5% and later reversed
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
      1, 'Entered on the Safe Line instead of waiting for the lower HTF Min Line ($29.40). Stopped out at -5% right as price wicked down to L3 and bounced. Validates: safe line is riskier when buying!',
      null, null, 1, now, now
    );

    // 6. AMD — Closed Win into 50 EMA Magnet
    const amdSize = 4400;
    const amdShares = amdSize / 132.00;
    const amdPnl = Number(((154.18 - 132.00) * amdShares).toFixed(2));
    const amdPct = Number(((amdPnl / amdSize) * 100).toFixed(2));
    const amdRisk = (132.00 - 124.08) * amdShares;
    const amdR = Number((amdPnl / amdRisk).toFixed(2));
    insertTrade.run(
      'AMD', 'Advanced Micro Devices', 'Semiconductors', 'AI Compute', 'CLOSED', '4H+1D',
      daysAgoIso(56), 132.00, 154.18, amdSize, amdShares, 0,
      235000, 1.72, 'Strong Buy', 35, 8, 32,
      'HTF_MIN', 1, 0, 1,
      4, 125.50, 1,
      121.00, 162.00, 125.50, 159.00, 131.20,
      1, 143.50, 1, 'BULLISH_ACCUM',
      1, 1, 1,
      151.00, 159.00, 124.08, 122.00,
      0, 0, 1,
      daysAgoIso(33), 154.18, amdPnl, amdPct, amdR,
      '50 EMA Rule', 0, 0,
      'DD Score 8 (>=6): MI325X accelerator ramp and EPYC server share gains provide durable fundamental floor.',
      'Heavy volume absorption at $125–$131 SSL sweep; Reddit discussion noted oversold RSI divergence.',
      1, 'Held patiently through 3 weeks of higher lows and exited cleanly right as price hit the {50} EMA magnet near $154.18 before stalling below TP Max.',
      null, null, 1, now, now
    );

    // 7. PLTR — Closed Win with 50% Partial Exit + 10 EMA Buyback + TP Max Hit
    const pltrInitialSize = 3600;
    const pltrInitialShares = pltrInitialSize / 41.00;
    const pltrPartialShares = pltrInitialShares * 0.5;
    const pltrPartialPnl = Number(((48.80 - 41.00) * pltrPartialShares).toFixed(2));
    const pltrBuybackUsd = 1400;
    const pltrBuybackShares = pltrBuybackUsd / 46.20;
    const pltrRemainingBeforeClose = (pltrInitialShares - pltrPartialShares) + pltrBuybackShares;
    const pltrBlendedEntry =
      ((pltrInitialShares - pltrPartialShares) * 41.00 + pltrBuybackUsd) / pltrRemainingBeforeClose;
    const pltrTotalInvested = pltrInitialSize + pltrBuybackUsd;
    const pltrTotalShares = pltrInitialShares + pltrBuybackShares;
    const pltrFinalPnl = Number(((53.60 - pltrBlendedEntry) * pltrRemainingBeforeClose).toFixed(2));
    const pltrTotalPnl = Number((pltrPartialPnl + pltrFinalPnl).toFixed(2));
    const pltrPct = Number(((pltrTotalPnl / pltrTotalInvested) * 100).toFixed(2));
    const pltrRisk = (41.00 - 38.54) * pltrInitialShares;
    const pltrR = Number((pltrTotalPnl / pltrRisk).toFixed(2));

    const pltrRes = insertTrade.run(
      'PLTR', 'Palantir Technologies', 'Defense AI', 'Enterprise SaaS', 'CLOSED', '1D',
      daysAgoIso(62), Number(pltrBlendedEntry.toFixed(4)), 53.60, pltrTotalInvested, pltrTotalShares, 0,
      115000, 1.90, 'Buy', 38, 7, 44,
      'HTF_LTF_CONFLUENCE', 1, 1, 1,
      4, 38.90, 1,
      36.50, 54.50, 38.90, 53.80, 40.80,
      1, 45.20, 1, 'BULLISH_ACCUM',
      1, 1, 1,
      48.80, 53.60, 38.54, 37.80,
      0, 0, 0,
      daysAgoIso(35), 53.60, pltrTotalPnl, pltrPct, pltrR,
      'TP Max Hit', 0, 0,
      'DD Score 7 (>=6): US commercial AI platform acceleration plus multi-year defense contracts.',
      'Strong AIP bootcamp conversion chatter; clean trendline adherence on 1D chart.',
      1, 'Took 50% at TP Safe ($48.80), then reloaded $1,400 on the {10} EMA pullback at $46.20 and rode the second leg all the way to TP Max ($53.60).',
      null, null, 1, now, now
    );

    const insertExec = db.prepare(`
      INSERT INTO trade_executions (
        trade_id, execution_type, execution_date, price, shares, pct_of_position, ema_level, realized_pnl_usd, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertExec.run(
      pltrRes.lastInsertRowid,
      'PARTIAL_EXIT',
      daysAgoIso(49),
      48.80,
      pltrPartialShares,
      50,
      null,
      pltrPartialPnl,
      'Scaled 50% into initial TP Safe spike.',
      now
    );
    insertExec.run(
      pltrRes.lastInsertRowid,
      'EMA_BUYBACK',
      daysAgoIso(43),
      46.20,
      pltrBuybackShares,
      null,
      '10 EMA',
      0,
      'Added back on controlled 10 EMA retest with declining sell volume.',
      now
    );

    // 8. SNOW — Closed Loss on standalone LTF_ONLY entry
    const snowSize = 3600;
    const snowShares = snowSize / 158.00;
    const snowPnl = Number(((151.36 - 158.00) * snowShares).toFixed(2));
    insertTrade.run(
      'SNOW', 'Snowflake Inc', 'Cloud Data', 'Enterprise SaaS', 'CLOSED', '4H',
      daysAgoIso(48), 158.00, 151.36, snowSize, snowShares, 0,
      54000, 1.48, 'Strong Buy', 42, 6, 46,
      'LTF_ONLY', 0, 0, 0,
      2, 151.00, 1,
      141.00, 184.00, 145.50, 181.00, 149.20,
      1, 166.00, 1, 'NEUTRAL',
      0, 0, 0,
      174.00, 181.00, 151.36, 148.50,
      1, 0, 0,
      daysAgoIso(43), 151.36, snowPnl, -4.20, -1.00,
      'Stop Loss', 0, 0,
      'DD Score 6 (>=6): Consumption growth stabilizing, but high valuation leaves little room for premature entries.',
      'Chased an LTF bounce mid-range without waiting for HTF L3.',
      0, 'FOMO LTF-only cash grab before HTF L3 ($149.20) was reached, and only 2 historical respects instead of 3+. Reinforces waiting for the lower HTF line.',
      null, null, 1, now, now
    );

    // 9. ASTS — Closed Win on DD < 6 Momentum setup (quick 10 EMA Rule exit)
    const astsSize = 2600;
    const astsShares = astsSize / 21.50;
    const astsPnl = Number(((24.55 - 21.50) * astsShares).toFixed(2));
    const astsPct = Number(((astsPnl / astsSize) * 100).toFixed(2));
    const astsRisk = (21.50 - 20.21) * astsShares;
    const astsR = Number((astsPnl / astsRisk).toFixed(2));
    insertTrade.run(
      'ASTS', 'AST SpaceMobile', 'Space Telecom', 'Frontier Tech', 'CLOSED', '4H',
      daysAgoIso(38), 21.50, 24.55, astsSize, astsShares, 0,
      6800, 2.25, 'Strong Buy', 36, 4, 38,
      'HTF_MIN', 1, 0, 1,
      3, 20.30, 1,
      19.20, 29.80, 20.30, 28.90, 21.20,
      1, 23.80, 1, 'BULLISH_ACCUM',
      1, 1, 1,
      26.80, 28.90, 20.21, 19.80,
      1, 0, 0,
      daysAgoIso(31), 24.55, astsPnl, astsPct, astsR,
      '10 EMA Rule', 0, 0,
      'DD Score 4 (<6): Pre-revenue satellite constellation execution risk — strict momentum play only, do not overstay.',
      'High retail & Reddit momentum around satellite launch milestones.',
      1, 'Because DD was 4 (<6), exited immediately after 2 consecutive 4H closes under the {10} EMA at $24.55 instead of hoping for TP Safe. Booked +14.2% cleanly.',
      null, null, 1, now, now
    );

    // 10. UBER — Closed Win on Safe Line, sold at TP Safe 50% (flagged sold too early)
    const uberSize = 4100;
    const uberShares = uberSize / 68.40;
    const uberPnl = Number(((76.26 - 68.40) * uberShares).toFixed(2));
    const uberPct = Number(((uberPnl / uberSize) * 100).toFixed(2));
    const uberRisk = (68.40 - 64.98) * uberShares;
    const uberR = Number((uberPnl / uberRisk).toFixed(2));
    insertTrade.run(
      'UBER', 'Uber Technologies', 'Mobility & Delivery', 'Consumer Tech', 'CLOSED', '1D',
      daysAgoIso(64), 68.40, 76.26, uberSize, uberShares, 0,
      152000, 1.32, 'Strong Buy', 33, 8, 28,
      'SAFE_LINE', 1, 0, 1,
      4, 65.10, 1,
      62.40, 82.00, 65.10, 80.50, 67.80,
      1, 73.20, 1, 'BULLISH_ACCUM',
      1, 1, 1,
      76.20, 80.50, 64.98, 63.50,
      0, 0, 0,
      daysAgoIso(46), 76.26, uberPnl, uberPct, uberR,
      'TP Safe 50%', 1, 0,
      'DD Score 8 (>=6): Expanding GAAP profitability, buybacks, and resilient rideshare/delivery take rates.',
      'Fear & Greed at 28 created classic panic wick onto the Bottom Safe Line.',
      1, 'Exited the full position at TP Safe ($76.26) instead of only taking 50% off and trailing the rest with {21} EMA; stock continued to $80.10.',
      null, null, 1, now, now
    );

    // 11. SMCI — Closed Loss on High-Beta DD < 6 setup (-5% Stop Loss)
    const smciSize = 2400;
    const smciShares = smciSize / 46.00;
    const smciPnl = Number(((43.70 - 46.00) * smciShares).toFixed(2));
    insertTrade.run(
      'SMCI', 'Super Micro Computer', 'AI Servers', 'AI Compute', 'CLOSED', '4H',
      daysAgoIso(52), 46.00, 43.70, smciSize, smciShares, 0,
      26500, 2.45, 'Buy', 39, 3, 36,
      'HTF_MIN', 1, 0, 1,
      3, 43.90, 1,
      41.00, 62.00, 43.90, 60.50, 45.80,
      1, 51.00, 1, 'BULLISH_ACCUM',
      1, 0, 0,
      56.00, 60.50, 43.70, 42.10,
      0, 0, 0,
      daysAgoIso(47), 43.70, smciPnl, -5.00, -1.00,
      '-5% Stop Loss', 0, 0,
      'DD Score 3 (<6): Governance/margin uncertainty requires tiny beta-capped size and zero hesitation on -5% stop.',
      'High volatility around audit filing headlines.',
      1, 'Beta-adjusted position size kept dollar loss small when the -5% hard stop triggered during semi sector weakness.',
      null, null, 1, now, now
    );

    // 12. NET — Closed Win on HTF+LTF Confluence with 21 EMA Rule exit
    const netSize = 4000;
    const netShares = netSize / 86.20;
    const netPnl = Number(((97.75 - 86.20) * netShares).toFixed(2));
    const netPct = Number(((netPnl / netSize) * 100).toFixed(2));
    const netRisk = (86.20 - 81.46) * netShares;
    const netR = Number((netPnl / netRisk).toFixed(2));
    insertTrade.run(
      'NET', 'Cloudflare Inc', 'Cloud Security', 'Enterprise SaaS', 'CLOSED', '4H+1D',
      daysAgoIso(34), 86.20, 97.75, netSize, netShares, 0,
      33500, 1.54, 'Strong Buy', 37, 8, 36,
      'HTF_LTF_CONFLUENCE', 1, 1, 1,
      4, 82.10, 1,
      79.50, 105.00, 82.10, 103.50, 85.60,
      1, 92.80, 1, 'BULLISH_ACCUM',
      1, 1, 1,
      98.50, 103.50, 81.46, 79.90,
      0, 1, 0,
      daysAgoIso(15), 97.75, netPnl, netPct, netR,
      '21 EMA Rule', 0, 0,
      'DD Score 8 (>=6): Strong enterprise zero-trust adoption and Workers AI edge momentum.',
      'Clean low-volatility absorption below VRVP POC ($92.80) after SSL sweep.',
      1, 'Rode the 4H+1D confluence bounce cleanly through POC and exited when a 4H candle failed to close above the {21} EMA at $97.75.',
      null, null, 1, now, now
    );
  });

  return true;
}

export function seedDatabase(db, { force = false } = {}) {
  return seedDemoData(db, { replaceAll: force });
}
