/**
 * Canton de Vaud (VaudTax / eCH-0196) Year-End IBKR Flex Tax Parser & Official Swiss FX Fetcher.
 *
 * Parses a Full-Year Interactive Brokers Flex XML statement (Jan 1 - Dec 31) into a normalized
 * Swiss tax dataset covering:
 *  - Per-currency Dec 31 cash balances (assets vs. margin liabilities) + credit/debit interest
 *  - Securities inventory (ISIN, Valor, country, Jan 1 opening qty, mutations, Dec 31 qty & tax value)
 *  - Dividends, Payments in Lieu, Withholding Taxes (Colonne A Swiss 35% IA vs. Colonne B / DA-1 / R-US)
 *  - Accumulating UCITS ETF detection & editable ICTax imputed dividend income
 *  - ESTV Circular 36 private-investor safe-harbor metrics
 */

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

function num(val, fallback = 0) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(String(val).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : fallback;
}

export function round2(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function round4(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

export function formatIsoDate(raw) {
  if (!raw) return '';
  const clean = String(raw).trim().split(/[T; ]/)[0];
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
  if (/^\d{8}$/.test(clean)) {
    return `${clean.slice(0, 4)}-${clean.slice(4, 6)}-${clean.slice(6, 8)}`;
  }
  return clean;
}

export function inferCountryFromIsin(isin, currency = '') {
  const clean = String(isin || '').trim().toUpperCase();
  if (/^[A-Z]{2}[A-Z0-9]{10}$/.test(clean)) {
    return clean.slice(0, 2);
  }
  const ccy = String(currency || '').trim().toUpperCase();
  if (ccy === 'CHF') return 'CH';
  if (ccy === 'USD') return 'US';
  if (ccy === 'GBP') return 'GB';
  if (ccy === 'CAD') return 'CA';
  if (ccy === 'JPY') return 'JP';
  return 'US';
}

export function inferSecurityCategory(assetCategory, subCategory = '', description = '', isin = '') {
  const cat = String(assetCategory || '').toUpperCase();
  const sub = String(subCategory || '').toUpperCase();
  const desc = String(description || '').toUpperCase();
  const cleanIsin = String(isin || '').toUpperCase();

  if (cat === 'BOND' || sub.includes('BOND')) return 'BOND';
  if (
    cat === 'FUND' ||
    cat === 'ETF' ||
    sub === 'ETF' ||
    sub.includes('FUND') ||
    sub.includes('ETF') ||
    /\b(ETF|UCITS|INDEX FUND|ISHARES|VANGUARD|INVESCO|SPDR|XTRACKERS|AMUNDI|LYXOR)\b/.test(desc)
  ) {
    return 'FUND';
  }
  if ((cleanIsin.startsWith('IE') || cleanIsin.startsWith('LU')) && /\b(ACC|DIST|ETF|UCITS)\b/.test(desc)) {
    return 'FUND';
  }
  if (cat === 'OPT' || cat === 'FUT' || cat === 'WAR' || cat === 'CFD') return 'DERIV';
  return 'SHARE';
}

/**
 * Fetches official Swiss Federal Office for Customs and Border Security (BAZG/ESTV)
 * year-end exchange rates to CHF for a given tax year (Dec 31 or last business day).
 * Falls back cleanly if offline or unavailable.
 */
export async function fetchOfficialSwissYearEndFxRates(taxYear) {
  const year = Number(taxYear);
  if (!Number.isInteger(year) || year < 2015 || year > 2100) {
    return { rates: { CHF: 1 }, source: 'ibkr-fallback', rateDate: `${taxYear}-12-31` };
  }

  // Try Dec 31 back to Dec 27 in case Dec 31 falls on a weekend/holiday
  const candidateDays = ['31', '30', '29', '28', '27'];
  for (const day of candidateDays) {
    const yyyymmdd = `${year}12${day}`;
    const url = `https://www.backend-rates.bazg.admin.ch/api/xmldaily?d=${yyyymmdd}&locale=fr`;
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'WavyTradeJournal/1.1' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) continue;
      const xml = await res.text();
      if (!xml || !xml.includes('<devise')) continue;

      const rates = { CHF: 1 };
      const deviseRe = /<devise\b([^>]*)>([\s\S]*?)<\/devise>/gi;
      let dm;
      while ((dm = deviseRe.exec(xml)) !== null) {
        const attrs = parseAttributes(dm[1]);
        const body = dm[2];
        const code = String(attrs.code || '').trim().toUpperCase();
        if (!/^[A-Z]{3}$/.test(code)) continue;

        const waehrungMatch = /<waehrung>([^<]+)<\/waehrung>/i.exec(body);
        const kursMatch = /<kurs>([^<]+)<\/kurs>/i.exec(body);
        if (!kursMatch) continue;

        const kurs = num(kursMatch[1], 0);
        if (kurs <= 0) continue;

        // waehrung looks like "1 USD" or "100 JPY"
        const unitMatch = /^(\d+)/.exec((waehrungMatch?.[1] || '1').trim());
        const units = unitMatch ? Math.max(1, Number(unitMatch[1])) : 1;
        rates[code] = round4(kurs / units);
      }

      if (Object.keys(rates).length > 1) {
        const datumMatch = /<datum>([^<]+)<\/datum>/i.exec(xml);
        return {
          rates,
          source: 'ESTV/BAZG',
          rateDate: datumMatch?.[1]?.trim() || `${year}-12-${day}`,
        };
      }
    } catch {
      // Try earlier date or fall back
    }
  }

  return { rates: { CHF: 1 }, source: 'ibkr-fallback', rateDate: `${year}-12-31` };
}

/**
 * Classifies a dividend + withholding tax pair into Swiss VaudTax / eCH-0196 categories:
 *  - Swiss ISIN ('CH') with >0 withholding: Colonne A (avec impôt anticipé, 35% reclaimable)
 *  - Foreign ISIN ('US', etc.): Colonne B (sans impôt anticipé), with DA-1 / R-US credit calculation
 */
