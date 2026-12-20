import { calcPlannedRiskUsd } from '../routes/trades.js';
import { getFxRate, normalizeCurrency, searchTickers } from './marketData.js';

const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
const isinCache = new Map();

function parseIdSet(raw) {
  if (!raw) return new Set();
  return new Set(
    String(raw)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

/**
 * Strips UTF-8 BOM, detects delimiter (comma, semicolon, or tab),
 * and parses RFC-4180 CSV rows including quoted fields & embedded newlines.
 */
export function parseCsvText(rawText) {
  const text = String(rawText || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  if (!text.trim()) {
    return { delimiter: ',', rows: [] };
  }

  const delimiter = detectCsvDelimiter(text);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c !== '')) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((c) => c !== '')) {
    rows.push(row);
  }

  return { delimiter, rows };
}

function detectCsvDelimiter(text) {
  const candidates = [',', ';', '\t'];
  const sampleLines = text.split('\n').filter((l) => l.trim().length > 0).slice(0, 15);
  const scores = new Map(candidates.map((d) => [d, 0]));

  for (const line of sampleLines) {
    let inQuotes = false;
    const lineCounts = new Map(candidates.map((d) => [d, 0]));
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (!inQuotes && lineCounts.has(ch)) {
        lineCounts.set(ch, lineCounts.get(ch) + 1);
      }
    }
    for (const d of candidates) {
      scores.set(d, scores.get(d) + lineCounts.get(d));
    }
  }

  let best = ',';
  let bestScore = scores.get(',') || 0;
  for (const d of [';', '\t']) {
    const s = scores.get(d) || 0;
    if (s > bestScore) {
      best = d;
      bestScore = s;
    }
  }
  return best;
}

export function parseLocalizedNumber(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;

  let s = String(raw).trim();
  if (!s || s === '-' || s === '--' || s === 'N/A' || s === 'null') return null;

  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1).trim();
  }

  s = s.replace(/[$€£¥₹CHFUSDEURGBPJPY\s\u00A0']/gi, '');
  if (!s) return null;

  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }

  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');

  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      // European: 1.234,56
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      // US: 1,234.56
      s = s.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    if (/^\d{1,3}(,\d{3})+$/.test(s)) {
      s = s.replace(/,/g, '');
    } else {
      s = s.replace(',', '.');
    }
  } else if (lastDot !== -1 && /^\d{1,3}(\.\d{3}){2,}$/.test(s)) {
    s = s.replace(/\./g, '');
  }

  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

const MONTH_MAP = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

export function parseFlexibleDate(raw, { preferDayFirst = false } = {}) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;

  // YYYY-MM-DD[T| |;HH:MM[:SS]]
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ;](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) {
    const isoDate = `${m[1]}-${m[2]}-${m[3]}`;
    const time = m[4] ? `${m[4]}:${m[5]}:${m[6] || '00'}` : '00:00:00';
    return { isoDate, sortKey: `${isoDate}T${time}` };
  }

  // YYYYMMDD[;HHMMSS]
  m = /^(\d{4})(\d{2})(\d{2})(?:[T ;](\d{2})(\d{2})(\d{2})?)?/.exec(s);
  if (m) {
    const isoDate = `${m[1]}-${m[2]}-${m[3]}`;
    const time = m[4] ? `${m[4]}:${m[5]}:${m[6] || '00'}` : '00:00:00';
    return { isoDate, sortKey: `${isoDate}T${time}` };
  }

  // DD-MM-YYYY [HH:MM[:SS]] (common in Swissquote exports)
  m = /^(\d{1,2})-(\d{1,2})-(\d{4})(?:[T ;,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) {
    const first = Number(m[1]);
    const second = Number(m[2]);
    let dayFirst = preferDayFirst;
    if (first > 12) dayFirst = true;
    else if (second > 12) dayFirst = false;

    const dd = String(dayFirst ? first : second).padStart(2, '0');
    const mm = String(dayFirst ? second : first).padStart(2, '0');
    const isoDate = `${m[3]}-${mm}-${dd}`;
    const time = m[4] ? `${m[4].padStart(2, '0')}:${m[5]}:${m[6] || '00'}` : '00:00:00';
    return { isoDate, sortKey: `${isoDate}T${time}` };
  }

  // DD.MM.YYYY [HH:MM[:SS]]
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[T ;,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) {
    const dd = m[1].padStart(2, '0');
    const mm = m[2].padStart(2, '0');
    const yyyy = m[3];
    const isoDate = `${yyyy}-${mm}-${dd}`;
    const time = m[4] ? `${m[4].padStart(2, '0')}:${m[5]}:${m[6] || '00'}` : '00:00:00';
    return { isoDate, sortKey: `${isoDate}T${time}` };
  }

  // YYYY/MM/DD
  m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})(?:[T ;]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) {
    const isoDate = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    const time = m[4] ? `${m[4].padStart(2, '0')}:${m[5]}:${m[6] || '00'}` : '00:00:00';
    return { isoDate, sortKey: `${isoDate}T${time}` };
  }

  // DD/MM/YYYY or MM/DD/YYYY
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[T ;,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) {
    const first = Number(m[1]);
    const second = Number(m[2]);
    let dayFirst = preferDayFirst;
    if (first > 12) dayFirst = true;
    else if (second > 12) dayFirst = false;

    const dd = String(dayFirst ? first : second).padStart(2, '0');
    const mm = String(dayFirst ? second : first).padStart(2, '0');
    const isoDate = `${m[3]}-${mm}-${dd}`;
    const time = m[4] ? `${m[4].padStart(2, '0')}:${m[5]}:${m[6] || '00'}` : '00:00:00';
    return { isoDate, sortKey: `${isoDate}T${time}` };
  }

  // 12-Mar-2026 or 12 Mar 2026
  m = /^(\d{1,2})[\s-]([A-Za-z]{3})[\s-](\d{4})/.exec(s);
  if (m && MONTH_MAP[m[2].toLowerCase()]) {
    const isoDate = `${m[3]}-${MONTH_MAP[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}`;
    return { isoDate, sortKey: `${isoDate}T00:00:00` };
  }

  return null;
}

function normHeader(h) {
  return String(h || '')
    .toLowerCase()
    .replace(/[\s_./()-]+/g, ' ')
    .trim();
}

function findHeader(headers, candidates, usedSet = null) {
  const normalized = headers.map((h) => ({ raw: h, norm: normHeader(h) }));

  for (const cand of candidates) {
    const cNorm = normHeader(cand);
    const exact = normalized.find((h) => h.norm === cNorm && (!usedSet || !usedSet.has(h.raw)));
    if (exact) return exact.raw;
  }

  for (const cand of candidates) {
    const cNorm = normHeader(cand);
    if (cNorm.length < 3) continue;
    const partial = normalized.find(
      (h) =>
        (!usedSet || !usedSet.has(h.raw)) &&
        (h.norm.includes(cNorm) || (h.norm.length >= 3 && cNorm.includes(h.norm)))
    );
    if (partial) return partial.raw;
  }

  return '';
}

function buildRowObject(headers, values) {
  const obj = {};
  for (let i = 0; i < headers.length; i += 1) {
    const key = headers[i];
    if (key) obj[key] = values[i] ?? '';
  }
  return obj;
}

function isIbkrActivityStatement(rows) {
  let hasHeaderTag = false;
  let hasTradesSection = false;
  for (const r of rows.slice(0, 120)) {
    const c0 = normHeader(r[0]);
    const c1 = normHeader(r[1]);
    if (c1 === 'header' || c1 === 'data') hasHeaderTag = true;
    if ((c0 === 'trades' || c0 === 'transaktionen') && (c1 === 'header' || c1 === 'data')) {
      hasTradesSection = true;
    }
  }
  return hasHeaderTag && hasTradesSection;
}

