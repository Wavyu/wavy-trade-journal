const FLEX_BASE_URL = 'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService';

function unescapeXml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function extractTagText(xml, tagName) {
  const re = new RegExp(`<${tagName}>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = re.exec(xml);
  return m ? unescapeXml(m[1].trim()) : '';
}

function parseAttributes(attrString) {
  const attrs = {};
  const attrRe = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = attrRe.exec(attrString)) !== null) {
    attrs[m[1]] = unescapeXml(m[2] !== undefined ? m[2] : m[3] ?? '');
  }
  return attrs;
}

function extractTagAttributes(xml, tagName) {
  const results = [];
  const tagRe = new RegExp(`<${tagName}\\b([^>]*?)(?:\\s*\\/?>)`, 'gi');
  let m;
  while ((m = tagRe.exec(xml)) !== null) {
    results.push(parseAttributes(m[1]));
  }
  return results;
}

function formatIbkrDate(raw) {
  if (!raw) return '';
  const clean = String(raw).trim().split(/[T; ]/)[0];
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
  if (/^\d{8}$/.test(clean)) {
    return `${clean.slice(0, 4)}-${clean.slice(4, 6)}-${clean.slice(6, 8)}`;
  }
  return clean;
}

function num(val, fallback = 0) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export function maskAccountId(accountId) {
  const s = String(accountId || '').trim();
  if (!s) return 'IBKR Account';
  if (s.length <= 4) return s;
  return `${s.slice(0, 1)}•••${s.slice(-4)}`;
}

export async function fetchFlexStatement(token, queryId) {
  const cleanToken = String(token || '').trim();
  const cleanQueryId = String(queryId || '').trim();
  if (!cleanToken || !cleanQueryId) {
    throw new Error('IBKR Flex Token and Query ID are required');
  }

  const sendUrl = `${FLEX_BASE_URL}/SendRequest?t=${encodeURIComponent(cleanToken)}&q=${encodeURIComponent(cleanQueryId)}&v=3`;
  const sendRes = await fetch(sendUrl, {
    headers: { 'User-Agent': 'WavyTradeJournal/1.0' },
    signal: AbortSignal.timeout(20000),
  });
  if (!sendRes.ok) {
    throw new Error(`IBKR SendRequest HTTP ${sendRes.status}`);
  }
  const sendXml = await sendRes.text();
  const status = extractTagText(sendXml, 'Status');
  if (status.toLowerCase() !== 'success') {
    const code = extractTagText(sendXml, 'ErrorCode');
    const msg = extractTagText(sendXml, 'ErrorMessage') || 'Unknown IBKR Flex error';
    throw new Error(`IBKR SendRequest failed${code ? ` (${code})` : ''}: ${msg}`);
  }

  const referenceCode = extractTagText(sendXml, 'ReferenceCode');
  const baseUrl = extractTagText(sendXml, 'Url') || `${FLEX_BASE_URL}/GetStatement`;
  if (!referenceCode) {
    throw new Error('IBKR SendRequest succeeded without a ReferenceCode');
  }

  const getUrl = `${baseUrl}?q=${encodeURIComponent(referenceCode)}&t=${encodeURIComponent(cleanToken)}&v=3`;

  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 2000));
    }

    const stmtRes = await fetch(getUrl, {
      headers: { 'User-Agent': 'WavyTradeJournal/1.0' },
      signal: AbortSignal.timeout(25000),
    });
    if (!stmtRes.ok) {
      throw new Error(`IBKR GetStatement HTTP ${stmtRes.status}`);
    }
    const stmtXml = await stmtRes.text();

    const stmtStatus = extractTagText(stmtXml, 'Status');
    if (stmtStatus && stmtStatus.toLowerCase() === 'fail') {
      const errCode = extractTagText(stmtXml, 'ErrorCode');
      const errMsg = extractTagText(stmtXml, 'ErrorMessage') || 'Statement retrieval failed';
      if ((errCode === '1019' || errCode === '1018') && attempt < 5) {
        continue;
      }
      throw new Error(`IBKR GetStatement failed${errCode ? ` (${errCode})` : ''}: ${errMsg}`);
    }

    if (stmtXml.includes('<FlexQueryResponse') || stmtXml.includes('<FlexStatement')) {
      return stmtXml;
    }

    throw new Error('Unexpected response from IBKR Flex Web Service');
  }

  throw new Error('Timed out waiting for IBKR Flex statement generation');
}

export function parseFlexXml(xml) {
  if (!xml || typeof xml !== 'string' || (!xml.includes('<FlexQueryResponse') && !xml.includes('<FlexStatement'))) {
    throw new Error('Invalid IBKR Flex XML payload');
  }

  const statements = extractTagAttributes(xml, 'FlexStatement');
  const accounts = extractTagAttributes(xml, 'AccountInformation');
  const stmtMeta = statements[0] || {};
  const acctMeta = accounts[0] || {};

  const accountId = stmtMeta.accountId || acctMeta.accountId || '';
  const baseCurrency = acctMeta.currency || stmtMeta.currency || 'USD';
  const fromDate = formatIbkrDate(stmtMeta.fromDate);
  const toDate = formatIbkrDate(stmtMeta.toDate);

  // Extract NAV & Cash
  const equityRows = extractTagAttributes(xml, 'EquitySummaryByReportDateInBase');
  const changeNavRows = extractTagAttributes(xml, 'ChangeInNAV');
  const cashRows = extractTagAttributes(xml, 'CashReportCurrency');

  let navUsd = 0;
  let cashUsd = 0;

  if (equityRows.length > 0) {
    const sortedEq = [...equityRows].sort((a, b) =>
      String(a.reportDate || '').localeCompare(String(b.reportDate || ''))
    );
    const latest = sortedEq[sortedEq.length - 1];
    navUsd = num(latest.total, 0);
    cashUsd = num(latest.cash, 0);
  } else if (changeNavRows.length > 0) {
    navUsd = num(changeNavRows[changeNavRows.length - 1].endingValue, 0);
  }

  if (cashRows.length > 0 && cashUsd === 0) {
    const baseSummary = cashRows.find((r) => String(r.currency || '').toUpperCase() === 'BASE_SUMMARY');
    if (baseSummary) {
      cashUsd = num(baseSummary.endingCash, 0);
    } else {
      cashUsd = cashRows.reduce((sum, r) => {
        const fx = num(r.fxRateToBase, 1) || 1;
        return sum + num(r.endingCash, 0) * fx;
      }, 0);
    }
  }

  // Extract Open Positions
  const rawPositions = extractTagAttributes(xml, 'OpenPosition');
  const openPositionsMap = new Map();

  for (const p of rawPositions) {
    const cat = String(p.assetCategory || 'STK').toUpperCase();
    if (cat && cat !== 'STK' && cat !== 'ETF') continue;

    const shares = num(p.position, 0);
    if (shares <= 0) continue;

    const symbol = String(p.symbol || '').trim().toUpperCase();
    if (!symbol) continue;

    const fx = num(p.fxRateToBase, 1) || 1;
    const rawMark = num(p.markPrice, 0);
    const rawCost = num(p.costBasisPrice, 0);
    const rawPosVal = num(p.positionValue, shares * rawMark);
    const rawCostMoney = num(p.costBasisMoney, shares * rawCost);

    const markPriceBase = Number((rawMark * fx).toFixed(4));
    const costBasisPriceBase = Number((rawCost * fx).toFixed(4));
    const positionValueBase = Number((rawPosVal * fx).toFixed(2));
    const costBasisMoneyBase = Number((rawCostMoney * fx).toFixed(2));

    const existing = openPositionsMap.get(symbol);
    if (existing) {
      const nextShares = existing.shares + shares;
      const nextVal = existing.positionValueBase + positionValueBase;
      const nextCostMoney = existing.costBasisMoneyBase + costBasisMoneyBase;
      existing.shares = nextShares;
      existing.positionValueBase = Number(nextVal.toFixed(2));
      existing.costBasisMoneyBase = Number(nextCostMoney.toFixed(2));
      existing.costBasisPrice = nextShares > 0 ? Number((nextCostMoney / nextShares).toFixed(4)) : existing.costBasisPrice;
      existing.markPrice = markPriceBase || existing.markPrice;
    } else {
      openPositionsMap.set(symbol, {
        symbol,
        description: String(p.description || symbol).trim(),
        shares,
        markPrice: markPriceBase,
        costBasisPrice: costBasisPriceBase,
        positionValueBase,
        costBasisMoneyBase,
        currency: String(p.currency || baseCurrency).toUpperCase(),
        fxRateToBase: fx,
      });
    }
  }

  // Extract Trades
  const rawTrades = extractTagAttributes(xml, 'Trade').filter((t) => {
    const cat = String(t.assetCategory || 'STK').toUpperCase();
    return !cat || cat === 'STK' || cat === 'ETF';
  });

  const hasExecutions = rawTrades.some(
    (t) => String(t.levelOfDetail || '').toUpperCase() === 'EXECUTION'
  );
  const filteredRawTrades = hasExecutions
    ? rawTrades.filter(
        (t) => !t.levelOfDetail || String(t.levelOfDetail).toUpperCase() === 'EXECUTION'
      )
    : rawTrades;

  const trades = [];
  for (const t of filteredRawTrades) {
    const symbol = String(t.symbol || '').trim().toUpperCase();
    if (!symbol) continue;

    const fx = num(t.fxRateToBase, 1) || 1;
    const rawQty = num(t.quantity, 0);
    const quantity = Math.abs(rawQty);
    if (quantity <= 0) continue;

    const buySell = String(t.buySell || (rawQty >= 0 ? 'BUY' : 'SELL')).toUpperCase();
    const tradeId = String(
      t.tradeID || t.ibExecID || `${symbol}-${t.tradeDate}-${buySell}-${quantity}-${t.tradePrice}`
    ).trim();

    trades.push({
      tradeId,
      symbol,
      description: String(t.description || symbol).trim(),
      buySell,
      openCloseIndicator: String(t.openCloseIndicator || '').toUpperCase(),
      tradeDate: formatIbkrDate(t.tradeDate) || new Date().toISOString().slice(0, 10),
      quantity,
      tradePrice: Number((num(t.tradePrice, 0) * fx).toFixed(4)),
      ibCommission: Number((num(t.ibCommission, 0) * fx).toFixed(2)),
      fifoPnlRealized: Number((num(t.fifoPnlRealized, 0) * fx).toFixed(2)),
      proceeds: Number((num(t.proceeds, 0) * fx).toFixed(2)),
      cost: Number((num(t.cost, 0) * fx).toFixed(2)),
      fxRateToBase: fx,
    });
  }

  return {
    accountId,
    baseCurrency,
    fromDate,
    toDate,
    navUsd: Number(navUsd.toFixed(2)),
    cashUsd: Number(cashUsd.toFixed(2)),
    openPositions: Array.from(openPositionsMap.values()),
    trades,
  };
}

function parseIdSet(raw) {
  if (!raw) return new Set();
  return new Set(
    String(raw)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

export function reconcileFlexData(db, parsed, options = {}, { dryRun = false } = {}) {
  const {
    etfTickers = [],
    syncCapital = true,
    importClosedTrades = true,
  } = options;

  const config = db.prepare('SELECT * FROM portfolio_config WHERE id = 1').get();
  const existingEtfs = db.prepare('SELECT * FROM etf_holdings').all();
  const existingTrades = db
    .prepare('SELECT * FROM trades WHERE COALESCE(is_demo, 0) = 0')
    .all();

  const etfSet = new Set([
    ...etfTickers.map((t) => String(t).trim().toUpperCase()).filter(Boolean),
    ...existingEtfs.map((e) => String(e.ticker).trim().toUpperCase()),
  ]);

  // Global set of already-imported IBKR execution IDs
  const knownIbkrIds = new Set();
  for (const t of existingTrades) {
    for (const id of parseIdSet(t.ibkr_trade_ids)) {
      knownIbkrIds.add(id);
    }
  }

  const etfByTicker = new Map(
    existingEtfs.map((e) => [String(e.ticker).trim().toUpperCase(), e])
  );
  const openTradeByTicker = new Map();
  for (const t of existingTrades) {
    if (t.status === 'OPEN' || t.status === 'PARTIAL') {
      openTradeByTicker.set(String(t.ticker).trim().toUpperCase(), t);
    }
  }

  const currentCap = Number(config?.total_capital ?? 0);
  const capitalUpdate = {
    from: currentCap,
    to: parsed.navUsd > 0 ? parsed.navUsd : currentCap,
    willUpdate: Boolean(syncCapital && parsed.navUsd > 0 && Math.abs(parsed.navUsd - currentCap) > 0.01),
  };

  const etfsUpdated = [];
  const openSwings = [];
  const closedSwings = [];
  let skippedCount = 0;

  const openPosBySymbol = new Map();
  for (const pos of parsed.openPositions) {
    openPosBySymbol.set(pos.symbol, pos);

    if (etfSet.has(pos.symbol)) {
      const existingEtf = etfByTicker.get(pos.symbol);
      etfsUpdated.push({
        ticker: pos.symbol,
        name: existingEtf?.name || pos.description || pos.symbol,
        shares: Number(pos.shares.toFixed(4)),
        avgCost: Number(pos.costBasisPrice.toFixed(4)),
        valueUsd: Number(pos.positionValueBase.toFixed(2)),
        action: existingEtf ? 'update' : 'create',
        existingId: existingEtf?.id ?? null,
      });
    } else {
      const existingOpen = openTradeByTicker.get(pos.symbol);
      const buyFills = parsed.trades.filter(
        (tr) => tr.symbol === pos.symbol && tr.buySell === 'BUY'
      );
      const earliestBuyDate =
        buyFills.length > 0
          ? [...buyFills].sort((a, b) => a.tradeDate.localeCompare(b.tradeDate))[0].tradeDate
          : new Date().toISOString().slice(0, 10);
      const buyIds = buyFills.map((f) => f.tradeId);
      const entryPrice = pos.costBasisPrice > 0 ? pos.costBasisPrice : pos.markPrice;
      const positionSizeUsd =
        pos.costBasisMoneyBase > 0
          ? pos.costBasisMoneyBase
          : Number((pos.shares * entryPrice).toFixed(2));

      openSwings.push({
        ticker: pos.symbol,
        companyName: pos.description || pos.symbol,
        action: existingOpen ? 'update' : 'create',
        existingId: existingOpen?.id ?? null,
        entryDate: existingOpen?.entry_date || earliestBuyDate,
        shares: Number(pos.shares.toFixed(6)),
        entryPrice: Number(entryPrice.toFixed(4)),
        currentPrice: Number((pos.markPrice || entryPrice).toFixed(4)),
        positionSizeUsd: Number(positionSizeUsd.toFixed(2)),
        buyTradeIds: buyIds,
      });
    }
  }

  // Handle closed trades from Flex fills
  const sellFills = parsed.trades.filter(
    (tr) =>
      tr.buySell === 'SELL' ||
      tr.openCloseIndicator === 'C' ||
      tr.openCloseIndicator === 'C;O'
  );

  // Filter out already-imported fills & ETFs
  const newSellFills = [];
  for (const fill of sellFills) {
    if (etfSet.has(fill.symbol)) continue;
    if (knownIbkrIds.has(fill.tradeId)) {
      skippedCount += 1;
      continue;
    }
    newSellFills.push(fill);
  }

  // 1) Existing open trades that are no longer open in IBKR and have new SELL fills
  const consumedFillIds = new Set();
  if (importClosedTrades) {
    for (const [ticker, openTrade] of openTradeByTicker.entries()) {
      if (openPosBySymbol.has(ticker)) continue;
      const matchingSells = newSellFills.filter((f) => f.symbol === ticker);
      if (matchingSells.length === 0) continue;

      let totalQty = 0;
      let weightedExitSum = 0;
      let totalRealized = 0;
      let latestDate = openTrade.entry_date;

      for (const f of matchingSells) {
        consumedFillIds.add(f.tradeId);
        totalQty += f.quantity;
        weightedExitSum += f.quantity * f.tradePrice;
        totalRealized += f.fifoPnlRealized;
        if (f.tradeDate > latestDate) latestDate = f.tradeDate;
      }

      const avgExitPrice = totalQty > 0 ? Number((weightedExitSum / totalQty).toFixed(4)) : Number(openTrade.current_price);
      const finalLegPnl = (avgExitPrice - Number(openTrade.entry_price)) * Number(openTrade.remaining_shares);
      const realizedPnlUsd = Number(
        (totalRealized !== 0 ? totalRealized : Number(openTrade.realized_pnl_usd) + finalLegPnl).toFixed(2)
      );

      closedSwings.push({
        ticker,
        companyName: openTrade.company_name || ticker,
        action: 'close_existing',
        existingId: openTrade.id,
        entryDate: openTrade.entry_date,
        exitDate: latestDate,
        entryPrice: Number(openTrade.entry_price),
        exitPrice: avgExitPrice,
        shares: Number(openTrade.shares),
        positionSizeUsd: Number(openTrade.position_size_usd),
        realizedPnlUsd,
        tradeIds: matchingSells.map((f) => f.tradeId),
      });
    }

    // 2) Remaining unconsumed SELL fills (historical closed trades not previously in journal)
    const groupedClosed = new Map();
    for (const f of newSellFills) {
      if (consumedFillIds.has(f.tradeId)) continue;
      if (openPosBySymbol.has(f.symbol)) continue;
      const key = `${f.symbol}::${f.tradeDate}`;
      if (!groupedClosed.has(key)) groupedClosed.set(key, []);
      groupedClosed.get(key).push(f);
    }

    for (const [, fills] of groupedClosed.entries()) {
      const symbol = fills[0].symbol;
      const exitDate = fills[0].tradeDate;
      let totalQty = 0;
      let weightedExitSum = 0;
      let totalRealized = 0;
      let totalCost = 0;

      for (const f of fills) {
        totalQty += f.quantity;
        weightedExitSum += f.quantity * f.tradePrice;
        totalRealized += f.fifoPnlRealized;
        totalCost += Math.abs(f.cost);
      }

      if (totalQty <= 0) continue;

      const avgExitPrice = Number((weightedExitSum / totalQty).toFixed(4));
      const matchingBuys = parsed.trades.filter(
        (b) => b.symbol === symbol && b.buySell === 'BUY' && b.tradeDate <= exitDate && !knownIbkrIds.has(b.tradeId)
      );
      const entryDate =
        matchingBuys.length > 0
          ? [...matchingBuys].sort((a, b) => a.tradeDate.localeCompare(b.tradeDate))[0].tradeDate
          : exitDate;

      let entryPrice = 0;
      if (totalCost > 0) {
        entryPrice = Number((totalCost / totalQty).toFixed(4));
      } else if (totalRealized !== 0) {
        entryPrice = Number(Math.max(0.01, avgExitPrice - totalRealized / totalQty).toFixed(4));
      } else {
        entryPrice = avgExitPrice;
      }

      const positionSizeUsd = Number((entryPrice * totalQty).toFixed(2));
      const realizedPnlUsd = Number(totalRealized.toFixed(2));
      const tradeIds = [...fills.map((f) => f.tradeId), ...matchingBuys.map((b) => b.tradeId)];

      closedSwings.push({
        ticker: symbol,
        companyName: fills[0].description || symbol,
        action: 'import_closed',
        existingId: null,
        entryDate,
        exitDate,
        entryPrice,
        exitPrice: avgExitPrice,
        shares: Number(totalQty.toFixed(6)),
        positionSizeUsd,
        realizedPnlUsd,
        tradeIds,
      });
    }
  }

  const summary = {
    dryRun,
    accountMasked: maskAccountId(parsed.accountId),
    fromDate: parsed.fromDate,
    toDate: parsed.toDate,
    navUsd: parsed.navUsd,
    cashUsd: parsed.cashUsd,
    capitalUpdate,
    etfsUpdated,
    openSwings,
    closedSwings,
    skippedCount,
  };

  if (dryRun) {
    return summary;
  }

  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    if (capitalUpdate.willUpdate && config) {
      db.prepare('UPDATE portfolio_config SET total_capital = ?, updated_at = ? WHERE id = 1').run(
        capitalUpdate.to,
        now
      );
    }

    for (const etf of etfsUpdated) {
      if (etf.action === 'update' && etf.existingId) {
        db.prepare(
          'UPDATE etf_holdings SET shares = ?, avg_cost = ?, value_usd = ?, updated_at = ? WHERE id = ?'
        ).run(etf.shares, etf.avgCost, etf.valueUsd, now, etf.existingId);
      } else {
        db.prepare(
          'INSERT INTO etf_holdings (ticker, name, shares, avg_cost, value_usd, notes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).run(etf.ticker, etf.name, etf.shares, etf.avgCost, etf.valueUsd, 'Synced via IBKR Flex', now);
      }
    }

    const insertOpenTrade = db.prepare(`
      INSERT INTO trades (
        ticker, company_name, sector, correlation_group, status, timeframe,
        entry_date, entry_price, current_price, position_size_usd, shares, remaining_shares,
        market_cap_m, beta_1y, analyst_rating, rsi_14, dd_score, fear_greed_index,
        entry_line_type, htf_bounce_confirmed, ltf_confluence, no_body_cross_confirmed,
        historical_respects_count, local_low_price, bounce_5pct_confirmed,
        below_vrvp_poc, below_3ema, market_structure,
        volume_absorption, ssl_sweep, clear_low_vol_setup,
        stop_loss_price, dd_notes, reddit_key_stats, team_checked, lessons_learned,
        is_demo, ibkr_source, ibkr_trade_ids, created_at, updated_at
      ) VALUES (
        ?, ?, 'Uncategorized', '', 'OPEN', '4H+1D',
        ?, ?, ?, ?, ?, ?,
        0, 1.0, 'Strong Buy', 40, 6, NULL,
        'HTF_LTF_CONFLUENCE', 0, 0, 0,
        0, NULL, 0,
        0, 0, 'BULLISH_ACCUM',
        0, 0, 0,
        ?, ?, '', 0, '',
        0, 1, ?, ?, ?
      )
    `);

    for (const sw of openSwings) {
      if (sw.action === 'update' && sw.existingId) {
        const existingRow = db.prepare('SELECT ibkr_trade_ids FROM trades WHERE id = ?').get(sw.existingId);
        const mergedIds = new Set([...parseIdSet(existingRow?.ibkr_trade_ids), ...sw.buyTradeIds]);
        db.prepare(
          'UPDATE trades SET current_price = ?, remaining_shares = ?, ibkr_source = 1, ibkr_trade_ids = ?, updated_at = ? WHERE id = ?'
        ).run(sw.currentPrice, sw.shares, Array.from(mergedIds).join(','), now, sw.existingId);
      } else {
        const stopPrice = Number((sw.entryPrice * 0.95).toFixed(4));
        insertOpenTrade.run(
          sw.ticker,
          sw.companyName,
          sw.entryDate,
          sw.entryPrice,
          sw.currentPrice,
          sw.positionSizeUsd,
          sw.shares,
          sw.shares,
          stopPrice,
          'Imported via IBKR Flex — complete 12-step checklist & DD score.',
          sw.buyTradeIds.join(','),
          now,
          now
        );
      }
    }

    const insertClosedTrade = db.prepare(`
      INSERT INTO trades (
        ticker, company_name, sector, correlation_group, status, timeframe,
        entry_date, entry_price, current_price, position_size_usd, shares, remaining_shares,
        market_cap_m, beta_1y, analyst_rating, rsi_14, dd_score, fear_greed_index,
        entry_line_type, htf_bounce_confirmed, ltf_confluence, no_body_cross_confirmed,
        historical_respects_count, local_low_price, bounce_5pct_confirmed,
        below_vrvp_poc, below_3ema, market_structure,
        volume_absorption, ssl_sweep, clear_low_vol_setup,
        stop_loss_price, exit_date, exit_price, realized_pnl_usd, realized_pnl_pct, r_multiple,
        exit_reason, sold_too_early, reversed_after_exit,
        dd_notes, reddit_key_stats, team_checked, lessons_learned,
        is_demo, ibkr_source, ibkr_trade_ids, created_at, updated_at
      ) VALUES (
        ?, ?, 'Uncategorized', '', 'CLOSED', '4H+1D',
        ?, ?, ?, ?, ?, 0,
        0, 1.0, 'Strong Buy', 40, 6, NULL,
        'HTF_LTF_CONFLUENCE', 0, 0, 0,
        0, NULL, 0,
        0, 0, 'BULLISH_ACCUM',
        0, 0, 0,
        ?, ?, ?, ?, ?, ?,
        'Manual/Sentiment', 0, 0,
        ?, '', 0, '',
        0, 1, ?, ?, ?
      )
    `);

    for (const cs of closedSwings) {
      if (cs.action === 'close_existing' && cs.existingId) {
        const existingRow = db.prepare('SELECT * FROM trades WHERE id = ?').get(cs.existingId);
        const mergedIds = new Set([...parseIdSet(existingRow?.ibkr_trade_ids), ...cs.tradeIds]);
        const posUsd = Number(existingRow?.position_size_usd || cs.positionSizeUsd);
        const realizedPct = posUsd > 0 ? Number(((cs.realizedPnlUsd / posUsd) * 100).toFixed(2)) : 0;
        const plannedRiskUsd = Math.max(
          posUsd * 0.01,
          Math.abs(Number(existingRow.entry_price) - Number(existingRow.stop_loss_price)) * Number(existingRow.shares)
        );
        const rMult = Number((cs.realizedPnlUsd / plannedRiskUsd).toFixed(2));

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
            exit_reason = COALESCE(exit_reason, 'Manual/Sentiment'),
            ibkr_source = 1,
            ibkr_trade_ids = ?,
            updated_at = ?
          WHERE id = ?
        `).run(
          cs.exitPrice,
          cs.exitDate,
          cs.exitPrice,
          cs.realizedPnlUsd,
          realizedPct,
          rMult,
          Array.from(mergedIds).join(','),
          now,
          cs.existingId
        );
      } else {
        const stopPrice = Number((cs.entryPrice * 0.95).toFixed(4));
        const realizedPct = cs.positionSizeUsd > 0
          ? Number(((cs.realizedPnlUsd / cs.positionSizeUsd) * 100).toFixed(2))
          : 0;
        const plannedRiskUsd = Math.max(
          cs.positionSizeUsd * 0.01,
          Math.abs(cs.entryPrice - stopPrice) * cs.shares
        );
        const rMult = Number((cs.realizedPnlUsd / plannedRiskUsd).toFixed(2));

        insertClosedTrade.run(
          cs.ticker,
          cs.companyName,
          cs.entryDate,
          cs.entryPrice,
          cs.exitPrice,
          cs.positionSizeUsd,
          cs.shares,
          stopPrice,
          cs.exitDate,
          cs.exitPrice,
          cs.realizedPnlUsd,
          realizedPct,
          rMult,
          'Closed trade imported via IBKR Flex.',
          cs.tradeIds.join(','),
          now,
          now
        );
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return summary;
}