export function classifyDividendTax({ country, grossChf, withholdingChf }) {
  const ctry = String(country || '').toUpperCase();
  const gross = Math.max(0, round2(grossChf));
  const wht = Math.max(0, round2(Math.abs(withholdingChf)));

  if (ctry === 'CH') {
    const isWithIa = wht > 0;
    return {
      column: isWithIa ? 'A' : 'B',
      grossRevenueA: isWithIa ? gross : 0,
      grossRevenueB: isWithIa ? 0 : gross,
      withHoldingTaxClaim: isWithIa ? wht : 0,
      da1TaxCredit: 0,
      rusAdditionalWithholding: 0,
      nonRecoverableTax: 0,
    };
  }

  // Foreign security (Colonne B — Sans impôt anticipé)
  // Under CH-US double tax treaty (Form DA-1 / R-US):
  //  - Up to 15% of gross foreign dividend is creditable via DA-1 (Imputation forfaitaire d'impôt)
  //  - Excess US withholding (e.g. 30% without W-8BEN) is flagged under R-US / additionalWithHoldingTaxUSA
  const treatyCap = round2(gross * 0.15);
  const da1Credit = ctry === 'US' || wht > 0 ? round2(Math.min(wht, treatyCap)) : 0;
  const excessWht = round2(Math.max(0, wht - da1Credit));

  return {
    column: 'B',
    grossRevenueA: 0,
    grossRevenueB: gross,
    withHoldingTaxClaim: 0,
    da1TaxCredit: da1Credit,
    rusAdditionalWithholding: ctry === 'US' ? excessWht : 0,
    nonRecoverableTax: ctry === 'US' ? 0 : excessWht,
  };
}

/**
 * Parses a Full-Year IBKR Flex XML into a complete raw VaudTax statement dataset,
 * then applies FX rates & optional per-ISIN ICTax overrides via `recomputeVaudTaxStatement`.
 */