function parseIbkrActivityStatement(rows, defaultBaseCurrency) {
  let baseCurrency = defaultBaseCurrency;
  let accountHeaders = [];
  let tradeHeaders = [];
  const rawTradeObjs = [];

  for (const r of rows) {
    const section = normHeader(r[0]);
    const rowKind = normHeader(r[1]);

    if (section === 'account information' || section === 'kontoinformationen') {
      if (rowKind === 'header') {
        accountHeaders = r.slice(2);
      } else if (rowKind === 'data') {
        const obj = buildRowObject(accountHeaders, r.slice(2));
        const fieldName = normHeader(obj[accountHeaders[0]] || '');
        const fieldVal = String(obj[accountHeaders[1]] || '').trim().toUpperCase();
        if (
          (fieldName.includes('base currency') || fieldName.includes('basiswährung')) &&
          /^[A-Z]{3}$/.test(fieldVal)
        ) {
          baseCurrency = fieldVal;
        }
      }
      continue;
    }

    if (section === 'trades' || section === 'transaktionen') {
      if (rowKind === 'header') {
        tradeHeaders = r.slice(2);
      } else if (rowKind === 'data' && tradeHeaders.length > 0) {
        const obj = buildRowObject(tradeHeaders, r.slice(2));
        rawTradeObjs.push(obj);
      }
    }
  }

  const colMap = {
    discriminator: findHeader(tradeHeaders, ['datadiscriminator', 'data discriminator']),
    assetCategory: findHeader(tradeHeaders, ['asset category', 'assetclass', 'asset class', 'anlageklasse', 'kategorie']),
    currency: findHeader(tradeHeaders, ['currency', 'währung', 'ccy']),
    symbol: findHeader(tradeHeaders, ['symbol', 'ticker']),
    date: findHeader(tradeHeaders, ['date/time', 'datetime', 'trade date', 'datum/zeit', 'datum']),
    quantity: findHeader(tradeHeaders, ['quantity', 'qty', 'menge', 'anzahl']),
    price: findHeader(tradeHeaders, ['t. price', 't price', 'trade price', 'price', 't.-preis', 'transaktionspreis', 'kurs']),
    proceeds: findHeader(tradeHeaders, ['proceeds', 'erlös', 'amount', 'net amount']),
    fee: findHeader(tradeHeaders, ['comm/fee', 'comm fee', 'ibcommission', 'commission', 'fee', 'prov./gebühr', 'gebühr']),
    basis: findHeader(tradeHeaders, ['basis', 'cost basis', 'kostenbasis']),
    realizedPnl: findHeader(tradeHeaders, ['realized p/l', 'realized pnl', 'fifopnlrealized', 'realisierter g/v']),
    code: findHeader(tradeHeaders, ['code']),
    tradeId: findHeader(tradeHeaders, ['tradeid', 'trade id', 'ibexecid', 'exec id']),
    isin: findHeader(tradeHeaders, ['isin']),
    description: findHeader(tradeHeaders, ['description', 'beschreibung', 'name']),
  };

  const fills = [];
  let skippedNonTradeRows = 0;
  const occurrenceCounts = new Map();

  for (const obj of rawTradeObjs) {
    const disc = colMap.discriminator ? normHeader(obj[colMap.discriminator]) : '';
    if (disc && disc !== 'order' && disc !== 'trade' && disc !== 'execution') {
      skippedNonTradeRows += 1;
      continue;
    }

    const cat = colMap.assetCategory ? normHeader(obj[colMap.assetCategory]) : '';
    if (cat && !['stocks', 'stock', 'stk', 'etf', 'etfs', 'equity', 'aktien'].includes(cat)) {
      skippedNonTradeRows += 1;
      continue;
    }

    const symbol = String(obj[colMap.symbol] || '').trim().toUpperCase();
    const rawQty = parseLocalizedNumber(obj[colMap.quantity]);
    const price = parseLocalizedNumber(obj[colMap.price]);
    const parsedDate = parseFlexibleDate(obj[colMap.date]);
    if (!symbol || rawQty === null || rawQty === 0 || !parsedDate) {
      skippedNonTradeRows += 1;
      continue;
    }

    const side = rawQty > 0 ? 'BUY' : 'SELL';
    const shares = Math.abs(rawQty);
    const proceeds = colMap.proceeds ? parseLocalizedNumber(obj[colMap.proceeds]) : null;
    const finalPrice =
      price !== null && price > 0
        ? price
        : proceeds !== null && shares > 0
        ? Math.abs(proceeds) / shares
        : 0;
    if (finalPrice <= 0) {
      skippedNonTradeRows += 1;
      continue;
    }

    const rawFee = colMap.fee ? parseLocalizedNumber(obj[colMap.fee]) : 0;
    const fees = Math.abs(rawFee || 0);
    const basis = colMap.basis ? Math.abs(parseLocalizedNumber(obj[colMap.basis]) || 0) : 0;
    const realizedPnl = colMap.realizedPnl ? parseLocalizedNumber(obj[colMap.realizedPnl]) : null;
    const currency = normalizeCurrency(obj[colMap.currency], baseCurrency);
    const explicitId = colMap.tradeId ? String(obj[colMap.tradeId] || '').trim() : '';

    const baseFp = `ibkr-act:${parsedDate.isoDate}:${symbol}:${side}:${shares.toFixed(6)}:${finalPrice.toFixed(4)}`;
    const occ = (occurrenceCounts.get(baseFp) || 0) + 1;
    occurrenceCounts.set(baseFp, occ);

    fills.push({
      externalId: explicitId || `${baseFp}#${occ}`,
      symbol,
      isin: colMap.isin ? String(obj[colMap.isin] || '').trim().toUpperCase() : '',
      companyName: colMap.description ? String(obj[colMap.description] || '').trim() : symbol,
      side,
      date: parsedDate.isoDate,
      sortKey: parsedDate.sortKey,
      shares,
      price: finalPrice,
      fees,
      currency,
      costBasis: basis,
      brokerRealizedPnl: realizedPnl,
      isIbkr: true,
    });
  }

  return {
    detectedBroker: 'ibkr_activity',
    detectedBrokerLabel: 'Interactive Brokers (Activity Statement)',
    baseCurrency,
    headers: tradeHeaders,
    sampleRows: rawTradeObjs.slice(0, 3),
    suggestedColumnMap: colMap,
    fills,
    summaryTrades: [],
    skippedNonTradeRows,
  };
}

function detectBrokerFromHeaders(headers, brokerHint = 'auto') {
  if (brokerHint === 'wtj') return 'wtj_csv';
  if (brokerHint === 'ibkr') return 'ibkr_flex';
  if (brokerHint === 'swissquote') return 'swissquote';
  if (brokerHint === 'traderepublic') return 'traderepublic';

  const norms = new Set(headers.map(normHeader));
  if (brokerHint === 'generic') {
    const hasEntryCol = Boolean(findHeader(headers, ['entry date', 'entry_date', 'open date', 'entry price', 'entry_price']));
    const hasExitCol = Boolean(findHeader(headers, ['exit date', 'exit_date', 'close date', 'exit price', 'exit_price']));
    return hasEntryCol && (hasExitCol || norms.has('status'))
      ? 'generic_summary'
      : 'generic_executions';
  }

  // WTJ exported CSV
  if (
    norms.has('ticker') &&
    norms.has('entry date') &&
    norms.has('entry price') &&
    (norms.has('position size usd') || norms.has('entry line type'))
  ) {
    return 'wtj_csv';
  }

  // IBKR Flex Query CSV
  if (
    (norms.has('buy/sell') || norms.has('buysell') || norms.has('buy sell')) &&
    (norms.has('tradeprice') || norms.has('trade price') || norms.has('ibcommission') || norms.has('fifopnlrealized'))
  ) {
    return 'ibkr_flex';
  }

  // Swissquote CSV (EN / FR / DE / IT transaction history exports)
  // Check before Trade Republic so German Swissquote (Datum + ISIN + Anzahl) isn't misclassified as TR.
  const hasSwissquoteTx =
    norms.has('transaction') || norms.has('transaktion') || norms.has('transazione');
  const hasSwissquoteSpecific =
    norms.has('order #') ||
    norms.has('ordre #') ||
    norms.has('auftrag #') ||
    norms.has('ordine #') ||
    norms.has('unit price') ||
    norms.has('prix unitaire') ||
    norms.has('stückpreis') ||
    norms.has('stueckpreis') ||
    norms.has('prezzo unitario') ||
    norms.has('accrued interest') ||
    norms.has('intérêts courus') ||
    norms.has('interets courus') ||
    norms.has('marchzinsen') ||
    norms.has('interessi maturati');
  if (hasSwissquoteTx && hasSwissquoteSpecific) {
    return 'swissquote';
  }

  // Trade Republic CSV (German or English, official / pytr / statement exports)
  const hasTrGerman =
    (norms.has('datum') && (norms.has('wertpapier') || norms.has('isin') || norms.has('notiz'))) &&
    (norms.has('typ') || norms.has('aktion') || norms.has('anzahl') || norms.has('stück') || norms.has('betrag'));
  const hasTrPytr =
    norms.has('date') &&
    norms.has('type') &&
    norms.has('value') &&
    norms.has('note');
  const hasTrIsinExec =
    norms.has('isin') &&
    (norms.has('kurs') || norms.has('ausführungskurs') || norms.has('ordergebühr') || norms.has('sparplan'));

  if (hasTrGerman || hasTrPytr || hasTrIsinExec) {
    return 'traderepublic';
  }

  // Generic summary vs generic execution ledger
  const hasEntryCol = Boolean(findHeader(headers, ['entry date', 'entry_date', 'open date', 'entry price', 'entry_price']));
  const hasExitCol = Boolean(findHeader(headers, ['exit date', 'exit_date', 'close date', 'exit price', 'exit_price']));
  if (hasEntryCol && (hasExitCol || norms.has('status'))) {
    return 'generic_summary';
  }

  return 'generic_executions';
}

