const FLEX_BASE_URL = 'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService';

function unescapeXml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function calcPlannedRiskUsd(entryPrice, stopLossPrice, positionSizeUsd) {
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
    const normalizedStatus = stmtStatus ? stmtStatus.toLowerCase() : '';
    if (normalizedStatus === 'fail' || normalizedStatus === 'warn') {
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
  const explicitBase = acctMeta.currency || stmtMeta.currency || '';
  const baseCurrency = /^[A-Za-z]{3}$/.test(explicitBase.trim())
    ? explicitBase.trim().toUpperCase()
    : 'USD';
  const hasExplicitBaseCurrency = /^[A-Za-z]{3}$/.test(explicitBase.trim());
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

  // Extract Open Positions (deduplicate levelOfDetail & multi-day reportDate snapshots)
  const rawPositionsAll = extractTagAttributes(xml, 'OpenPosition').filter((p) => {
    const cat = String(p.assetCategory || 'STK').toUpperCase();
    return !cat || cat === 'STK' || cat === 'ETF';
  });

  const hasSummaryPos = rawPositionsAll.some(
    (p) => String(p.levelOfDetail || '').toUpperCase() === 'SUMMARY'
  );
  const hasLotPos = rawPositionsAll.some(
    (p) => String(p.levelOfDetail || '').toUpperCase() === 'LOT'
  );
  let filteredPositions = hasSummaryPos
    ? rawPositionsAll.filter(
        (p) => !p.levelOfDetail || String(p.levelOfDetail).toUpperCase() === 'SUMMARY'
      )
    : hasLotPos
    ? rawPositionsAll.filter(
        (p) => !p.levelOfDetail || String(p.levelOfDetail).toUpperCase() === 'LOT'
      )
    : rawPositionsAll;

  const posReportDates = filteredPositions
    .map((p) => formatIbkrDate(p.reportDate))
    .filter(Boolean);
  if (posReportDates.length > 0) {
    const latestPosDate = [...posReportDates].sort().pop();
    filteredPositions = filteredPositions.filter((p) => {
      const d = formatIbkrDate(p.reportDate);
      return !d || d === latestPosDate;
    });
  }

  const openPositionsMap = new Map();

  for (const p of filteredPositions) {
    const shares = num(p.position, 0);
    if (shares <= 0) continue;

    const symbol = String(p.symbol || '').trim().toUpperCase();
    if (!symbol) continue;

    const currency = String(p.currency || baseCurrency).trim().toUpperCase() || baseCurrency;
    const fx = currency === baseCurrency ? 1 : num(p.fxRateToBase, 1) || 1;
    const rawMark = num(p.markPrice, 0);
    const rawCost = num(p.costBasisPrice, 0);
    const rawPosVal = num(p.positionValue, shares * rawMark);
    const rawCostMoney = num(p.costBasisMoney, shares * rawCost);

    const markPriceNative = Number(rawMark.toFixed(4));
    const costBasisPriceNative = Number(rawCost.toFixed(4));
    const positionValueNative = Number(rawPosVal.toFixed(2));
    const costBasisMoneyNative = Number(rawCostMoney.toFixed(2));
    const positionValueBase = Number((rawPosVal * fx).toFixed(2));
    const costBasisMoneyBase = Number((rawCostMoney * fx).toFixed(2));

    const existing = openPositionsMap.get(symbol);
    if (existing) {
      const nextShares = existing.shares + shares;
      const nextValNative = existing.positionValue + positionValueNative;
      const nextCostMoneyNative = existing.costBasisMoney + costBasisMoneyNative;
      const nextValBase = existing.positionValueBase + positionValueBase;
      const nextCostMoneyBase = existing.costBasisMoneyBase + costBasisMoneyBase;
      existing.shares = nextShares;
      existing.positionValue = Number(nextValNative.toFixed(2));
      existing.costBasisMoney = Number(nextCostMoneyNative.toFixed(2));
      existing.positionValueBase = Number(nextValBase.toFixed(2));
      existing.costBasisMoneyBase = Number(nextCostMoneyBase.toFixed(2));
      existing.costBasisPrice =
        nextShares > 0 ? Number((nextCostMoneyNative / nextShares).toFixed(4)) : existing.costBasisPrice;
      existing.markPrice = markPriceNative || existing.markPrice;
    } else {
      openPositionsMap.set(symbol, {
        symbol,
        description: String(p.description || symbol).trim(),
        shares,
        markPrice: markPriceNative,
        costBasisPrice: costBasisPriceNative,
        positionValue: positionValueNative,
        costBasisMoney: costBasisMoneyNative,
        positionValueBase,
        costBasisMoneyBase,
        currency,
        fxRateToBase: fx,
      });
    }
  }

  // Extract Trades (pick highest-priority single levelOfDetail tier if mixed)
  const rawTrades = extractTagAttributes(xml, 'Trade').filter((t) => {
    const cat = String(t.assetCategory || 'STK').toUpperCase();
    return !cat || cat === 'STK' || cat === 'ETF';
  });

  const levelPriority = ['EXECUTION', 'ORDER', 'CLOSED_LOT', 'SYMBOL_SUMMARY'];
  const chosenLevel = levelPriority.find((lvl) =>
    rawTrades.some((t) => String(t.levelOfDetail || '').toUpperCase() === lvl)
  );
  const filteredRawTrades = chosenLevel
    ? rawTrades.filter(
        (t) => !t.levelOfDetail || String(t.levelOfDetail).toUpperCase() === chosenLevel
      )
    : rawTrades;

  const trades = [];
  for (const t of filteredRawTrades) {
    const symbol = String(t.symbol || '').trim().toUpperCase();
    if (!symbol) continue;

    const tradeCurrency = String(t.currency || baseCurrency).trim().toUpperCase() || baseCurrency;
    const fx = tradeCurrency === baseCurrency ? 1 : num(t.fxRateToBase, 1) || 1;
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
      currency: tradeCurrency,
      buySell,
      openCloseIndicator: String(t.openCloseIndicator || '').toUpperCase(),
      tradeDate: formatIbkrDate(t.tradeDate) || new Date().toISOString().slice(0, 10),
      quantity,
      tradePrice: Number(num(t.tradePrice, 0).toFixed(4)),
      ibCommission: Number(num(t.ibCommission, 0).toFixed(2)),
      fifoPnlRealized: Number(num(t.fifoPnlRealized, 0).toFixed(2)),
      proceeds: Number(num(t.proceeds, 0).toFixed(2)),
      cost: Number(num(t.cost, 0).toFixed(2)),
      fxRateToBase: fx,
    });
  }

  return {
    accountId,
    baseCurrency,
    hasExplicitBaseCurrency,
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

const YAHOO_EXCHANGE_SUFFIX_RE = /\.(L|[A-Z]{2,4})$/;

export function stripExchangeSuffix(symbol) {
  const clean = String(symbol || '').trim().toUpperCase();
  if (!clean) return '';
  return clean.replace(YAHOO_EXCHANGE_SUFFIX_RE, '');
}

function symbolsMatch(a, b) {
  const ca = String(a || '').trim().toUpperCase();
  const cb = String(b || '').trim().toUpperCase();
  if (!ca || !cb) return false;
  return ca === cb || stripExchangeSuffix(ca) === stripExchangeSuffix(cb);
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
    .prepare('SELECT * FROM trades WHERE COALESCE(is_demo, 0) = 0 AND COALESCE(is_paper, 0) = 0')
    .all();

  const allEtfRawTickers = [
    ...etfTickers.map((t) => String(t).trim().toUpperCase()).filter(Boolean),
    ...existingEtfs.map((e) => String(e.ticker).trim().toUpperCase()).filter(Boolean),
  ];
  const etfSet = new Set(allEtfRawTickers);
  const etfBaseSet = new Set(allEtfRawTickers.map(stripExchangeSuffix).filter(Boolean));
  const isEtfSymbol = (sym) => {
    const clean = String(sym || '').trim().toUpperCase();
    return Boolean(clean && (etfSet.has(clean) || etfBaseSet.has(stripExchangeSuffix(clean))));
  };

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
  const findExistingEtf = (symbol, currency) => {
    const clean = String(symbol || '').trim().toUpperCase();
    const exact = etfByTicker.get(clean);
    if (exact) return exact;
    const base = stripExchangeSuffix(clean);
    const candidates = existingEtfs.filter((e) => stripExchangeSuffix(e.ticker) === base);
    if (candidates.length === 0) return undefined;
    if (candidates.length === 1) return candidates[0];
    const cleanCur = String(currency || '').trim().toUpperCase();
    return (
      candidates.find((e) => String(e.currency || '').trim().toUpperCase() === cleanCur) ||
      candidates[0]
    );
  };

  const openTradeByTicker = new Map();
  const openTradesList = [];
  for (const t of existingTrades) {
    if (t.status === 'OPEN' || t.status === 'PARTIAL') {
      const tk = String(t.ticker).trim().toUpperCase();
      openTradeByTicker.set(tk, t);
      openTradesList.push(t);
    }
  }
  const findOpenTrade = (symbol, currency) => {
    const clean = String(symbol || '').trim().toUpperCase();
    const exact = openTradeByTicker.get(clean);
    if (exact) return exact;
    const base = stripExchangeSuffix(clean);
    const candidates = openTradesList.filter((t) => stripExchangeSuffix(t.ticker) === base);
    if (candidates.length === 0) return undefined;
    if (candidates.length === 1) return candidates[0];
    const cleanCur = String(currency || '').trim().toUpperCase();
    return (
      candidates.find((t) => String(t.currency || '').trim().toUpperCase() === cleanCur) ||
      candidates[0]
    );
  };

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
  const hasOpenPositionFor = (ticker) => {
    const clean = String(ticker || '').trim().toUpperCase();
    if (openPosBySymbol.has(clean)) return true;
    for (const sym of openPosBySymbol.keys()) {
      if (symbolsMatch(sym, clean)) return true;
    }
    return false;
  };

  for (const pos of parsed.openPositions) {
    openPosBySymbol.set(pos.symbol, pos);

    if (isEtfSymbol(pos.symbol)) {
      const existingEtf = findExistingEtf(pos.symbol, pos.currency);
      etfsUpdated.push({
        ticker: existingEtf?.ticker || pos.symbol,
        name: existingEtf?.name || pos.description || pos.symbol,
        currency: pos.currency || parsed.baseCurrency || 'USD',
        fxRateToBase: pos.fxRateToBase || 1,
        shares: Number(pos.shares.toFixed(4)),
        avgCost: Number(pos.costBasisPrice.toFixed(4)),
        valueUsd: Number((pos.positionValue ?? pos.positionValueBase).toFixed(2)),
        valueBase: Number(pos.positionValueBase.toFixed(2)),
        action: existingEtf ? 'update' : 'create',
        existingId: existingEtf?.id ?? null,
      });
    } else {
      const existingOpen = findOpenTrade(pos.symbol, pos.currency);
      const buyFills = parsed.trades.filter(
        (tr) => tr.symbol === pos.symbol && tr.buySell === 'BUY'
      );
      const earliestBuyDate =
        buyFills.length > 0
          ? [...buyFills].sort((a, b) => a.tradeDate.localeCompare(b.tradeDate))[0].tradeDate
          : new Date().toISOString().slice(0, 10);
      const buyIds = buyFills.map((f) => f.tradeId);
      const newBuyFeesUsd = Number(
        buyFills
          .filter((f) => !knownIbkrIds.has(f.tradeId))
          .reduce((sum, f) => sum + Math.abs(Number(f.ibCommission) || 0), 0)
          .toFixed(2)
      );
      const totalBuyFeesUsd = Number(
        buyFills
          .reduce((sum, f) => sum + Math.abs(Number(f.ibCommission) || 0), 0)
          .toFixed(2)
      );
      const entryPrice = pos.costBasisPrice > 0 ? pos.costBasisPrice : pos.markPrice;
      const positionSizeUsd =
        pos.costBasisMoney > 0
          ? pos.costBasisMoney
          : Number((pos.shares * entryPrice).toFixed(2));

      openSwings.push({
        ticker: pos.symbol,
        companyName: pos.description || pos.symbol,
        currency: pos.currency || parsed.baseCurrency || 'USD',
        fxRateToBase: pos.fxRateToBase || 1,
        action: existingOpen ? 'update' : 'create',
        existingId: existingOpen?.id ?? null,
        entryDate: existingOpen?.entry_date || earliestBuyDate,
        shares: Number(pos.shares.toFixed(6)),
        entryPrice: Number(entryPrice.toFixed(4)),
        currentPrice: Number((pos.markPrice || entryPrice).toFixed(4)),
        positionSizeUsd: Number(positionSizeUsd.toFixed(2)),
        feesUsd: existingOpen ? newBuyFeesUsd : totalBuyFeesUsd,
        totalBuyFeesUsd,
        newBuyFeesUsd,
        hasBuyFills: buyFills.length > 0,
        buyTradeIds: buyIds,
      });
    }
  }

  // Handle sell fills (only long exits: buySell === 'SELL', never short-covering BUY fills)
  const sellFills = parsed.trades.filter((tr) => tr.buySell === 'SELL');

  // Filter out already-imported fills & ETFs
  const newSellFills = [];
  for (const fill of sellFills) {
    if (isEtfSymbol(fill.symbol)) continue;
    if (knownIbkrIds.has(fill.tradeId)) {
      skippedCount += 1;
      continue;
    }
    newSellFills.push(fill);
  }

  const consumedFillIds = new Set();
  const partialExitsForOpen = [];

  // 0) Partial sells on still-open IBKR positions (record PARTIAL_EXIT & accumulate realized P&L)
  for (const sw of openSwings) {
    if (sw.action !== 'update' || !sw.existingId) continue;
    const openTrade = findOpenTrade(sw.ticker, sw.currency);
    if (!openTrade) continue;
    const partialSells = newSellFills.filter(
      (f) => symbolsMatch(f.symbol, sw.ticker) && f.tradeDate >= openTrade.entry_date
    );
    if (partialSells.length === 0) continue;
    for (const f of partialSells) {
      consumedFillIds.add(f.tradeId);
      const legPnl =
        f.fifoPnlRealized !== 0
          ? f.fifoPnlRealized
          : Number(((f.tradePrice - Number(openTrade.entry_price)) * f.quantity).toFixed(2));
      partialExitsForOpen.push({
        existingId: openTrade.id,
        ticker: sw.ticker,
        tradeId: f.tradeId,
        executionDate: f.tradeDate,
        price: f.tradePrice,
        sharesSold: f.quantity,
        realizedPnlUsd: Number(legPnl.toFixed(2)),
        feesUsd: Number(Math.abs(Number(f.ibCommission) || 0).toFixed(2)),
      });
    }
  }

  // 1) Existing open trades that are no longer open in IBKR and have new SELL fills
  if (importClosedTrades) {
    for (const [ticker, openTrade] of openTradeByTicker.entries()) {
      if (hasOpenPositionFor(ticker)) continue;
      const matchingSells = newSellFills.filter(
        (f) => symbolsMatch(f.symbol, ticker) && !consumedFillIds.has(f.tradeId)
      );
      if (matchingSells.length === 0) continue;

      let totalQty = 0;
      let weightedExitSum = 0;
      let totalRealized = 0;
      let exitFeesUsd = 0;
      let latestDate = openTrade.entry_date;

      for (const f of matchingSells) {
        consumedFillIds.add(f.tradeId);
        totalQty += f.quantity;
        weightedExitSum += f.quantity * f.tradePrice;
        totalRealized += f.fifoPnlRealized;
        exitFeesUsd += Math.abs(Number(f.ibCommission) || 0);
        if (f.tradeDate > latestDate) latestDate = f.tradeDate;
      }

      const avgExitPrice = totalQty > 0 ? Number((weightedExitSum / totalQty).toFixed(4)) : Number(openTrade.current_price);
      const finalLegPnl = (avgExitPrice - Number(openTrade.entry_price)) * Number(openTrade.remaining_shares);
      const priorRealized = Number(openTrade.realized_pnl_usd) || 0;
      const realizedPnlUsd = Number(
        (priorRealized + (totalRealized !== 0 ? totalRealized : finalLegPnl)).toFixed(2)
      );

      const matchedBuys = parsed.trades.filter(
        (b) =>
          b.symbol === ticker &&
          b.buySell === 'BUY' &&
          b.tradeDate <= latestDate
      );
      const matchedBuyFeesUsd = Number(
        matchedBuys
          .reduce((sum, b) => sum + Math.abs(Number(b.ibCommission) || 0), 0)
          .toFixed(2)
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
        exitFeesUsd: Number(exitFeesUsd.toFixed(2)),
        matchedBuyFeesUsd,
        hasMatchedBuyFills: matchedBuys.length > 0,
        tradeIds: matchingSells.map((f) => f.tradeId),
      });
    }

    // 2) Remaining unconsumed SELL fills (historical closed trades not previously in journal)
    const groupedClosed = new Map();
    for (const f of newSellFills) {
      if (consumedFillIds.has(f.tradeId)) continue;
      const currentOpen = hasOpenPositionFor(f.symbol) ? findOpenTrade(f.symbol, f.currency) : null;
      // If ticker is currently open in IBKR and this sell occurred on/after current open entry, skip (handled above or active leg)
      if (hasOpenPositionFor(f.symbol) && (!currentOpen || f.tradeDate >= currentOpen.entry_date)) {
        continue;
      }
      const key = `${f.symbol}::${f.tradeDate}`;
      if (!groupedClosed.has(key)) groupedClosed.set(key, []);
      groupedClosed.get(key).push(f);
    }

    const sortedClosedGroups = Array.from(groupedClosed.entries()).sort((a, b) =>
      a[1][0].tradeDate.localeCompare(b[1][0].tradeDate)
    );
    const consumedBuyIds = new Set();

    for (const [, fills] of sortedClosedGroups) {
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
      const matchingBuys = parsed.trades
        .filter(
          (b) =>
            b.symbol === symbol &&
            b.buySell === 'BUY' &&
            b.tradeDate <= exitDate &&
            !knownIbkrIds.has(b.tradeId) &&
            !consumedBuyIds.has(b.tradeId)
        )
        .sort((a, b) => a.tradeDate.localeCompare(b.tradeDate));

      const allocatedBuys = [];
      let remainingBuyQty = totalQty;
      for (const b of matchingBuys) {
        if (remainingBuyQty <= 0.000001) break;
        allocatedBuys.push(b);
        consumedBuyIds.add(b.tradeId);
        remainingBuyQty -= b.quantity;
      }

      const entryDate = allocatedBuys.length > 0 ? allocatedBuys[0].tradeDate : exitDate;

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
      const feesUsd = Number(
        [...fills, ...allocatedBuys]
          .reduce((sum, tr) => sum + Math.abs(Number(tr.ibCommission) || 0), 0)
          .toFixed(2)
      );
      const tradeIds = [...fills.map((f) => f.tradeId), ...allocatedBuys.map((b) => b.tradeId)];

      closedSwings.push({
        ticker: symbol,
        companyName: fills[0].description || symbol,
        currency: fills[0].currency || parsed.baseCurrency || 'USD',
        fxRateToBase: fills[0].fxRateToBase || 1,
        action: 'import_closed',
        existingId: null,
        entryDate,
        exitDate,
        entryPrice,
        exitPrice: avgExitPrice,
        shares: Number(totalQty.toFixed(6)),
        positionSizeUsd,
        realizedPnlUsd,
        feesUsd,
        tradeIds,
      });
    }
  }

  const summary = {
    dryRun,
    accountMasked: maskAccountId(parsed.accountId),
    baseCurrency: parsed.baseCurrency,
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
    if (config && (capitalUpdate.willUpdate || (syncCapital && parsed.hasExplicitBaseCurrency))) {
      const nextBaseCur =
        syncCapital && parsed.hasExplicitBaseCurrency
          ? parsed.baseCurrency
          : String(config.base_currency || 'USD').toUpperCase();
      const nextCap = capitalUpdate.willUpdate ? capitalUpdate.to : Number(config.total_capital);
      db.prepare('UPDATE portfolio_config SET total_capital = ?, base_currency = ?, updated_at = ? WHERE id = 1').run(
        nextCap,
        nextBaseCur,
        now
      );
    }

    for (const etf of etfsUpdated) {
      if (etf.action === 'update' && etf.existingId) {
        db.prepare(
          'UPDATE etf_holdings SET currency = ?, fx_rate_to_base = ?, shares = ?, avg_cost = ?, value_usd = ?, updated_at = ? WHERE id = ?'
        ).run(etf.currency, etf.fxRateToBase, etf.shares, etf.avgCost, etf.valueUsd, now, etf.existingId);
      } else {
        db.prepare(
          'INSERT INTO etf_holdings (ticker, name, currency, fx_rate_to_base, shares, avg_cost, value_usd, notes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(
          etf.ticker,
          etf.name,
          etf.currency,
          etf.fxRateToBase,
          etf.shares,
          etf.avgCost,
          etf.valueUsd,
          'Synced via IBKR Flex',
          now
        );
      }
    }

    const insertOpenTrade = db.prepare(`
      INSERT INTO trades (
        ticker, company_name, currency, fx_rate_to_base, sector, correlation_group, status, timeframe,
        entry_date, entry_price, current_price, position_size_usd, fees_usd, fees_estimated, shares, remaining_shares,
        market_cap_m, beta_1y, analyst_rating, rsi_14, dd_score, fear_greed_index,
        entry_line_type, htf_bounce_confirmed, ltf_confluence, no_body_cross_confirmed,
        historical_respects_count, local_low_price, bounce_5pct_confirmed,
        below_vrvp_poc, below_3ema, market_structure,
        volume_absorption, ssl_sweep, clear_low_vol_setup,
        stop_loss_price, dd_notes, reddit_key_stats, team_checked, lessons_learned,
        is_demo, ibkr_source, ibkr_trade_ids, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, 'Uncategorized', '', 'OPEN', '4H+1D',
        ?, ?, ?, ?, ?, ?, ?, ?,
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
        const existingRow = db.prepare('SELECT * FROM trades WHERE id = ?').get(sw.existingId);
        const mergedIds = new Set([...parseIdSet(existingRow?.ibkr_trade_ids), ...sw.buyTradeIds]);
        const prevRemaining = Number(existingRow?.remaining_shares || 0);
        const prevShares = Number(existingRow?.shares || 0);
        const scaledUp = sw.shares > prevRemaining + 1e-6;
        const nextShares = scaledUp ? Math.max(prevShares + (sw.shares - prevRemaining), sw.shares) : prevShares;
        const nextEntry = scaledUp && sw.entryPrice > 0 ? sw.entryPrice : Number(existingRow.entry_price);
        const nextPosUsd =
          scaledUp && sw.positionSizeUsd > 0
            ? Math.max(Number(existingRow.position_size_usd), sw.positionSizeUsd)
            : Number(existingRow.position_size_usd);
        const nextStatus =
          existingRow.status === 'PARTIAL' || sw.shares < nextShares - 1e-6 ? 'PARTIAL' : 'OPEN';
        const wasEstimated = Boolean(existingRow?.fees_estimated);
        let nextFeesUsd = Number(existingRow?.fees_usd || 0);
        let nextFeesEstimated = wasEstimated ? 1 : 0;
        if (wasEstimated && sw.hasBuyFills) {
          nextFeesUsd = Number((sw.totalBuyFeesUsd || 0).toFixed(2));
          nextFeesEstimated = 0;
        } else if (wasEstimated && Number(sw.newBuyFeesUsd || 0) > 0) {
          nextFeesUsd = Number(sw.newBuyFeesUsd.toFixed(2));
          nextFeesEstimated = 0;
        } else {
          nextFeesUsd = Number((nextFeesUsd + Number(sw.newBuyFeesUsd || 0)).toFixed(2));
        }

        db.prepare(
          'UPDATE trades SET status = ?, currency = ?, fx_rate_to_base = ?, entry_price = ?, current_price = ?, position_size_usd = ?, fees_usd = ?, fees_estimated = ?, shares = ?, remaining_shares = ?, ibkr_source = 1, ibkr_trade_ids = ?, updated_at = ? WHERE id = ?'
        ).run(
          nextStatus,
          sw.currency,
          sw.fxRateToBase,
          nextEntry,
          sw.currentPrice,
          Number(nextPosUsd.toFixed(2)),
          nextFeesUsd,
          nextFeesEstimated,
          nextShares,
          sw.shares,
          Array.from(mergedIds).join(','),
          now,
          sw.existingId
        );
      } else {
        const stopPrice = Number((sw.entryPrice * 0.95).toFixed(4));
        insertOpenTrade.run(
          sw.ticker,
          sw.companyName,
          sw.currency,
          sw.fxRateToBase,
          sw.entryDate,
          sw.entryPrice,
          sw.currentPrice,
          sw.positionSizeUsd,
          Number((sw.feesUsd || 0).toFixed(2)),
          0,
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
        ticker, company_name, currency, fx_rate_to_base, sector, correlation_group, status, timeframe,
        entry_date, entry_price, current_price, position_size_usd, fees_usd, fees_estimated, shares, remaining_shares,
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
        ?, ?, ?, ?, 'Uncategorized', '', 'CLOSED', '4H+1D',
        ?, ?, ?, ?, ?, ?, ?, 0,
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

    // Record partial exits for still-open positions
    for (const pe of partialExitsForOpen) {
      const existingRow = db.prepare('SELECT * FROM trades WHERE id = ?').get(pe.existingId);
      if (!existingRow) continue;
      const mergedIds = new Set([...parseIdSet(existingRow.ibkr_trade_ids), pe.tradeId]);
      const pctOfPos =
        Number(existingRow.shares) > 0
          ? Number(((pe.sharesSold / Number(existingRow.shares)) * 100).toFixed(1))
          : null;
      db.prepare(`
        INSERT INTO trade_executions (
          trade_id, execution_type, execution_date, price, shares, pct_of_position, ema_level, realized_pnl_usd, fees_usd, notes, created_at
        ) VALUES (?, 'PARTIAL_EXIT', ?, ?, ?, ?, NULL, ?, ?, 'Synced via IBKR Flex', ?)
      `).run(
        pe.existingId,
        pe.executionDate,
        pe.price,
        pe.sharesSold,
        pctOfPos,
        pe.realizedPnlUsd,
        Number((pe.feesUsd || 0).toFixed(2)),
        now
      );
      const nextRealized = Number((Number(existingRow.realized_pnl_usd || 0) + pe.realizedPnlUsd).toFixed(2));
      const nextFees = Number((Number(existingRow.fees_usd || 0) + Number(pe.feesUsd || 0)).toFixed(2));
      const nextFeesEstimated = pe.feesUsd > 0 ? 0 : Number(existingRow.fees_estimated ? 1 : 0);
      db.prepare(
        "UPDATE trades SET status = 'PARTIAL', realized_pnl_usd = ?, fees_usd = ?, fees_estimated = ?, ibkr_source = 1, ibkr_trade_ids = ?, updated_at = ? WHERE id = ?"
      ).run(nextRealized, nextFees, nextFeesEstimated, Array.from(mergedIds).join(','), now, pe.existingId);
    }

    for (const cs of closedSwings) {
      if (cs.action === 'close_existing' && cs.existingId) {
        const existingRow = db.prepare('SELECT * FROM trades WHERE id = ?').get(cs.existingId);
        const mergedIds = new Set([...parseIdSet(existingRow?.ibkr_trade_ids), ...cs.tradeIds]);
        const posUsd = Number(existingRow?.position_size_usd || cs.positionSizeUsd);
        const realizedPct = posUsd > 0 ? Number(((cs.realizedPnlUsd / posUsd) * 100).toFixed(2)) : 0;
        const plannedRiskUsd = calcPlannedRiskUsd(
          existingRow.entry_price,
          existingRow.stop_loss_price,
          posUsd
        );
        const rMult = Number((cs.realizedPnlUsd / plannedRiskUsd).toFixed(2));
        const wasEstimated = Boolean(existingRow?.fees_estimated);
        const nextFees = wasEstimated
          ? Number(
              (
                (cs.hasMatchedBuyFills ? Number(cs.matchedBuyFeesUsd || 0) : 0) +
                Number(cs.exitFeesUsd || 0)
              ).toFixed(2)
            )
          : Number((Number(existingRow?.fees_usd || 0) + Number(cs.exitFeesUsd || 0)).toFixed(2));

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
            fees_estimated = 0,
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
          nextFees,
          Array.from(mergedIds).join(','),
          now,
          cs.existingId
        );
      } else {
        const stopPrice = Number((cs.entryPrice * 0.95).toFixed(4));
        const realizedPct = cs.positionSizeUsd > 0
          ? Number(((cs.realizedPnlUsd / cs.positionSizeUsd) * 100).toFixed(2))
          : 0;
        const plannedRiskUsd = calcPlannedRiskUsd(cs.entryPrice, stopPrice, cs.positionSizeUsd);
        const rMult = Number((cs.realizedPnlUsd / plannedRiskUsd).toFixed(2));

        insertClosedTrade.run(
          cs.ticker,
          cs.companyName,
          cs.currency,
          cs.fxRateToBase,
          cs.entryDate,
          cs.entryPrice,
          cs.exitPrice,
          cs.positionSizeUsd,
          Number((cs.feesUsd || 0).toFixed(2)),
          0,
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
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback error if transaction already rolled back
    }
    throw err;
  }

  return summary;
}