export function parseIbkrTaxFlexXml(xml, options = {}) {
  if (
    !xml ||
    typeof xml !== 'string' ||
    (!xml.includes('<FlexQueryResponse') && !xml.includes('<FlexStatement'))
  ) {
    throw new Error('Invalid IBKR Flex XML file. Expected <FlexQueryResponse> or <FlexStatement>.');
  }

  const statements = extractTagAttributes(xml, 'FlexStatement');
  const accounts = extractTagAttributes(xml, 'AccountInformation');
  const stmtMeta = statements[0] || {};
  const acctMeta = accounts[0] || {};

  const accountId = String(stmtMeta.accountId || acctMeta.accountId || 'U0000000').trim();
  const baseCurrency =
    String(acctMeta.currency || stmtMeta.currency || 'CHF')
      .trim()
      .toUpperCase() || 'CHF';

  const fromDate = formatIsoDate(stmtMeta.fromDate);
  const toDate = formatIsoDate(stmtMeta.toDate);
  const detectedYear =
    Number((toDate || fromDate || '').slice(0, 4)) || new Date().getFullYear() - 1;
  const taxYear = Number(options.taxYear) || detectedYear;
  const periodFrom = fromDate || `${taxYear}-01-01`;
  const periodTo = toDate || `${taxYear}-12-31`;

  const clientName = String(acctMeta.name || acctMeta.accountHolder || options.clientName || '').trim();

  // Extract inferred IBKR FX rates to baseCurrency
  const ibkrFxToBase = { [baseCurrency]: 1 };
  const recordFx = (ccy, fxVal) => {
    const code = String(ccy || '').trim().toUpperCase();
    const fx = num(fxVal, 0);
    if (/^[A-Z]{3}$/.test(code) && fx > 0) {
      ibkrFxToBase[code] = fx;
    }
  };

  // 1. Cash Report (per currency Dec 31 balances)
  const rawCashRows = extractTagAttributes(xml, 'CashReportCurrency');
  const cashByCurrency = new Map();
  for (const r of rawCashRows) {
    const ccy = String(r.currency || '').trim().toUpperCase();
    if (!ccy || ccy === 'BASE_SUMMARY' || !/^[A-Z]{3}$/.test(ccy)) continue;
    recordFx(ccy, r.fxRateToBase);
    const prev = cashByCurrency.get(ccy);
    const endingCash = num(r.endingCash, num(r.endingSettledCash, 0));
    const startingCash = num(r.startingCash, 0);
    const brokerInterest = num(r.brokerInterest, 0);
    const dividendsCash = num(r.dividends, 0);
    const whtCash = num(r.withholdingTax, 0);
    const commissions = num(r.commissions, 0);

    if (!prev || String(r.toDate || '').localeCompare(String(prev.toDate || '')) >= 0) {
      cashByCurrency.set(ccy, {
        currency: ccy,
        startingCash: round2(startingCash),
        endingCash: round2(endingCash),
        brokerInterest: round2(brokerInterest),
        dividendsCash: round2(dividendsCash),
        withholdingTaxCash: round2(whtCash),
        commissions: round2(commissions),
        toDate: formatIsoDate(r.toDate) || periodTo,
      });
    }
  }

  // 2. Open Positions (end of year snapshot — deduplicated to latest reportDate & SUMMARY)
  const rawPositionsAll = extractTagAttributes(xml, 'OpenPosition');
  const hasSummaryPos = rawPositionsAll.some(
    (p) => String(p.levelOfDetail || '').toUpperCase() === 'SUMMARY'
  );
  let filteredPositions = hasSummaryPos
    ? rawPositionsAll.filter(
        (p) => !p.levelOfDetail || String(p.levelOfDetail).toUpperCase() === 'SUMMARY'
      )
    : rawPositionsAll;

  const posDates = filteredPositions.map((p) => formatIsoDate(p.reportDate)).filter(Boolean);
  if (posDates.length > 0) {
    const latestPosDate = [...posDates].sort().pop();
    filteredPositions = filteredPositions.filter((p) => {
      const d = formatIsoDate(p.reportDate);
      return !d || d === latestPosDate;
    });
  }

  // Securities registry keyed by canonical key (ISIN > ConID > Symbol+Currency)
  const securitiesMap = new Map();
  const symbolToKey = new Map();
  const conidToKey = new Map();

  const registerOrGetSecurity = ({
    isin = '',
    conid = '',
    symbol = '',
    description = '',
    currency = baseCurrency,
    assetCategory = 'STK',
    subCategory = '',
    valor = '',
    country = '',
  }) => {
    const cleanIsin = String(isin || '').trim().toUpperCase();
    const cleanConid = String(conid || '').trim();
    const cleanSym = String(symbol || '').trim().toUpperCase();
    const cleanCcy = String(currency || baseCurrency).trim().toUpperCase() || baseCurrency;

    let key = '';
    if (cleanIsin && securitiesMap.has(`ISIN:${cleanIsin}`)) {
      key = `ISIN:${cleanIsin}`;
    } else if (cleanConid && conidToKey.has(cleanConid)) {
      key = conidToKey.get(cleanConid);
    } else if (cleanSym && symbolToKey.has(`${cleanSym}:${cleanCcy}`)) {
      key = symbolToKey.get(`${cleanSym}:${cleanCcy}`);
    } else if (cleanSym && symbolToKey.has(cleanSym)) {
      key = symbolToKey.get(cleanSym);
    }

    if (!key) {
      key = cleanIsin
        ? `ISIN:${cleanIsin}`
        : cleanConid
        ? `CONID:${cleanConid}`
        : `SYM:${cleanSym}:${cleanCcy}`;
    }

    let sec = securitiesMap.get(key);
    if (!sec) {
      const resolvedCountry = country || inferCountryFromIsin(cleanIsin, cleanCcy);
      const resolvedCat = inferSecurityCategory(assetCategory, subCategory, description, cleanIsin);
      sec = {
        key,
        isin: cleanIsin,
        valor: String(valor || '').trim(),
        conid: cleanConid,
        symbol: cleanSym || cleanIsin,
        name: String(description || cleanSym || cleanIsin).trim(),
        country: resolvedCountry,
        category: resolvedCat,
        currency: cleanCcy,
        assetCategory: String(assetCategory || 'STK').toUpperCase(),
        endQty: 0,
        endUnitPrice: 0,
        endMarketValueNative: 0,
        costBasisNative: 0,
        mutations: [],
        dividends: [],
        imputedDividendChf: 0,
      };
      securitiesMap.set(key, sec);
    } else {
      if (!sec.isin && cleanIsin) sec.isin = cleanIsin;
      if (!sec.conid && cleanConid) sec.conid = cleanConid;
      if (!sec.valor && valor) sec.valor = String(valor).trim();
      if ((!sec.name || sec.name === sec.symbol) && description) {
        sec.name = String(description).trim();
      }
      if (!sec.country && (country || cleanIsin)) {
        sec.country = country || inferCountryFromIsin(cleanIsin, cleanCcy);
      }
      if (sec.category === 'SHARE' && (subCategory || description)) {
        sec.category = inferSecurityCategory(assetCategory, subCategory, description, sec.isin);
      }
    }

    if (cleanConid) conidToKey.set(cleanConid, key);
    if (cleanSym) {
      symbolToKey.set(`${cleanSym}:${cleanCcy}`, key);
      if (!symbolToKey.has(cleanSym)) symbolToKey.set(cleanSym, key);
    }
    return sec;
  };

  let hasDerivatives = false;

  for (const p of filteredPositions) {
    const assetCat = String(p.assetCategory || 'STK').toUpperCase();
    if (assetCat === 'CASH') continue;
    if (assetCat === 'OPT' || assetCat === 'FUT' || assetCat === 'CFD' || assetCat === 'WAR') {
      hasDerivatives = true;
    }
    const qty = num(p.position, 0);
    if (qty === 0) continue;
    const ccy = String(p.currency || baseCurrency).trim().toUpperCase();
    recordFx(ccy, p.fxRateToBase);

    const sec = registerOrGetSecurity({
      isin: p.isin,
      conid: p.conid,
      symbol: p.symbol,
      description: p.description,
      currency: ccy,
      assetCategory: assetCat,
      subCategory: p.subCategory,
    });
    sec.endQty = round4(sec.endQty + qty);
    const markPrice = num(p.markPrice, 0);
    const posVal = num(p.positionValue, markPrice * qty);
    sec.endUnitPrice = markPrice > 0 ? round4(markPrice) : qty !== 0 ? round4(posVal / qty) : 0;
    sec.endMarketValueNative = round2(sec.endMarketValueNative + posVal);
    sec.costBasisNative = round2(sec.costBasisNative + num(p.costBasisMoney, 0));
  }

  // 3. Trades (Mutations during tax year)
  const rawTrades = extractTagAttributes(xml, 'Trade').filter((t) => {
    const lvl = String(t.levelOfDetail || 'EXECUTION').toUpperCase();
    return !lvl || lvl === 'EXECUTION' || lvl === 'ORDER' || lvl === 'CLOSED_LOT';
  });

  // Deduplicate if both ORDER and EXECUTION are present: prefer EXECUTION
  const hasExecutionLevel = rawTrades.some(
    (t) => String(t.levelOfDetail || '').toUpperCase() === 'EXECUTION'
  );
  const effectiveTrades = hasExecutionLevel
    ? rawTrades.filter(
        (t) => !t.levelOfDetail || String(t.levelOfDetail).toUpperCase() === 'EXECUTION'
      )
    : rawTrades;

  let totalBuyVolumeBase = 0;
  let totalSellVolumeBase = 0;
  let totalRealizedPnlBase = 0;
  let totalCommissionsBase = 0;

  for (const t of effectiveTrades) {
    const assetCat = String(t.assetCategory || 'STK').toUpperCase();
    if (assetCat === 'CASH') continue; // FX spot conversions are not securities mutations
    if (assetCat === 'OPT' || assetCat === 'FUT' || assetCat === 'CFD' || assetCat === 'WAR') {
      hasDerivatives = true;
    }

    const tradeDate = formatIsoDate(t.tradeDate || t.dateTime);
    if (!tradeDate) continue;
    const ccy = String(t.currency || baseCurrency).trim().toUpperCase();
    recordFx(ccy, t.fxRateToBase);

    const rawQty = num(t.quantity, 0);
    if (rawQty === 0) continue;
    const side =
      String(t.buySell || '').toUpperCase().startsWith('S') || rawQty < 0 ? 'SELL' : 'BUY';
    const signedQty = side === 'SELL' ? -Math.abs(rawQty) : Math.abs(rawQty);
    const price = num(t.tradePrice, 0);
    const proceeds = num(t.proceeds, -signedQty * price);
    const fee = Math.abs(num(t.ibCommission, 0));
    const fx = num(t.fxRateToBase, ibkrFxToBase[ccy] || 1) || 1;
    const absValueNative = Math.abs(signedQty * price);

    if (side === 'BUY') totalBuyVolumeBase += absValueNative * fx;
    else totalSellVolumeBase += absValueNative * fx;
    totalRealizedPnlBase += num(t.fifoPnlRealized, 0) * fx;
    totalCommissionsBase += fee * fx;

    const sec = registerOrGetSecurity({
      isin: t.isin,
      conid: t.conid,
      symbol: t.symbol,
      description: t.description,
      currency: ccy,
      assetCategory: assetCat,
      subCategory: t.subCategory,
    });

    sec.mutations.push({
      date: tradeDate,
      type: side,
      quantity: round4(signedQty),
      unitPrice: round4(price),
      grossAmountNative: round2(Math.abs(proceeds) || absValueNative),
      feeNative: round2(fee),
      currency: ccy,
      tradeId: String(t.tradeID || t.ibExecID || '').trim(),
      description: side === 'BUY' ? 'Achat' : 'Vente',
    });
  }

  // 4. Corporate Actions (splits, mergers, spin-offs)
  const rawCorpActions = extractTagAttributes(xml, 'CorporateAction');
  for (const ca of rawCorpActions) {
    const qty = num(ca.quantity, 0);
    const date = formatIsoDate(ca.reportDate || ca.dateTime);
    if (!date || qty === 0) continue;
    const ccy = String(ca.currency || baseCurrency).trim().toUpperCase();
    const sec = registerOrGetSecurity({
      isin: ca.isin,
      conid: ca.conid,
      symbol: ca.symbol,
      description: ca.description,
      currency: ccy,
      assetCategory: ca.assetCategory || 'STK',
    });
    sec.mutations.push({
      date,
      type: 'CORPORATE_ACTION',
      quantity: round4(qty),
      unitPrice: 0,
      grossAmountNative: round2(Math.abs(num(ca.value, 0))),
      feeNative: 0,
      currency: ccy,
      tradeId: String(ca.actionID || '').trim(),
      description: String(ca.description || ca.type || 'Opération sur titre').slice(0, 60),
    });
  }

  // 5. Cash Transactions (Dividends, Payments in Lieu, Withholding Tax, Broker Interest, Other Fees)
  const rawCashTx = extractTagAttributes(xml, 'CashTransaction');
  const rawDividendEvents = [];
  const rawWhtEvents = [];
  const interestEvents = [];
  const totalFeesNativeByCcy = {};

  for (const ct of rawCashTx) {
    const lvl = String(ct.levelOfDetail || 'DETAIL').toUpperCase();
    if (lvl === 'SUMMARY') continue;

    const txType = String(ct.type || '').trim();
    const txTypeLower = txType.toLowerCase();
    const amount = num(ct.amount, 0);
    if (amount === 0) continue;

    const date = formatIsoDate(ct.dateTime || ct.reportDate || ct.settleDate);
    const ccy = String(ct.currency || baseCurrency).trim().toUpperCase();
    recordFx(ccy, ct.fxRateToBase);

    if (txTypeLower.includes('dividend') || txTypeLower.includes('payment in lieu')) {
      const sec = registerOrGetSecurity({
        isin: ct.isin,
        conid: ct.conid,
        symbol: ct.symbol,
        description: ct.description,
        currency: ccy,
        assetCategory: ct.assetCategory || 'STK',
      });
      rawDividendEvents.push({
        secKey: sec.key,
        date: date || periodTo,
        exDate: formatIsoDate(ct.exDate) || '',
        currency: ccy,
        grossNative: round2(amount),
        description: String(ct.description || txType).trim(),
        type: txTypeLower.includes('lieu') ? 'PIL' : 'DIVIDEND',
        fxRateToBase: num(ct.fxRateToBase, 0),
      });
    } else if (txTypeLower.includes('withholding tax')) {
      const sec = registerOrGetSecurity({
        isin: ct.isin,
        conid: ct.conid,
        symbol: ct.symbol,
        description: ct.description,
        currency: ccy,
        assetCategory: ct.assetCategory || 'STK',
      });
      rawWhtEvents.push({
        secKey: sec.key,
        date: date || periodTo,
        currency: ccy,
        amountNative: round2(amount), // negative in IBKR, positive if refund/adjustment
        description: String(ct.description || txType).trim(),
      });
    } else if (txTypeLower.includes('interest')) {
      interestEvents.push({
        date: date || periodTo,
        currency: ccy,
        amountNative: round2(amount),
        kind: amount >= 0 ? 'CREDIT_INTEREST' : 'DEBIT_INTEREST',
        description: String(ct.description || txType).trim(),
      });
    } else if (txTypeLower.includes('fee')) {
      totalFeesNativeByCcy[ccy] = round2((totalFeesNativeByCcy[ccy] || 0) + Math.abs(amount));
    }
  }

  // Pair Withholding Tax events with their matching Dividend events (by secKey + currency + date)
  const unmatchedWht = [...rawWhtEvents];
  for (const div of rawDividendEvents) {
    let matchedWhtNative = 0;
    for (let i = unmatchedWht.length - 1; i >= 0; i -= 1) {
      const w = unmatchedWht[i];
      if (w.secKey === div.secKey && w.currency === div.currency && w.date === div.date) {
        matchedWhtNative = round2(matchedWhtNative + -w.amountNative);
        unmatchedWht.splice(i, 1);
      }
    }
    const sec = securitiesMap.get(div.secKey);
    if (sec) {
      // Preserve payment-date CHF FX rate when baseCurrency is CHF and IBKR supplied fxRateToBase
      const paymentFxToChf =
        div.currency === 'CHF'
          ? 1
          : baseCurrency === 'CHF' && div.fxRateToBase > 0
          ? round4(div.fxRateToBase)
          : null;
      sec.dividends.push({
        id: `${sec.key}:${div.date}:${sec.dividends.length}`,
        date: div.date,
        exDate: div.exDate,
        currency: div.currency,
        grossNative: div.grossNative,
        withholdingNative: round2(Math.max(0, matchedWhtNative)),
        paymentFxToChf,
        description: div.description,
        type: div.type,
        isImputed: false,
      });
    }
  }

  // Fallback for WHT events with slightly different settlement dates: attach to same secKey + currency
  for (const w of unmatchedWht) {
    const sec = securitiesMap.get(w.secKey);
    if (!sec) continue;
    const sameCcyDiv = sec.dividends.find((d) => d.currency === w.currency);
    if (sameCcyDiv) {
      sameCcyDiv.withholdingNative = round2(Math.max(0, sameCcyDiv.withholdingNative + -w.amountNative));
    }
  }

  // Reconstruct Jan 1 opening quantity for every security:
  // endQty = openQty + sum(mutations.quantity) => openQty = endQty - sum(mutations.quantity)
  for (const sec of securitiesMap.values()) {
    sec.mutations.sort((a, b) => a.date.localeCompare(b.date));
    sec.dividends.sort((a, b) => a.date.localeCompare(b.date));
    const netDelta = sec.mutations.reduce((sum, m) => sum + num(m.quantity, 0), 0);
    const rawOpen = round4(sec.endQty - netDelta);
    sec.openQty = Math.abs(rawOpen) < 0.0001 ? 0 : Math.max(0, rawOpen);
    sec.likelyAccumulatingEtf =
      sec.category === 'FUND' &&
      (sec.country === 'IE' || sec.country === 'LU' || /\bACC\b/i.test(sec.name)) &&
      sec.dividends.length === 0 &&
      (sec.endQty > 0 || sec.openQty > 0);
  }

  // Extract NAV at start/end of year for Circular 36 turnover ratio
  const eqRows = extractTagAttributes(xml, 'EquitySummaryByReportDateInBase');
  const changeNavRows = extractTagAttributes(xml, 'ChangeInNAV');
  let startNavBase = 0;
  let endNavBase = 0;
  if (changeNavRows.length > 0) {
    startNavBase = num(changeNavRows[0].startingValue, 0);
    endNavBase = num(changeNavRows[changeNavRows.length - 1].endingValue, 0);
  } else if (eqRows.length > 0) {
    const sorted = [...eqRows].sort((a, b) =>
      String(a.reportDate || '').localeCompare(String(b.reportDate || ''))
    );
    startNavBase = num(sorted[0].total, 0);
    endNavBase = num(sorted[sorted.length - 1].total, 0);
  }

  // Convert IBKR fxToBase into best-effort CHF rates if CHF is known
  const chfPerBase =
    baseCurrency === 'CHF'
      ? 1
      : ibkrFxToBase.CHF && ibkrFxToBase.CHF > 0
      ? 1 / ibkrFxToBase.CHF
      : 0.9;

  const inferredRatesToChf = { CHF: 1 };
  for (const [ccy, fxToBase] of Object.entries(ibkrFxToBase)) {
    if (ccy === 'CHF') {
      inferredRatesToChf.CHF = 1;
    } else {
      inferredRatesToChf[ccy] = round4(fxToBase * chfPerBase);
    }
  }
  if (!inferredRatesToChf.USD) inferredRatesToChf.USD = 0.9;
  if (!inferredRatesToChf.EUR) inferredRatesToChf.EUR = 0.94;

  // Build cash accounts list (merge CashReportCurrency + any interest-only currencies)
  const cashAccounts = [];
  const seenCashCcys = new Set();
  for (const row of cashByCurrency.values()) {
    seenCashCcys.add(row.currency);
    const ccyInterest = interestEvents.filter((e) => e.currency === row.currency);
    const creditInt =
      ccyInterest.length > 0
        ? round2(ccyInterest.filter((e) => e.amountNative > 0).reduce((s, e) => s + e.amountNative, 0))
        : row.brokerInterest > 0
        ? row.brokerInterest
        : 0;
    const debitInt =
      ccyInterest.length > 0
        ? round2(
            Math.abs(ccyInterest.filter((e) => e.amountNative < 0).reduce((s, e) => s + e.amountNative, 0))
          )
        : row.brokerInterest < 0
        ? Math.abs(row.brokerInterest)
        : 0;

    cashAccounts.push({
      id: `${accountId}-${row.currency}`,
      accountName: `Interactive Brokers - Compte ${row.currency}`,
      currency: row.currency,
      startingBalanceNative: row.startingCash,
      endingBalanceNative: row.endingCash,
      creditInterestNative: creditInt,
      debitInterestNative: debitInt,
    });
  }

  for (const ev of interestEvents) {
    if (seenCashCcys.has(ev.currency)) continue;
    seenCashCcys.add(ev.currency);
    cashAccounts.push({
      id: `${accountId}-${ev.currency}`,
      accountName: `Interactive Brokers - Compte ${ev.currency}`,
      currency: ev.currency,
      startingBalanceNative: 0,
      endingBalanceNative: 0,
      creditInterestNative: ev.amountNative > 0 ? ev.amountNative : 0,
      debitInterestNative: ev.amountNative < 0 ? Math.abs(ev.amountNative) : 0,
    });
  }
  cashAccounts.sort((a, b) => a.currency.localeCompare(b.currency));

  const rawDataset = {
    taxYear,
    periodFrom,
    periodTo,
    canton: String(options.canton || 'VD').toUpperCase(),
    accountId,
    baseCurrency,
    institutionName: 'Interactive Brokers',
    client: {
      name: clientName || 'Contribuable',
      firstName: options.firstName || '',
      lastName: options.lastName || '',
      clientNumber: accountId,
    },
    inferredRatesToChf,
    fxSource: 'ibkr',
    fxRateDate: periodTo,
    cashAccounts,
    securities: Array.from(securitiesMap.values()).sort((a, b) =>
      `${a.country}:${a.symbol}`.localeCompare(`${b.country}:${b.symbol}`)
    ),
    interestEvents,
    otherFeesNativeByCcy: totalFeesNativeByCcy,
    statsRaw: {
      startNavBase: round2(startNavBase),
      endNavBase: round2(endNavBase),
      totalBuyVolumeBase: round2(totalBuyVolumeBase),
      totalSellVolumeBase: round2(totalSellVolumeBase),
      totalRealizedPnlBase: round2(totalRealizedPnlBase),
      totalCommissionsBase: round2(totalCommissionsBase),
      hasDerivatives,
      totalTradesCount: effectiveTrades.length,
    },
  };

  return recomputeVaudTaxStatement(rawDataset, {
    fxRatesToChf: options.fxRatesToChf || inferredRatesToChf,
    fxSource: options.fxSource || 'ibkr',
    fxRateDate: options.fxRateDate || periodTo,
    overrides: options.overrides || {},
  });
}