function parseSideFromValue(rawSide, rawQty, rawAmount) {
  const s = normHeader(rawSide);
  if (s) {
    if (
      /^(sell|s|sld|short|verkauf|verkaufen|vente|vendre|vendita|market sell|limit sell|stop sell|vente au marché|vente au marche|vente limite|close|schließung)$/.test(s) ||
      s.includes('sell') ||
      s.includes('verkauf') ||
      s.includes('vente') ||
      s.includes('vendita')
    ) {
      return 'SELL';
    }
    if (
      /^(buy|b|bot|long|kauf|kaufen|achat|acheter|acquisto|sparplan|sparplanausführung|savings plan|savings plan execution|market buy|limit buy|stop buy|achat au marché|achat au marche|achat limite|eröffnung|purchase)$/.test(
        s
      ) ||
      s.includes('buy') ||
      s.includes('kauf') ||
      s.includes('achat') ||
      s.includes('acquisto') ||
      s.includes('sparplan') ||
      s.includes('savings plan')
    ) {
      return 'BUY';
    }
    if (s === 'trade' || s === 'handel' || s === 'execution' || s === 'ausführung') {
      if (rawQty !== null && rawQty < 0) return 'SELL';
      if (rawAmount !== null && rawAmount > 0) return 'SELL';
      if (rawAmount !== null && rawAmount < 0) return 'BUY';
      return 'BUY';
    }
    return null;
  }

  if (rawQty !== null && rawQty !== 0) {
    return rawQty > 0 ? 'BUY' : 'SELL';
  }
  return null;
}

function isNonTradeRowType(rawType) {
  const s = normHeader(rawType);
  if (!s) return false;
  return (
    s.includes('dividend') ||
    s.includes('coupon') ||
    s.includes('interest') ||
    s.includes('intérêt') ||
    s.includes('interet') ||
    s.includes('zinsen') ||
    s.includes('deposit') ||
    s.includes('dépôt') ||
    s.includes('depot ') ||
    s === 'depot' ||
    s.includes('einzahlung') ||
    s.includes('versement') ||
    s.includes('withdrawal') ||
    s.includes('retrait') ||
    s.includes('auszahlung') ||
    s.includes('paiement') ||
    s.includes('virement') ||
    s.includes('custody') ||
    s.includes('frais de garde') ||
    s.includes('droit de garde') ||
    s.includes('depotgebühr') ||
    s.includes('depotgebuehr') ||
    s.includes('forex') ||
    s.includes('devisen') ||
    s === 'change' ||
    s.includes('change ') ||
    s.includes('tax') ||
    s.includes('impôt') ||
    s.includes('impot') ||
    s.includes('steuer') ||
    s.includes('timbre') ||
    s.includes('stamp duty') ||
    s.includes('saveback') ||
    s.includes('round up') ||
    s.includes('card') ||
    s.includes('karte') ||
    s.includes('gift') ||
    s.includes('bonus') ||
    s === 'fee' ||
    s === 'gebühr' ||
    s === 'fees' ||
    s === 'frais' ||
    s === 'commission' ||
    s === 'cash' ||
    s.includes('transfer') ||
    s.includes('crédit') ||
    s.includes('credit') ||
    s.includes('débit') ||
    s.includes('debit')
  );
}

function extractTradeRepublicNoteDetails(noteText) {
  const text = String(noteText || '').trim();
  if (!text) return { isin: '', name: '', side: null, shares: null };

  const isinMatch = /\b([A-Z]{2}[A-Z0-9]{9}\d)\b/.exec(text);
  const isin = isinMatch ? isinMatch[1] : '';

  let side = null;
  if (/\b(buy|kauf|savings plan|sparplan)\b/i.test(text)) side = 'BUY';
  else if (/\b(sell|verkauf)\b/i.test(text)) side = 'SELL';

  const qtyMatch = /(?:quantity|qty|anzahl|stück|stueck|shares?)\s*[:=]?\s*([0-9]+(?:[.,][0-9]+)?)/i.exec(text);
  const shares = qtyMatch ? parseLocalizedNumber(qtyMatch[1]) : null;

  let name = '';
  if (isin) {
    const afterIsin = text.slice(text.indexOf(isin) + isin.length).trim();
    const cleaned = afterIsin
      .replace(/,?\s*(?:quantity|qty|anzahl|stück|stueck|shares?).*$/i, '')
      .replace(/^[\s,:-]+|[\s,:-]+$/g, '');
    if (cleaned) name = cleaned;
  }

  return { isin, name, side, shares };
}