/**
 * Recomputes all CHF tax values, Column A/B totals, DA-1 / R-US totals, liabilities,
 * and Circular 36 checks whenever FX rates, client metadata, or per-ISIN ICTax overrides change.
 */
export function recomputeVaudTaxStatement(
  dataset,
  {
    fxRatesToChf = null,
    fxSource = null,
    fxRateDate = null,
    overrides = {},
    client = null,
    canton = null,
  } = {}
) {
  const mergedFx = {
    CHF: 1,
    ...(dataset.inferredRatesToChf || {}),
    ...(dataset.fxRatesToChf || {}),
    ...(fxRatesToChf || {}),
  };
  mergedFx.CHF = 1;

  const rateFor = (ccy) => {
    const code = String(ccy || 'CHF').trim().toUpperCase();
    const r = Number(mergedFx[code]);
    return Number.isFinite(r) && r > 0 ? r : 1;
  };

  // Recompute Cash Accounts & Liabilities
  const bankAccounts = [];
  const liabilities = [];
  let totalCashTaxValueChf = 0;
  let totalCashGrossRevenueAChf = 0;
  let totalCashGrossRevenueBChf = 0;
  let totalLiabilitiesChf = 0;
  let totalDebitInterestChf = 0;

  for (const acc of dataset.cashAccounts || []) {
    const fx = rateFor(acc.currency);
    const balNative = round2(acc.endingBalanceNative);
    const balChf = round2(balNative * fx);
    const creditIntChf = round2(Math.max(0, num(acc.creditInterestNative, 0)) * fx);
    const debitIntChf = round2(Math.max(0, num(acc.debitInterestNative, 0)) * fx);

    if (balNative >= 0) {
      totalCashTaxValueChf = round2(totalCashTaxValueChf + balChf);
      // IBKR is a foreign broker: bank interest is without Swiss Impôt anticipé (Colonne B)
      totalCashGrossRevenueBChf = round2(totalCashGrossRevenueBChf + creditIntChf);
      bankAccounts.push({
        ...acc,
        fxRateToChf: round4(fx),
        taxValueChf: balChf,
        creditInterestChf: creditIntChf,
        debitInterestChf: debitIntChf,
        grossRevenueAChf: 0,
        grossRevenueBChf: creditIntChf,
        withHoldingTaxClaimChf: 0,
      });
    } else {
      const debtNative = round2(Math.abs(balNative));
      const debtChf = round2(Math.abs(balChf));
      totalLiabilitiesChf = round2(totalLiabilitiesChf + debtChf);
      liabilities.push({
        id: `${acc.id}-DEBT`,
        name: `Interactive Brokers - Solde débiteur (Marge ${acc.currency})`,
        currency: acc.currency,
        balanceNative: debtNative,
        fxRateToChf: round4(fx),
        taxValueChf: debtChf,
        interestNative: round2(Math.max(0, num(acc.debitInterestNative, 0))),
        interestChf: debitIntChf,
      });
    }
    if (debitIntChf > 0) {
      totalDebitInterestChf = round2(totalDebitInterestChf + debitIntChf);
      // If account ended >= 0 but incurred margin interest during the year, still record interest liability
      if (balNative >= 0) {
        liabilities.push({
          id: `${acc.id}-INT`,
          name: `Interactive Brokers - Intérêts débiteurs (${acc.currency})`,
          currency: acc.currency,
          balanceNative: 0,
          fxRateToChf: round4(fx),
          taxValueChf: 0,
          interestNative: round2(Math.max(0, num(acc.debitInterestNative, 0))),
          interestChf: debitIntChf,
        });
      }
    }
  }

  // Recompute Securities & Dividends
  let totalSecTaxValueChf = 0;
  let totalSecGrossRevenueAChf = 0;
  let totalSecGrossRevenueBChf = 0;
  let totalWithHoldingTaxClaimChf = 0;
  let totalDa1TaxCreditChf = 0;
  let totalRusAdditionalChf = 0;
  let totalNonRecoverableTaxChf = 0;
  let totalImputedDividendChf = 0;
  let accumulatingEtfWarningCount = 0;

  const computedSecurities = (dataset.securities || []).map((sec) => {
    const ov = (overrides && (overrides[sec.key] || overrides[sec.isin])) || {};
    const valor = ov.valor !== undefined ? String(ov.valor).trim() : sec.valor || '';
    const country = ov.country ? String(ov.country).trim().toUpperCase() : sec.country;
    const category = ov.category ? String(ov.category).trim().toUpperCase() : sec.category;
    const endUnitPrice =
      ov.endUnitPrice !== undefined &&
      ov.endUnitPrice !== '' &&
      Number.isFinite(Number(ov.endUnitPrice))
        ? round4(Number(ov.endUnitPrice))
        : round4(sec.endUnitPrice);
    const imputedDividendChf =
      ov.imputedDividendChf !== undefined &&
      ov.imputedDividendChf !== '' &&
      Number.isFinite(Number(ov.imputedDividendChf))
        ? round2(Math.max(0, Number(ov.imputedDividendChf)))
        : round2(Math.max(0, num(sec.imputedDividendChf, 0)));

    const fx = rateFor(sec.currency);
    const endValueNative = round2(sec.endQty * endUnitPrice);
    const taxValueChf = round2(endValueNative * fx);
    totalSecTaxValueChf = round2(totalSecTaxValueChf + taxValueChf);

    let secGrossA = 0;
    let secGrossB = 0;
    let secWhtClaim = 0;
    let secDa1 = 0;
    let secRus = 0;
    let secNonRec = 0;

    const computedDividends = (sec.dividends || [])
      .filter((d) => !d.isImputed)
      .map((d) => {
        const divCcy = String(d.currency || sec.currency || 'CHF').toUpperCase();
        // Swiss ESTV rules convert dividends at the payment-date FX rate when available;
        // fall back to year-end rate if payment-date CHF rate was not supplied.
        const usePaymentFx =
          divCcy !== 'CHF' &&
          Number.isFinite(Number(d.paymentFxToChf)) &&
          Number(d.paymentFxToChf) > 0 &&
          !(fxRatesToChf && fxSource === 'manual');
        const divFx = usePaymentFx ? Number(d.paymentFxToChf) : rateFor(divCcy);
        const grossChf = round2(d.grossNative * divFx);
        const whtChf = round2(d.withholdingNative * divFx);
        const classified = classifyDividendTax({ country, grossChf, withholdingChf: whtChf });

        secGrossA = round2(secGrossA + classified.grossRevenueA);
        secGrossB = round2(secGrossB + classified.grossRevenueB);
        secWhtClaim = round2(secWhtClaim + classified.withHoldingTaxClaim);
        secDa1 = round2(secDa1 + classified.da1TaxCredit);
        secRus = round2(secRus + classified.rusAdditionalWithholding);
        secNonRec = round2(secNonRec + classified.nonRecoverableTax);

        return {
          ...d,
          fxRateToChf: round4(divFx),
          grossChf,
          withholdingChf: whtChf,
          ...classified,
        };
      });

    // Add ICTax imputed taxable income for accumulating ETFs (or manual taxable distribution)
    if (imputedDividendChf > 0) {
      const classifiedImp = classifyDividendTax({
        country,
        grossChf: imputedDividendChf,
        withholdingChf: 0,
      });
      secGrossA = round2(secGrossA + classifiedImp.grossRevenueA);
      secGrossB = round2(secGrossB + classifiedImp.grossRevenueB);
      totalImputedDividendChf = round2(totalImputedDividendChf + imputedDividendChf);
      computedDividends.push({
        id: `${sec.key}:imputed:${dataset.taxYear}`,
        date: `${dataset.taxYear}-12-31`,
        exDate: `${dataset.taxYear}-12-31`,
        currency: 'CHF',
        grossNative: imputedDividendChf,
        withholdingNative: 0,
        fxRateToChf: 1,
        grossChf: imputedDividendChf,
        withholdingChf: 0,
        description: 'Revenu imposable ICTax (ETF capitalisant)',
        type: 'ICTAX_IMPUTED',
        isImputed: true,
        ...classifiedImp,
      });
    }

    totalSecGrossRevenueAChf = round2(totalSecGrossRevenueAChf + secGrossA);
    totalSecGrossRevenueBChf = round2(totalSecGrossRevenueBChf + secGrossB);
    totalWithHoldingTaxClaimChf = round2(totalWithHoldingTaxClaimChf + secWhtClaim);
    totalDa1TaxCreditChf = round2(totalDa1TaxCreditChf + secDa1);
    totalRusAdditionalChf = round2(totalRusAdditionalChf + secRus);
    totalNonRecoverableTaxChf = round2(totalNonRecoverableTaxChf + secNonRec);

    const needsIctaxCheck = Boolean(sec.likelyAccumulatingEtf) && imputedDividendChf <= 0;
    if (needsIctaxCheck) accumulatingEtfWarningCount += 1;

    return {
      ...sec,
      valor,
      country,
      category,
      endUnitPrice,
      endMarketValueNative: endValueNative,
      fxRateToChf: round4(fx),
      taxValueChf,
      imputedDividendChf,
      needsIctaxCheck,
      grossRevenueAChf: secGrossA,
      grossRevenueBChf: secGrossB,
      totalGrossRevenueChf: round2(secGrossA + secGrossB),
      withHoldingTaxClaimChf: secWhtClaim,
      da1TaxCreditChf: secDa1,
      rusAdditionalWithholdingChf: secRus,
      nonRecoverableTaxChf: secNonRec,
      dividends: computedDividends,
    };
  });

  // Totals
  const totalTaxValueChf = round2(totalCashTaxValueChf + totalSecTaxValueChf);
  const totalGrossRevenueAChf = round2(totalCashGrossRevenueAChf + totalSecGrossRevenueAChf);
  const totalGrossRevenueBChf = round2(totalCashGrossRevenueBChf + totalSecGrossRevenueBChf);
  const totalGrossRevenueChf = round2(totalGrossRevenueAChf + totalGrossRevenueBChf);
  const netWealthChf = round2(totalTaxValueChf - totalLiabilitiesChf);

  // ESTV Circular 36 Safe-Harbor Evaluation
  const baseToChf = rateFor(dataset.baseCurrency);
  const rawStats = dataset.statsRaw || {};
  const startNavChf = round2(num(rawStats.startNavBase, 0) * baseToChf) || totalTaxValueChf;
  const totalTurnoverChf = round2(
    (num(rawStats.totalBuyVolumeBase, 0) + num(rawStats.totalSellVolumeBase, 0)) * baseToChf
  );
  const turnoverMultiple = startNavChf > 0 ? round2(totalTurnoverChf / startNavChf) : 0;
  const realizedPnlChf = round2(num(rawStats.totalRealizedPnlBase, 0) * baseToChf);
  const commissionsChf = round2(num(rawStats.totalCommissionsBase, 0) * baseToChf);

  // Check if any position had both BUY and SELL within < 180 days during the year
  let shortHoldCount = 0;
  for (const sec of computedSecurities) {
    const buys = sec.mutations.filter((m) => m.type === 'BUY');
    const sells = sec.mutations.filter((m) => m.type === 'SELL');
    if (buys.length > 0 && sells.length > 0) {
      const firstBuy = new Date(`${buys[0].date}T00:00:00Z`).getTime();
      const lastSell = new Date(`${sells[sells.length - 1].date}T00:00:00Z`).getTime();
      if (Number.isFinite(firstBuy) && Number.isFinite(lastSell)) {
        const days = Math.round((lastSell - firstBuy) / 86400000);
        if (days >= 0 && days < 180) shortHoldCount += 1;
      }
    }
  }

  const circular36 = {
    holdingPeriodSafe: shortHoldCount === 0,
    shortHoldCount,
    turnoverSafe: turnoverMultiple <= 5,
    turnoverMultiple,
    totalTurnoverChf,
    startNavChf,
    noMarginFundingSafe: totalDebitInterestChf <= totalGrossRevenueChf,
    totalDebitInterestChf,
    noDerivativesSafe: !rawStats.hasDerivatives,
    realizedPnlChf,
    commissionsChf,
    allCriteriaSafe:
      shortHoldCount === 0 &&
      turnoverMultiple <= 5 &&
      totalDebitInterestChf <= totalGrossRevenueChf &&
      !rawStats.hasDerivatives,
  };

  return {
    ...dataset,
    canton: canton ? String(canton).toUpperCase() : dataset.canton || 'VD',
    client: client ? { ...dataset.client, ...client } : dataset.client,
    fxRatesToChf: mergedFx,
    fxSource: fxSource || dataset.fxSource || 'ibkr',
    fxRateDate: fxRateDate || dataset.fxRateDate || dataset.periodTo,
    bankAccounts,
    liabilities,
    securities: computedSecurities,
    summary: {
      totalCashTaxValueChf,
      totalSecTaxValueChf,
      totalTaxValueChf,
      totalLiabilitiesChf,
      netWealthChf,
      totalDebitInterestChf,
      totalGrossRevenueAChf,
      totalGrossRevenueBChf,
      totalGrossRevenueChf,
      totalWithHoldingTaxClaimChf,
      totalDa1TaxCreditChf,
      totalRusAdditionalChf,
      totalNonRecoverableTaxChf,
      totalImputedDividendChf,
      da1Eligible: totalDa1TaxCreditChf >= 100, // Swiss DA-1 minimum claim threshold is CHF 100
      securitiesCount: computedSecurities.length,
      openSecuritiesCount: computedSecurities.filter((s) => s.endQty > 0).length,
      dividendsCount: computedSecurities.reduce((s, x) => s + x.dividends.length, 0),
      mutationsCount: computedSecurities.reduce((s, x) => s + x.mutations.length, 0),
      accumulatingEtfWarningCount,
    },
    circular36,
  };
}