function cleanCompanyToFallbackSymbol(name, isin) {
  const clean = String(name || '')
    .toUpperCase()
    .replace(/\b(INC|CORP|CORPORATION|LTD|PLC|AG|SE|NV|SA|GMBH|HOLDINGS?|GROUP|CO)\b\.?/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
  if (clean) {
    return clean.split(/\s+/)[0].slice(0, 10);
  }
  return isin || '';
}

function buildSuggestedColumnMap(headers, brokerType, overrideMap = {}) {
  const auto = {
    date: findHeader(headers, [
      'date/time',
      'datetime',
      'trade date',
      'tradedate',
      'datum',
      'date',
      'data',
      'activity date',
      'execution date',
      'zeitpunkt',
      'entry date',
      'entry_date',
      'open date',
    ]),
    side: findHeader(headers, [
      'buy/sell',
      'buysell',
      'buy sell',
      'side',
      'transaction',
      'transaktion',
      'transazione',
      'action',
      'type',
      'typ',
      'aktion',
      'trans code',
      'transaction type',
      'direction',
    ]),
    symbol: findHeader(headers, [
      'symbol',
      'symbole',
      'simbolo',
      'ticker',
      'instrument',
      'stock',
    ]),
    isin: findHeader(headers, ['isin']),
    companyName: findHeader(headers, [
      'company_name',
      'company name',
      'wertpapier',
      'titel',
      'bezeichnung',
      'product',
      'name',
      'nom',
      'nome',
      'asset',
      'description',
      'beschreibung',
      'security',
    ]),
    shares: findHeader(headers, [
      'quantity',
      'quantité',
      'quantite',
      'quantità',
      'qty',
      'shares',
      'no. of shares',
      'no of shares',
      'anzahl',
      'stück',
      'stückzahl',
      'stueck',
      'menge',
      'aantal',
      'units',
    ]),
    price: findHeader(headers, [
      'tradeprice',
      'trade price',
      't. price',
      'unit price',
      'prix unitaire',
      'stückpreis',
      'stueckpreis',
      'prezzo unitario',
      'price / share',
      'price',
      'prix',
      'preis',
      'kurs',
      'ausführungskurs',
      'koers',
      'execution price',
      'fill price',
      'entry_price',
      'entry price',
    ]),
    total: findHeader(headers, [
      'net amount',
      'montant net',
      'nettobetrag',
      'importo netto',
      'total',
      'amount',
      'montant',
      'proceeds',
      'betrag',
      'gesamtbetrag',
      'wert',
      'value',
      'position_size_usd',
      'position size',
      'cost',
    ]),
    fees: findHeader(headers, [
      'ibcommission',
      'comm/fee',
      'commission',
      'fees & comm',
      'fees_usd',
      'fees',
      'fee',
      'costs',
      'coûts',
      'couts',
      'kosten',
      'costi',
      'frais',
      'gebühren',
      'gebühr',
      'ordergebühr',
      'transactiekosten',
    ]),
    currency: findHeader(headers, [
      'currencyprimary',
      'currency (price / share)',
      'currency',
      'devise',
      'währung',
      'valuta',
      'ccy',
    ]),
    fxRate: findHeader(headers, ['fxratetobase', 'fx_rate_to_base', 'fx rate', 'exchange rate']),
    realizedPnl: findHeader(headers, [
      'fifopnlrealized',
      'realized_pnl_usd',
      'realized p/l',
      'realized pnl',
      'pnl',
      'profit',
      'result',
      'g/v',
    ]),
    tradeId: findHeader(headers, [
      'tradeid',
      'trade id',
      'ibexecid',
      'exec id',
      'order #',
      'ordre #',
      'auftrag #',
      'ordine #',
      'order id',
      'id',
    ]),
    assetClass: findHeader(headers, ['assetclass', 'asset class', 'asset category', 'kategorie']),
    note: findHeader(headers, ['notiz', 'note', 'notes', 'dd_notes', 'comment']),
    // Summary columns
    status: findHeader(headers, ['status']),
    entryDate: findHeader(headers, ['entry_date', 'entry date', 'open date']),
    entryPrice: findHeader(headers, ['entry_price', 'entry price', 'open price']),
    exitDate: findHeader(headers, ['exit_date', 'exit date', 'close date']),
    exitPrice: findHeader(headers, ['exit_price', 'exit price', 'close price']),
    sector: findHeader(headers, ['sector', 'sektor']),
    stopLoss: findHeader(headers, ['stop_loss_price', 'stop loss', 'stop']),
    exitReason: findHeader(headers, ['exit_reason', 'exit reason']),
    lessons: findHeader(headers, ['lessons_learned', 'lessons learned', 'lessons']),
  };

  if (brokerType === 'wtj_csv' || brokerType === 'generic_summary') {
    if (!auto.entryDate && auto.date) auto.entryDate = auto.date;
    if (!auto.entryPrice && auto.price) auto.entryPrice = auto.price;
  }

  const merged = { ...auto };
  for (const [k, v] of Object.entries(overrideMap || {})) {
    if (typeof v === 'string') {
      merged[k] = v;
    }
  }
  return merged;
}

function parseFlatTableCsv(headers, dataRows, brokerHint, overrideMap, defaultBaseCurrency) {
  const detectedBroker = detectBrokerFromHeaders(headers, brokerHint);
  const colMap = buildSuggestedColumnMap(headers, detectedBroker, overrideMap);
  const preferDayFirst = detectedBroker === 'traderepublic' || detectedBroker === 'swissquote';
  const defaultCurrency =
    detectedBroker === 'traderepublic'
      ? 'EUR'
      : detectedBroker === 'swissquote'
      ? 'CHF'
      : defaultBaseCurrency;

  const rawObjs = dataRows.map((vals) => buildRowObject(headers, vals));

  // Summary mode (WTJ CSV or any 1-row-per-trade spreadsheet)
  const hasExplicitSummaryOverride = Boolean(overrideMap?.entryDate || overrideMap?.exitDate || overrideMap?.exitPrice);
  const isSummaryMode =
    detectedBroker === 'wtj_csv' ||
    detectedBroker === 'generic_summary' ||
    (hasExplicitSummaryOverride && !overrideMap?.side);

  if (isSummaryMode) {
    const summaryTrades = [];
    let skippedNonTradeRows = 0;
    const occurrenceCounts = new Map();

    for (const obj of rawObjs) {
      const rawDemo = String(obj.is_demo ?? '').trim().toLowerCase();
      if (rawDemo === '1' || rawDemo === 'true' || rawDemo === 'yes') {
        skippedNonTradeRows += 1;
        continue;
      }

      const ticker = String(obj[colMap.symbol] || '').trim().toUpperCase();
      const entryParsed = parseFlexibleDate(obj[colMap.entryDate || colMap.date], { preferDayFirst });
      const entryPrice = parseLocalizedNumber(obj[colMap.entryPrice || colMap.price]);
      if (!ticker || !entryParsed || entryPrice === null || entryPrice <= 0) {
        skippedNonTradeRows += 1;
        continue;
      }

      const rawShares = colMap.shares ? parseLocalizedNumber(obj[colMap.shares]) : null;
      const rawPosSize = colMap.total ? parseLocalizedNumber(obj[colMap.total]) : null;
      const shares =
        rawShares && rawShares > 0
          ? rawShares
          : rawPosSize && rawPosSize > 0
          ? rawPosSize / entryPrice
          : 0;
      const positionSizeUsd =
        rawPosSize && rawPosSize > 0
          ? rawPosSize
          : shares > 0
          ? shares * entryPrice
          : 0;

      if (shares <= 0 || positionSizeUsd <= 0) {
        skippedNonTradeRows += 1;
        continue;
      }

      const exitParsed = colMap.exitDate
        ? parseFlexibleDate(obj[colMap.exitDate], { preferDayFirst })
        : null;
      const exitPrice = colMap.exitPrice ? parseLocalizedNumber(obj[colMap.exitPrice]) : null;
      const rawStatus = colMap.status ? String(obj[colMap.status] || '').trim().toUpperCase() : '';
      const isClosed =
        rawStatus === 'CLOSED' || (rawStatus === '' && Boolean(exitParsed || (exitPrice && exitPrice > 0)));
      const status = isClosed ? 'CLOSED' : rawStatus === 'PARTIAL' ? 'PARTIAL' : 'OPEN';

      const fees = Math.abs(colMap.fees ? parseLocalizedNumber(obj[colMap.fees]) || 0 : 0);
      const currency = normalizeCurrency(obj[colMap.currency], defaultBaseCurrency);
      const rawFx = colMap.fxRate ? parseLocalizedNumber(obj[colMap.fxRate]) : null;
      const fxRateToBase = currency === defaultBaseCurrency ? 1 : rawFx && rawFx > 0 ? rawFx : null;
      const rawCurrent = colMap.price ? parseLocalizedNumber(obj[colMap.price]) : null;
      const currentPrice =
        status === 'CLOSED' && exitPrice && exitPrice > 0
          ? exitPrice
          : rawCurrent && rawCurrent > 0
          ? rawCurrent
          : entryPrice;
      const stopLossPrice = colMap.stopLoss ? parseLocalizedNumber(obj[colMap.stopLoss]) : null;
      const rawPnl = colMap.realizedPnl ? parseLocalizedNumber(obj[colMap.realizedPnl]) : null;
      const realizedPnlUsd =
        status === 'CLOSED'
          ? rawPnl !== null
            ? Number(rawPnl.toFixed(2))
            : exitPrice && exitPrice > 0
            ? Number(((exitPrice - entryPrice) * shares).toFixed(2))
            : 0
          : 0;

      const fp = `csv-sum:${ticker}:${entryParsed.isoDate}:${exitParsed?.isoDate || ''}:${entryPrice.toFixed(4)}:${shares.toFixed(4)}`;
      const occ = (occurrenceCounts.get(fp) || 0) + 1;
      occurrenceCounts.set(fp, occ);

      summaryTrades.push({
        externalIds: [`${fp}#${occ}`],
        ticker,
        isin: colMap.isin ? String(obj[colMap.isin] || '').trim().toUpperCase() : '',
        companyName: colMap.companyName ? String(obj[colMap.companyName] || '').trim() || ticker : ticker,
        status,
        entryDate: entryParsed.isoDate,
        exitDate: status === 'CLOSED' ? exitParsed?.isoDate || entryParsed.isoDate : null,
        entryPrice: Number(entryPrice.toFixed(4)),
        exitPrice: status === 'CLOSED' ? Number((exitPrice || entryPrice).toFixed(4)) : null,
        currentPrice: Number(currentPrice.toFixed(4)),
        shares: Number(shares.toFixed(6)),
        remainingShares: status === 'CLOSED' ? 0 : Number(shares.toFixed(6)),
        positionSizeUsd: Number(positionSizeUsd.toFixed(2)),
        feesUsd: Number(fees.toFixed(2)),
        currency,
        fxRateToBase,
        realizedPnlUsd,
        stopLossPrice:
          stopLossPrice && stopLossPrice > 0
            ? Number(stopLossPrice.toFixed(4))
            : Number((entryPrice * 0.95).toFixed(4)),
        sector: colMap.sector ? String(obj[colMap.sector] || '').trim() || 'Uncategorized' : 'Uncategorized',
        exitReason: colMap.exitReason ? String(obj[colMap.exitReason] || '').trim() || 'Manual/Sentiment' : 'Manual/Sentiment',
        lessonsLearned: colMap.lessons ? String(obj[colMap.lessons] || '').trim() : '',
        ddNotes: colMap.note ? String(obj[colMap.note] || '').trim() : '',
        partialExits: [],
        isIbkr: false,
      });
    }

    return {
      detectedBroker,
      detectedBrokerLabel:
        detectedBroker === 'wtj_csv'
          ? 'Wavy Trade Journal CSV'
          : 'Generic Trade Summary CSV',
      baseCurrency: defaultBaseCurrency,
      headers,
      sampleRows: rawObjs.slice(0, 3),
      suggestedColumnMap: colMap,
      fills: [],
      summaryTrades,
      skippedNonTradeRows,
    };
  }

  // Execution / Fill Ledger Mode (IBKR Flex CSV, Trade Republic CSV, Trading212, DEGIRO, Generic)
  const fills = [];
  let skippedNonTradeRows = 0;
  const occurrenceCounts = new Map();

  for (const obj of rawObjs) {
    const assetClass = colMap.assetClass ? normHeader(obj[colMap.assetClass]) : '';
    if (
      assetClass &&
      !['stk', 'stock', 'stocks', 'etf', 'etfs', 'equity', 'aktien', 'aktie'].includes(assetClass)
    ) {
      skippedNonTradeRows += 1;
      continue;
    }

    const rawType = colMap.side ? String(obj[colMap.side] || '') : '';
    if (isNonTradeRowType(rawType)) {
      skippedNonTradeRows += 1;
      continue;
    }

    const parsedDate = parseFlexibleDate(obj[colMap.date], { preferDayFirst });
    if (!parsedDate) {
      skippedNonTradeRows += 1;
      continue;
    }

    const noteDetails =
      detectedBroker === 'traderepublic' || colMap.note
        ? extractTradeRepublicNoteDetails(obj[colMap.note || colMap.companyName])
        : { isin: '', name: '', side: null, shares: null };

    const rawQty = (colMap.shares ? parseLocalizedNumber(obj[colMap.shares]) : null) ?? noteDetails.shares;
    const rawAmount = colMap.total ? parseLocalizedNumber(obj[colMap.total]) : null;
    const side = parseSideFromValue(rawType, rawQty, rawAmount) || noteDetails.side;
    if (!side) {
      skippedNonTradeRows += 1;
      continue;
    }

    const shares = rawQty !== null ? Math.abs(rawQty) : 0;
    if (shares <= 0) {
      skippedNonTradeRows += 1;
      continue;
    }

    const rawFee = colMap.fees ? parseLocalizedNumber(obj[colMap.fees]) : 0;
    const fees = Math.abs(rawFee || 0);
    const rawPrice = colMap.price ? parseLocalizedNumber(obj[colMap.price]) : null;

    let price = rawPrice !== null && rawPrice > 0 ? rawPrice : 0;
    if (price <= 0 && rawAmount !== null && shares > 0) {
      const absAmt = Math.abs(rawAmount);
      const netAmt = side === 'BUY' ? Math.max(0, absAmt - fees) : absAmt + fees;
      price = (netAmt > 0 ? netAmt : absAmt) / shares;
    }
    if (price <= 0) {
      skippedNonTradeRows += 1;
      continue;
    }

    let isin = colMap.isin ? String(obj[colMap.isin] || '').trim().toUpperCase() : '';
    if (!isin && noteDetails.isin) isin = noteDetails.isin;

    let symbol = colMap.symbol ? String(obj[colMap.symbol] || '').trim().toUpperCase() : '';
    const companyName =
      (colMap.companyName ? String(obj[colMap.companyName] || '').trim() : '') ||
      noteDetails.name ||
      symbol ||
      isin;

    if (!symbol && isin) {
      symbol = isin;
    } else if (!symbol && companyName) {
      symbol = cleanCompanyToFallbackSymbol(companyName, isin);
    }
    if (!symbol) {
      skippedNonTradeRows += 1;
      continue;
    }

    const currency = normalizeCurrency(obj[colMap.currency], defaultCurrency);
    const rawFx = colMap.fxRate ? parseLocalizedNumber(obj[colMap.fxRate]) : null;
    const fxRateToBase = currency === defaultBaseCurrency ? 1 : rawFx && rawFx > 0 ? rawFx : null;
    const realizedPnl = colMap.realizedPnl ? parseLocalizedNumber(obj[colMap.realizedPnl]) : null;
    const rawExplicitId = colMap.tradeId ? String(obj[colMap.tradeId] || '').trim() : '';
    const explicitId = rawExplicitId && rawExplicitId !== '-' && rawExplicitId !== '--' ? rawExplicitId : '';

    const fp = `${detectedBroker}:${parsedDate.isoDate}:${symbol}:${side}:${shares.toFixed(6)}:${price.toFixed(4)}`;
    const occ = (occurrenceCounts.get(fp) || 0) + 1;
    occurrenceCounts.set(fp, occ);

    fills.push({
      externalId: explicitId
        ? detectedBroker === 'ibkr_flex'
          ? explicitId
          : `${detectedBroker}:${explicitId}${occ > 1 ? `#${occ}` : ''}`
        : `${fp}#${occ}`,
      symbol,
      isin,
      companyName: companyName || symbol,
      side,
      date: parsedDate.isoDate,
      sortKey: parsedDate.sortKey,
      shares,
      price,
      fees,
      currency,
      fxRateToBase,
      costBasis: 0,
      brokerRealizedPnl: realizedPnl,
      isIbkr: detectedBroker === 'ibkr_flex',
    });
  }

  const labels = {
    ibkr_flex: 'Interactive Brokers (Flex CSV)',
    swissquote: 'Swissquote CSV',
    traderepublic: 'Trade Republic CSV',
    generic_executions: 'Broker Execution CSV',
  };

  return {
    detectedBroker,
    detectedBrokerLabel: labels[detectedBroker] || 'Broker CSV',
    baseCurrency: defaultBaseCurrency,
    headers,
    sampleRows: rawObjs.slice(0, 3),
    suggestedColumnMap: colMap,
    fills,
    summaryTrades: [],
    skippedNonTradeRows,
  };
}

async function resolveIsinsAndFx(items, baseCurrency, resolveOnline = true) {
  if (!resolveOnline) return { unresolvedIsins: [] };

  const uniqueIsins = new Set();
  const uniqueCurrencies = new Set();

  for (const item of items) {
    const isin = item.isin || (ISIN_RE.test(item.symbol || item.ticker || '') ? item.symbol || item.ticker : '');
    if (isin && ISIN_RE.test(isin) && (!item.symbol || item.symbol === isin || item.ticker === isin)) {
      uniqueIsins.add(isin);
    }
    if (item.currency && item.currency !== baseCurrency && !item.fxRateToBase) {
      uniqueCurrencies.add(item.currency);
    }
  }

  const isinList = Array.from(uniqueIsins).slice(0, 40);
  const unresolvedIsins = [];

  // Resolve ISINs with bounded concurrency of 4
  for (let i = 0; i < isinList.length; i += 4) {
    const batch = isinList.slice(i, i + 4);
    await Promise.all(
      batch.map(async (isin) => {
        if (isinCache.has(isin)) return;
        try {
          const results = await searchTickers(isin);
          const equity = results.find((r) => r.type === 'EQUITY' || r.type === 'ETF') || results[0];
          isinCache.set(isin, equity ? { symbol: equity.symbol, name: equity.name } : null);
        } catch {
          isinCache.set(isin, null);
        }
      })
    );
  }

  for (const item of items) {
    const isin = item.isin || (ISIN_RE.test(item.symbol || item.ticker || '') ? item.symbol || item.ticker : '');
    if (isin && ISIN_RE.test(isin)) {
      const resolved = isinCache.get(isin);
      if (resolved?.symbol) {
        if ('symbol' in item) item.symbol = resolved.symbol;
        if ('ticker' in item) item.ticker = resolved.symbol;
        if (!item.companyName || item.companyName === isin) {
          item.companyName = resolved.name || resolved.symbol;
        }
      } else if ((!item.symbol || item.symbol === isin) && (!item.ticker || item.ticker === isin)) {
        const fallback = cleanCompanyToFallbackSymbol(item.companyName, isin);
        if (fallback && fallback !== isin) {
          if ('symbol' in item) item.symbol = fallback;
          if ('ticker' in item) item.ticker = fallback;
        }
        unresolvedIsins.push(isin);
      }
    }
  }

  const fxMap = new Map([[baseCurrency, 1]]);
  await Promise.all(
    Array.from(uniqueCurrencies).map(async (cur) => {
      try {
        const rate = await getFxRate(cur, baseCurrency);
        if (Number.isFinite(rate) && rate > 0) fxMap.set(cur, rate);
      } catch {
        // Fallback to 1 when offline
      }
    })
  );

  for (const item of items) {
    if (item.currency === baseCurrency) {
      item.fxRateToBase = 1;
    } else if (!item.fxRateToBase || item.fxRateToBase <= 0) {
      item.fxRateToBase = fxMap.get(item.currency) || 1;
    }
  }

  return { unresolvedIsins: Array.from(new Set(unresolvedIsins)) };
}

function reconstructTradesFromFills(fills, defaultBaseCurrency) {
  const groups = new Map();
  for (const fill of fills) {
    const key = `${fill.symbol}::${fill.currency}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(fill);
  }

  const reconstructed = [];
  let unmatchedSellRows = 0;

  for (const groupFills of groups.values()) {
    groupFills.sort((a, b) => {
      const cmp = a.sortKey.localeCompare(b.sortKey);
      if (cmp !== 0) return cmp;
      if (a.side === b.side) return 0;
      return a.side === 'BUY' ? -1 : 1;
    });

    let openState = null;

    const resetOpen = () => {
      openState = {
        symbol: groupFills[0].symbol,
        isin: groupFills[0].isin || '',
        companyName: groupFills[0].companyName || groupFills[0].symbol,
        currency: groupFills[0].currency || defaultBaseCurrency,
        fxRateToBase: groupFills[0].fxRateToBase || 1,
        isIbkr: Boolean(groupFills[0].isIbkr),
        entryDate: '',
        totalBoughtShares: 0,
        totalBoughtCost: 0,
        remainingShares: 0,
        totalFees: 0,
        lastPrice: 0,
        realizedPnlUsd: 0,
        sells: [],
        externalIds: [],
      };
    };

    for (const f of groupFills) {
      if (f.side === 'BUY') {
        if (!openState) resetOpen();
        if (!openState.entryDate) openState.entryDate = f.date;
        openState.companyName = f.companyName || openState.companyName;
        openState.isin = f.isin || openState.isin;
        openState.fxRateToBase = f.fxRateToBase || openState.fxRateToBase;
        openState.totalBoughtShares += f.shares;
        openState.totalBoughtCost += f.shares * f.price;
        openState.remainingShares += f.shares;
        openState.totalFees += f.fees;
        openState.lastPrice = f.price;
        openState.externalIds.push(f.externalId);
      } else {
        // SELL
        if (!openState || openState.remainingShares <= 1e-6) {
          // Historical sell without preceding buy in CSV
          if (f.costBasis > 0 || (f.brokerRealizedPnl !== null && f.brokerRealizedPnl !== undefined)) {
            const derivedEntry =
              f.costBasis > 0
                ? f.costBasis / f.shares
                : Math.max(0.0001, f.price - Number(f.brokerRealizedPnl) / f.shares);
            const grossPnl = (f.price - derivedEntry) * f.shares;
            const posSize = derivedEntry * f.shares;
            const pnlPct = posSize > 0 ? (grossPnl / posSize) * 100 : 0;
            reconstructed.push({
              ticker: f.symbol,
              isin: f.isin || '',
              companyName: f.companyName || f.symbol,
              status: 'CLOSED',
              entryDate: f.date,
              exitDate: f.date,
              entryPrice: Number(derivedEntry.toFixed(4)),
              exitPrice: Number(f.price.toFixed(4)),
              currentPrice: Number(f.price.toFixed(4)),
              shares: Number(f.shares.toFixed(6)),
              remainingShares: 0,
              positionSizeUsd: Number(posSize.toFixed(2)),
              feesUsd: Number(f.fees.toFixed(2)),
              currency: f.currency || defaultBaseCurrency,
              fxRateToBase: f.fxRateToBase || 1,
              realizedPnlUsd: Number(grossPnl.toFixed(2)),
              realizedPnlPct: Number(pnlPct.toFixed(2)),
              stopLossPrice: Number((derivedEntry * 0.95).toFixed(4)),
              sector: 'Uncategorized',
              exitReason: 'Manual/Sentiment',
              lessonsLearned: '',
              ddNotes: 'Imported from broker CSV (sell-only fill using cost basis / realized P&L).',
              externalIds: [f.externalId],
              partialExits: [],
              isIbkr: Boolean(f.isIbkr),
              warnings: ['Entry price inferred from broker cost basis / realized P&L'],
            });
          } else {
            unmatchedSellRows += 1;
          }
          continue;
        }

        const avgEntry =
          openState.totalBoughtShares > 0
            ? openState.totalBoughtCost / openState.totalBoughtShares
            : f.price;
        const soldQty = Math.min(openState.remainingShares, f.shares);
        const legPnl = (f.price - avgEntry) * soldQty;

        openState.remainingShares = Math.max(0, openState.remainingShares - soldQty);
        openState.totalFees += f.fees;
        openState.lastPrice = f.price;
        openState.realizedPnlUsd += legPnl;
        openState.externalIds.push(f.externalId);
        openState.sells.push({
          date: f.date,
          price: f.price,
          shares: soldQty,
          feesUsd: f.fees,
          realizedPnlUsd: Number(legPnl.toFixed(2)),
        });

        if (openState.remainingShares <= 1e-6) {
          const totalSoldQty = openState.sells.reduce((s, x) => s + x.shares, 0);
          const weightedExit =
            totalSoldQty > 0
              ? openState.sells.reduce((s, x) => s + x.shares * x.price, 0) / totalSoldQty
              : f.price;
          const posSize = openState.totalBoughtCost;
          const pnlPct = posSize > 0 ? (openState.realizedPnlUsd / posSize) * 100 : 0;

          // Keep partial executions if there were multiple distinct sell events before closing
          const partialExits =
            openState.sells.length > 1
              ? openState.sells.slice(0, -1).map((s) => ({
                  executionDate: s.date,
                  price: Number(s.price.toFixed(4)),
                  shares: Number(s.shares.toFixed(6)),
                  pctOfPosition:
                    openState.totalBoughtShares > 0
                      ? Number(((s.shares / openState.totalBoughtShares) * 100).toFixed(1))
                      : null,
                  realizedPnlUsd: s.realizedPnlUsd,
                  feesUsd: Number(s.feesUsd.toFixed(2)),
                }))
              : [];

          reconstructed.push({
            ticker: openState.symbol,
            isin: openState.isin,
            companyName: openState.companyName,
            status: 'CLOSED',
            entryDate: openState.entryDate,
            exitDate: f.date,
            entryPrice: Number(avgEntry.toFixed(4)),
            exitPrice: Number(weightedExit.toFixed(4)),
            currentPrice: Number(weightedExit.toFixed(4)),
            shares: Number(openState.totalBoughtShares.toFixed(6)),
            remainingShares: 0,
            positionSizeUsd: Number(posSize.toFixed(2)),
            feesUsd: Number(openState.totalFees.toFixed(2)),
            currency: openState.currency,
            fxRateToBase: openState.fxRateToBase,
            realizedPnlUsd: Number(openState.realizedPnlUsd.toFixed(2)),
            realizedPnlPct: Number(pnlPct.toFixed(2)),
            stopLossPrice: Number((avgEntry * 0.95).toFixed(4)),
            sector: 'Uncategorized',
            exitReason: 'Manual/Sentiment',
            lessonsLearned: '',
            ddNotes: openState.isIbkr
              ? 'Imported via IBKR CSV — complete 12-step checklist & DD score.'
              : 'Imported via broker CSV — complete 12-step checklist & DD score.',
            externalIds: [...openState.externalIds],
            partialExits,
            isIbkr: openState.isIbkr,
            warnings: [],
          });

          openState = null;
        }
      }
    }

    if (openState && openState.remainingShares > 1e-6) {
      const avgEntry =
        openState.totalBoughtShares > 0
          ? openState.totalBoughtCost / openState.totalBoughtShares
          : openState.lastPrice;
      const status = openState.sells.length > 0 ? 'PARTIAL' : 'OPEN';
      const partialExits = openState.sells.map((s) => ({
        executionDate: s.date,
        price: Number(s.price.toFixed(4)),
        shares: Number(s.shares.toFixed(6)),
        pctOfPosition:
          openState.totalBoughtShares > 0
            ? Number(((s.shares / openState.totalBoughtShares) * 100).toFixed(1))
            : null,
        realizedPnlUsd: s.realizedPnlUsd,
        feesUsd: Number(s.feesUsd.toFixed(2)),
      }));

      reconstructed.push({
        ticker: openState.symbol,
        isin: openState.isin,
        companyName: openState.companyName,
        status,
        entryDate: openState.entryDate,
        exitDate: null,
        entryPrice: Number(avgEntry.toFixed(4)),
        exitPrice: null,
        currentPrice: Number((openState.lastPrice || avgEntry).toFixed(4)),
        shares: Number(openState.totalBoughtShares.toFixed(6)),
        remainingShares: Number(openState.remainingShares.toFixed(6)),
        positionSizeUsd: Number(openState.totalBoughtCost.toFixed(2)),
        feesUsd: Number(openState.totalFees.toFixed(2)),
        currency: openState.currency,
        fxRateToBase: openState.fxRateToBase,
        realizedPnlUsd: Number(openState.realizedPnlUsd.toFixed(2)),
        realizedPnlPct: 0,
        stopLossPrice: Number((avgEntry * 0.95).toFixed(4)),
        sector: 'Uncategorized',
        exitReason: 'Manual/Sentiment',
        lessonsLearned: '',
        ddNotes: openState.isIbkr
          ? 'Imported via IBKR CSV — complete 12-step checklist & DD score.'
          : 'Imported via broker CSV — complete 12-step checklist & DD score.',
        externalIds: [...openState.externalIds],
        partialExits,
        isIbkr: openState.isIbkr,
        warnings: [],
      });
    }
  }

  reconstructed.sort((a, b) => b.entryDate.localeCompare(a.entryDate));
  return { trades: reconstructed, unmatchedSellRows };
}

function buildStructuralFingerprints(t) {
  const ticker = String(t.ticker || '').trim().toUpperCase();
  const entryDate = String(t.entryDate || t.entry_date || '');
  const exitDate = String(t.exitDate || t.exit_date || '');
  const entryPrice = Number(t.entryPrice ?? t.entry_price ?? 0).toFixed(2);
  const shares = Number(t.shares ?? 0).toFixed(4);
  const posSize = Number(t.positionSizeUsd ?? t.position_size_usd ?? 0).toFixed(2);
  return [
    `${ticker}::${entryDate}::${exitDate}::${entryPrice}::sh=${shares}`,
    `${ticker}::${entryDate}::${exitDate}::${entryPrice}::sz=${posSize}`,
  ];
}

export async function previewCsvImport(db, options = {}) {
  const {
    csvText,
    brokerHint = 'auto',
    columnMap = {},
    resolveOnline = true,
  } = options;

  const config = db.prepare('SELECT base_currency FROM portfolio_config WHERE id = 1').get();
  const baseCurrency = normalizeCurrency(config?.base_currency, 'USD');

  const { delimiter, rows } = parseCsvText(csvText);
  if (rows.length < 2) {
    throw new Error('CSV file must include a header row and at least one trade row.');
  }

  let parsed;
  if (brokerHint !== 'wtj' && isIbkrActivityStatement(rows)) {
    parsed = parseIbkrActivityStatement(rows, baseCurrency);
  } else {
    const headers = rows[0];
    const dataRows = rows.slice(1);
    parsed = parseFlatTableCsv(headers, dataRows, brokerHint, columnMap, baseCurrency);
  }

  const effectiveBaseCurrency = parsed.baseCurrency || baseCurrency;
  const warnings = [];

  let candidateTrades = [];
  let unmatchedSellRows = 0;

  if (parsed.summaryTrades.length > 0) {
    const { unresolvedIsins } = await resolveIsinsAndFx(
      parsed.summaryTrades,
      effectiveBaseCurrency,
      resolveOnline
    );
    if (unresolvedIsins.length > 0) {
      warnings.push(
        `Could not resolve ticker automatically for ISIN(s): ${unresolvedIsins.join(', ')}. You can edit tickers inline below.`
      );
    }
    candidateTrades = parsed.summaryTrades.map((t) => ({
      ...t,
      realizedPnlPct:
        t.status === 'CLOSED' && t.positionSizeUsd > 0
          ? Number(((t.realizedPnlUsd / t.positionSizeUsd) * 100).toFixed(2))
          : 0,
      warnings: t.isin && t.ticker === t.isin ? ['ISIN unresolved — set ticker'] : [],
    }));
  } else {
    const { unresolvedIsins } = await resolveIsinsAndFx(
      parsed.fills,
      effectiveBaseCurrency,
      resolveOnline
    );
    if (unresolvedIsins.length > 0) {
      warnings.push(
        `Could not resolve ticker automatically for ISIN(s): ${unresolvedIsins.join(', ')}. You can edit tickers inline below.`
      );
    }
    const recon = reconstructTradesFromFills(parsed.fills, effectiveBaseCurrency);
    candidateTrades = recon.trades;
    unmatchedSellRows = recon.unmatchedSellRows;
  }

  if (unmatchedSellRows > 0) {
    warnings.push(
      `${unmatchedSellRows} sell row(s) had no matching buy or cost basis in the CSV and were skipped.`
    );
  }

  // Duplicate detection against existing non-demo, non-paper real trades
  const existingTrades = db
    .prepare(
      'SELECT id, ticker, entry_date, exit_date, entry_price, shares, position_size_usd, ibkr_trade_ids FROM trades WHERE COALESCE(is_demo, 0) = 0 AND COALESCE(is_paper, 0) = 0'
    )
    .all();

  const knownExternalIds = new Set();
  const knownFingerprints = new Set();

  for (const row of existingTrades) {
    for (const id of parseIdSet(row.ibkr_trade_ids)) {
      knownExternalIds.add(id);
    }
    for (const fp of buildStructuralFingerprints(row)) {
      knownFingerprints.add(fp);
    }
  }

  let duplicateCount = 0;
  let readyCount = 0;

  const tradesWithMeta = candidateTrades.map((t, index) => {
    const allIdsKnown =
      Array.isArray(t.externalIds) &&
      t.externalIds.length > 0 &&
      t.externalIds.every((id) => knownExternalIds.has(id));
    const fpKnown = buildStructuralFingerprints(t).some((fp) => knownFingerprints.has(fp));
    const isDuplicate = allIdsKnown || fpKnown;
    if (isDuplicate) duplicateCount += 1;
    else readyCount += 1;

    const itemWarnings = [...(t.warnings || [])];
    if (t.isin && t.ticker === t.isin) {
      itemWarnings.push('Replace ISIN with ticker symbol');
    }

    return {
      ...t,
      tempId: `csv-row-${index + 1}`,
      isDuplicate,
      duplicateReason: isDuplicate ? 'Already exists in journal' : null,
      warnings: Array.from(new Set(itemWarnings)),
    };
  });

  if (candidateTrades.length === 0) {
    warnings.push(
      'No complete swing trades were detected. Check the detected broker or adjust the Column Mapping below.'
    );
  }

  return {
    detectedBroker: parsed.detectedBroker,
    detectedBrokerLabel: parsed.detectedBrokerLabel,
    baseCurrency: effectiveBaseCurrency,
    delimiter,
    headers: parsed.headers,
    sampleRows: parsed.sampleRows,
    suggestedColumnMap: parsed.suggestedColumnMap,
    trades: tradesWithMeta,
    stats: {
      rawRows: Math.max(0, rows.length - 1),
      parsedFills: parsed.fills.length,
      skippedNonTradeRows: parsed.skippedNonTradeRows,
      unmatchedSellRows,
      duplicateCount,
      readyCount,
    },
    warnings,
  };
}

export function commitCsvImportTrades(db, incomingTrades = []) {
  if (!Array.isArray(incomingTrades) || incomingTrades.length === 0) {
    throw new Error('Select at least one trade to import.');
  }

  const config = db.prepare('SELECT base_currency FROM portfolio_config WHERE id = 1').get();
  const baseCurrency = normalizeCurrency(config?.base_currency, 'USD');
  const now = new Date().toISOString();

  const insertTradeStmt = db.prepare(`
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
      ?, ?, ?, ?, ?, '', ?, '4H+1D',
      ?, ?, ?, ?, ?, 0, ?, ?,
      0, 1.0, 'Strong Buy', 40, 6, NULL,
      'HTF_LTF_CONFLUENCE', 0, 0, 0,
      0, NULL, 0,
      0, 0, 'BULLISH_ACCUM',
      0, 0, 0,
      ?, ?, ?, ?, ?, ?,
      ?, 0, 0,
      ?, '', 0, ?,
      0, ?, ?, ?, ?
    )
  `);

  const insertExecStmt = db.prepare(`
    INSERT INTO trade_executions (
      trade_id, execution_type, execution_date, price, shares, pct_of_position, ema_level, realized_pnl_usd, fees_usd, notes, created_at
    ) VALUES (?, 'PARTIAL_EXIT', ?, ?, ?, ?, NULL, ?, ?, 'Imported via CSV', ?)
  `);

  let importedCount = 0;
  let openCount = 0;
  let partialCount = 0;
  let closedCount = 0;
  let skippedCount = 0;

  db.exec('BEGIN');
  try {
    for (const raw of incomingTrades) {
      const ticker = String(raw?.ticker || '').trim().toUpperCase();
      const entryDate = String(raw?.entryDate || '').trim();
      const entryPrice = Number(raw?.entryPrice);
      const shares = Number(raw?.shares);

      if (
        !ticker ||
        !/^\d{4}-\d{2}-\d{2}$/.test(entryDate) ||
        !Number.isFinite(entryPrice) ||
        entryPrice <= 0 ||
        !Number.isFinite(shares) ||
        shares <= 0
      ) {
        skippedCount += 1;
        continue;
      }

      const rawStatus = String(raw?.status || 'OPEN').toUpperCase();
      const status = rawStatus === 'CLOSED' ? 'CLOSED' : rawStatus === 'PARTIAL' ? 'PARTIAL' : 'OPEN';
      const currency = normalizeCurrency(raw?.currency, baseCurrency);
      const rawFx = Number(raw?.fxRateToBase);
      const fxRateToBase = currency === baseCurrency ? 1 : Number.isFinite(rawFx) && rawFx > 0 ? rawFx : 1;
      const positionSizeUsd =
        Number.isFinite(Number(raw?.positionSizeUsd)) && Number(raw.positionSizeUsd) > 0
          ? Number(Number(raw.positionSizeUsd).toFixed(2))
          : Number((entryPrice * shares).toFixed(2));
      const feesUsd =
        Number.isFinite(Number(raw?.feesUsd)) && Number(raw.feesUsd) >= 0
          ? Number(Number(raw.feesUsd).toFixed(2))
          : 0;
      const stopLossPrice =
        Number.isFinite(Number(raw?.stopLossPrice)) && Number(raw.stopLossPrice) > 0
          ? Number(Number(raw.stopLossPrice).toFixed(4))
          : Number((entryPrice * 0.95).toFixed(4));

      const exitDate =
        status === 'CLOSED'
          ? String(raw?.exitDate || entryDate).trim()
          : null;
      const exitPrice =
        status === 'CLOSED' && Number.isFinite(Number(raw?.exitPrice)) && Number(raw.exitPrice) > 0
          ? Number(Number(raw.exitPrice).toFixed(4))
          : status === 'CLOSED'
          ? Number(entryPrice.toFixed(4))
          : null;
      const currentPrice =
        status === 'CLOSED'
          ? exitPrice
          : Number.isFinite(Number(raw?.currentPrice)) && Number(raw.currentPrice) > 0
          ? Number(Number(raw.currentPrice).toFixed(4))
          : Number(entryPrice.toFixed(4));
      const remainingShares =
        status === 'CLOSED'
          ? 0
          : Number.isFinite(Number(raw?.remainingShares)) && Number(raw.remainingShares) > 0
          ? Number(Number(raw.remainingShares).toFixed(6))
          : Number(shares.toFixed(6));

      const realizedPnlUsd = Number.isFinite(Number(raw?.realizedPnlUsd))
        ? Number(Number(raw.realizedPnlUsd).toFixed(2))
        : 0;
      const realizedPnlPct =
        status === 'CLOSED' && positionSizeUsd > 0
          ? Number(((realizedPnlUsd / positionSizeUsd) * 100).toFixed(2))
          : 0;
      const plannedRiskUsd = calcPlannedRiskUsd(entryPrice, stopLossPrice, positionSizeUsd);
      const rMultiple =
        status === 'CLOSED'
          ? Number((realizedPnlUsd / plannedRiskUsd).toFixed(2))
          : 0;

      const externalIds = Array.isArray(raw?.externalIds)
        ? raw.externalIds.map((id) => String(id || '').trim()).filter(Boolean)
        : [];

      const info = insertTradeStmt.run(
        ticker,
        String(raw?.companyName || ticker).trim() || ticker,
        currency,
        fxRateToBase,
        String(raw?.sector || 'Uncategorized').trim() || 'Uncategorized',
        status,
        entryDate,
        Number(entryPrice.toFixed(4)),
        currentPrice,
        positionSizeUsd,
        feesUsd,
        Number(shares.toFixed(6)),
        remainingShares,
        stopLossPrice,
        exitDate,
        exitPrice,
        realizedPnlUsd,
        realizedPnlPct,
        rMultiple,
        String(raw?.exitReason || 'Manual/Sentiment').trim() || 'Manual/Sentiment',
        String(raw?.ddNotes || 'Imported via broker CSV.').trim(),
        String(raw?.lessonsLearned || '').trim(),
        raw?.isIbkr ? 1 : 0,
        externalIds.join(','),
        now,
        now
      );

      const tradeId = Number(info.lastInsertRowid);
      if (Array.isArray(raw?.partialExits)) {
        for (const pe of raw.partialExits) {
          const pePrice = Number(pe?.price);
          const peShares = Number(pe?.shares);
          if (!Number.isFinite(pePrice) || pePrice <= 0 || !Number.isFinite(peShares) || peShares <= 0) {
            continue;
          }
          insertExecStmt.run(
            tradeId,
            String(pe?.executionDate || entryDate),
            Number(pePrice.toFixed(4)),
            Number(peShares.toFixed(6)),
            pe?.pctOfPosition !== null && pe?.pctOfPosition !== undefined ? Number(pe.pctOfPosition) : null,
            Number.isFinite(Number(pe?.realizedPnlUsd)) ? Number(Number(pe.realizedPnlUsd).toFixed(2)) : 0,
            Number.isFinite(Number(pe?.feesUsd)) ? Number(Number(pe.feesUsd).toFixed(2)) : 0,
            now
          );
        }
      }

      importedCount += 1;
      if (status === 'CLOSED') closedCount += 1;
      else if (status === 'PARTIAL') partialCount += 1;
      else openCount += 1;
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    importedCount,
    openCount,
    partialCount,
    closedCount,
    skippedCount,
  };
}