/**
 * Generates a realistic Swiss/Vaud sample Full-Year IBKR Flex XML statement
 * (CHF + USD cash, Swiss stock NESN with 35% IA, US stock AAPL with 15% US WHT for DA-1,
 * Irish Accumulating UCITS ETF CSPX, and closed NVDA swing trade).
 */
export function buildSampleVaudIbkrFlexXml(taxYear = new Date().getFullYear() - 1) {
  const y = Number(taxYear) || 2025;
  return `<?xml version="1.0" encoding="UTF-8"?>
<FlexQueryResponse queryName="VaudTax_FullYear_Sample" type="AF">
  <FlexStatements count="1">
    <FlexStatement accountId="U12345678" fromDate="${y}0101" toDate="${y}1231" period="LastCalendarYear" whenGenerated="${y + 1}0115;090000">
      <AccountInformation accountId="U12345678" currency="CHF" name="Jean Dupont" />
      <ChangeInNAV startingValue="85000.00" endingValue="112450.00" />
      <CashReport>
        <CashReportCurrency currency="CHF" fxRateToBase="1" startingCash="12000.00" endingCash="14500.00" brokerInterest="42.50" toDate="${y}1231" />
        <CashReportCurrency currency="USD" fxRateToBase="0.9065" startingCash="8000.00" endingCash="6250.00" brokerInterest="115.20" toDate="${y}1231" />
      </CashReport>
      <OpenPositions>
        <OpenPosition accountId="U12345678" assetCategory="STK" subCategory="COMMON" symbol="NESN" description="NESTLE SA-REG" isin="CH0038863350" conid="4815747" currency="CHF" fxRateToBase="1" position="120" markPrice="74.88" positionValue="8985.60" costBasisMoney="10200.00" reportDate="${y}1231" levelOfDetail="SUMMARY" />
        <OpenPosition accountId="U12345678" assetCategory="STK" subCategory="COMMON" symbol="AAPL" description="APPLE INC" isin="US0378331005" conid="265598" currency="USD" fxRateToBase="0.9065" position="150" markPrice="250.42" positionValue="37563.00" costBasisMoney="28500.00" reportDate="${y}1231" levelOfDetail="SUMMARY" />
        <OpenPosition accountId="U12345678" assetCategory="STK" subCategory="ETF" symbol="CSPX" description="ISHARES CORE S&amp;P 500 UCITS ETF USD (ACC)" isin="IE00B5BMR087" conid="75776072" currency="USD" fxRateToBase="0.9065" position="80" markPrice="628.50" positionValue="50280.00" costBasisMoney="41000.00" reportDate="${y}1231" levelOfDetail="SUMMARY" />
      </OpenPositions>
      <Trades>
        <Trade accountId="U12345678" assetCategory="STK" subCategory="COMMON" symbol="NESN" description="NESTLE SA-REG" isin="CH0038863350" conid="4815747" currency="CHF" fxRateToBase="1" tradeDate="${y}0312" buySell="BUY" quantity="20" tradePrice="84.50" proceeds="-1690.00" ibCommission="-2.50" fifoPnlRealized="0" tradeID="T1001" levelOfDetail="EXECUTION" />
        <Trade accountId="U12345678" assetCategory="STK" subCategory="COMMON" symbol="AAPL" description="APPLE INC" isin="US0378331005" conid="265598" currency="USD" fxRateToBase="0.8920" tradeDate="${y}0418" buySell="BUY" quantity="50" tradePrice="172.00" proceeds="-8600.00" ibCommission="-1.00" fifoPnlRealized="0" tradeID="T1002" levelOfDetail="EXECUTION" />
        <Trade accountId="U12345678" assetCategory="STK" subCategory="ETF" symbol="CSPX" description="ISHARES CORE S&amp;P 500 UCITS ETF USD (ACC)" isin="IE00B5BMR087" conid="75776072" currency="USD" fxRateToBase="0.8850" tradeDate="${y}0605" buySell="BUY" quantity="20" tradePrice="555.00" proceeds="-11100.00" ibCommission="-4.20" fifoPnlRealized="0" tradeID="T1003" levelOfDetail="EXECUTION" />
        <Trade accountId="U12345678" assetCategory="STK" subCategory="COMMON" symbol="NVDA" description="NVIDIA CORP" isin="US67066G1040" conid="4815748" currency="USD" fxRateToBase="0.8950" tradeDate="${y}0210" buySell="BUY" quantity="80" tradePrice="95.00" proceeds="-7600.00" ibCommission="-1.00" fifoPnlRealized="0" tradeID="T1004" levelOfDetail="EXECUTION" />
        <Trade accountId="U12345678" assetCategory="STK" subCategory="COMMON" symbol="NVDA" description="NVIDIA CORP" isin="US67066G1040" conid="4815748" currency="USD" fxRateToBase="0.8780" tradeDate="${y}1015" buySell="SELL" quantity="-80" tradePrice="134.50" proceeds="10760.00" ibCommission="-1.15" fifoPnlRealized="3157.85" tradeID="T1005" levelOfDetail="EXECUTION" />
      </Trades>
      <CashTransactions>
        <CashTransaction accountId="U12345678" assetCategory="STK" symbol="NESN" description="NESN(CH0038863350) CASH DIVIDEND CHF 3.00 PER SHARE" isin="CH0038863350" conid="4815747" currency="CHF" fxRateToBase="1" dateTime="${y}0424" amount="360.00" type="Dividends" levelOfDetail="DETAIL" />
        <CashTransaction accountId="U12345678" assetCategory="STK" symbol="NESN" description="NESN(CH0038863350) CASH DIVIDEND - CH TAX 35%" isin="CH0038863350" conid="4815747" currency="CHF" fxRateToBase="1" dateTime="${y}0424" amount="-126.00" type="Withholding Tax" levelOfDetail="DETAIL" />
        <CashTransaction accountId="U12345678" assetCategory="STK" symbol="AAPL" description="AAPL(US0378331005) CASH DIVIDEND USD 0.25 PER SHARE" isin="US0378331005" conid="265598" currency="USD" fxRateToBase="0.9010" dateTime="${y}0516" amount="37.50" type="Dividends" levelOfDetail="DETAIL" />
        <CashTransaction accountId="U12345678" assetCategory="STK" symbol="AAPL" description="AAPL(US0378331005) US TAX 15%" isin="US0378331005" conid="265598" currency="USD" fxRateToBase="0.9010" dateTime="${y}0516" amount="-5.63" type="Withholding Tax" levelOfDetail="DETAIL" />
        <CashTransaction accountId="U12345678" assetCategory="STK" symbol="AAPL" description="AAPL(US0378331005) CASH DIVIDEND USD 0.25 PER SHARE" isin="US0378331005" conid="265598" currency="USD" fxRateToBase="0.8850" dateTime="${y}1114" amount="37.50" type="Dividends" levelOfDetail="DETAIL" />
        <CashTransaction accountId="U12345678" assetCategory="STK" symbol="AAPL" description="AAPL(US0378331005) US TAX 15%" isin="US0378331005" conid="265598" currency="USD" fxRateToBase="0.8850" dateTime="${y}1114" amount="-5.63" type="Withholding Tax" levelOfDetail="DETAIL" />
        <CashTransaction accountId="U12345678" currency="CHF" fxRateToBase="1" dateTime="${y}1205" amount="42.50" type="Broker Interest Received" description="CHF Credit Interest" levelOfDetail="DETAIL" />
        <CashTransaction accountId="U12345678" currency="USD" fxRateToBase="0.9065" dateTime="${y}1205" amount="115.20" type="Broker Interest Received" description="USD Credit Interest" levelOfDetail="DETAIL" />
      </CashTransactions>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`;
}
