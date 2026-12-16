import {
  DEFAULT_BENCHMARK_TICKER,
  normalizeBenchmarkTicker,
} from '../../shared/portfolioAnalytics.js';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SNAPSHOT_TTL_MS = 60 * 1000;
const SEARCH_TTL_MS = 2 * 60 * 1000;
const FX_TTL_MS = 10 * 60 * 1000;
const MAX_SEARCH_CACHE_ENTRIES = 100;
const CRUMB_TTL_MS = 30 * 60 * 1000;

const ALLOWED_SEARCH_TYPES = new Set(['EQUITY', 'ETF', 'MUTUALFUND', 'INDEX']);
const PRIMARY_SEARCH_TYPES = new Set(['EQUITY', 'ETF']);

const snapshotCache = new Map();
const searchCache = new Map();
const fxCache = new Map();
let crumbCache = { crumb: null, cookie: null, fetchedAt: 0 };

export function normalizeCurrency(raw, fallback = 'USD') {
  const cleaned = String(raw || '').trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(cleaned)) return cleaned;
  return fallback;
}

export function calcEmaSeries(closes, period) {
  if (!Array.isArray(closes) || closes.length < period || period <= 0) {
    return null;
  }
  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((sum, v) => sum + v, 0) / period;
  for (let i = period; i < closes.length; i += 1) {
    ema = closes[i] * k + ema * (1 - k);
  }
  return Number(ema.toFixed(4));
}

export function calcRsi14(closes) {
  if (!Array.isArray(closes) || closes.length < 15) {
    return null;
  }

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= 14; i += 1) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }

  let avgGain = gainSum / 14;
  let avgLoss = lossSum / 14;

  for (let i = 15; i < closes.length; i += 1) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff >= 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * 13 + gain) / 14;
    avgLoss = (avgLoss * 13 + loss) / 14;
  }

  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  const rsi = 100 - 100 / (1 + rs);
  return Number(rsi.toFixed(1));
}

export function mapAnalystRating(recKey) {
  const key = String(recKey || '').trim().toLowerCase();
  if (key === 'strong_buy') return 'Strong Buy';
  if (key === 'buy') return 'Buy';
  if (key === 'hold') return 'Neutral';
  if (key === 'underperform' || key === 'sell') return 'Sell';
  return null;
}

async function fetchChartData(symbol) {
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  let lastErr = null;

  for (const host of hosts) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?range=1y&interval=1d`;
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) {
        lastErr = new Error(`Yahoo chart HTTP ${res.status}`);
        continue;
      }
      const data = await res.json();
      const result = data?.chart?.result?.[0];
      if (!result) {
        const apiErr = data?.chart?.error?.description;
        lastErr = new Error(apiErr || `Ticker "${symbol}" not found`);
        continue;
      }

      const meta = result.meta || {};
      const rawCloses = result.indicators?.quote?.[0]?.close || [];
      const closes = rawCloses.filter((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
      const currentPrice = Number(meta.regularMarketPrice ?? closes[closes.length - 1]);

      if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
        lastErr = new Error(`No valid market price found for "${symbol}"`);
        continue;
      }

      return {
        ticker: String(meta.symbol || symbol).toUpperCase(),
        companyName: String(meta.longName || meta.shortName || '').trim(),
        currentPrice: Number(currentPrice.toFixed(4)),
        currency: String(meta.currency || 'USD').toUpperCase(),
        exchange: String(meta.exchangeName || '').trim(),
        closes,
      };
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr || new Error(`Ticker "${symbol}" not found`);
}

async function getYahooCrumb() {
  const now = Date.now();
  if (crumbCache.crumb && crumbCache.cookie && now - crumbCache.fetchedAt < CRUMB_TTL_MS) {
    return crumbCache;
  }

  try {
    const fcRes = await fetch('https://fc.yahoo.com', {
      headers: { 'User-Agent': USER_AGENT },
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    });

    let cookieHeader = '';
    if (typeof fcRes.headers.getSetCookie === 'function') {
      const cookies = fcRes.headers.getSetCookie();
      cookieHeader = cookies.map((c) => c.split(';')[0]).join('; ');
    } else {
      const rawCookie = fcRes.headers.get('set-cookie');
      if (rawCookie) {
        cookieHeader = rawCookie
          .split(/,(?=\s*[^;=,\s]+=)/)
          .map((part) => part.trim().split(';')[0])
          .filter(Boolean)
          .join('; ');
      }
    }

    if (!cookieHeader) return null;

    const crumbRes = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', {
      headers: { 'User-Agent': USER_AGENT, Cookie: cookieHeader },
      signal: AbortSignal.timeout(8000),
    });
    if (!crumbRes.ok) return null;
    const crumb = (await crumbRes.text()).trim();
    if (!crumb || crumb.includes('<')) return null;

    crumbCache = { crumb, cookie: cookieHeader, fetchedAt: now };
    return crumbCache;
  } catch {
    return null;
  }
}

async function fetchQuoteSummary(symbol, retryOnAuth = true) {
  const auth = await getYahooCrumb();
  if (!auth?.crumb || !auth?.cookie) return null;

  try {
    const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(
      symbol
    )}?modules=price,summaryDetail,assetProfile,financialData&crumb=${encodeURIComponent(auth.crumb)}`;

    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Cookie: auth.cookie,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(10000),
    });

    if ((res.status === 401 || res.status === 403) && retryOnAuth) {
      crumbCache = { crumb: null, cookie: null, fetchedAt: 0 };
      return fetchQuoteSummary(symbol, false);
    }

    if (!res.ok) return null;
    const json = await res.json();
    const summary = json?.quoteSummary?.result?.[0];
    if (!summary) return null;

    const rawMcap = summary.price?.marketCap?.raw ?? summary.summaryDetail?.marketCap?.raw;
    const hasMcap = rawMcap !== null && rawMcap !== undefined && rawMcap !== '';
    const marketCapM = hasMcap && Number.isFinite(Number(rawMcap))
      ? Math.round(Number(rawMcap) / 1_000_000)
      : null;

    const rawBeta = summary.summaryDetail?.beta?.raw;
    const hasBeta = rawBeta !== null && rawBeta !== undefined && rawBeta !== '';
    const beta1y = hasBeta && Number.isFinite(Number(rawBeta))
      ? Number(Number(rawBeta).toFixed(2))
      : null;

    const sector = String(summary.assetProfile?.sector || '').trim() || null;
    const analystRating = mapAnalystRating(summary.financialData?.recommendationKey);
    const longName = String(summary.price?.longName || summary.price?.shortName || '').trim() || null;

    return {
      marketCapM,
      beta1y,
      sector,
      analystRating,
      longName,
    };
  } catch {
    return null;
  }
}

export function normalizeSearchQuotes(quotes) {
  if (!Array.isArray(quotes)) return [];
  const seen = new Set();
  const normalized = [];

  for (const q of quotes) {
    const symbol = String(q?.symbol || '').trim().toUpperCase();
    const type = String(q?.quoteType || '').trim().toUpperCase();
    if (!symbol || seen.has(symbol)) continue;
    if (type && !ALLOWED_SEARCH_TYPES.has(type)) continue;

    seen.add(symbol);
    normalized.push({
      symbol,
      name: String(q?.longname || q?.shortname || symbol).trim(),
      exchange: String(q?.exchDisp || q?.exchange || '').trim(),
      type: type || 'EQUITY',
    });
  }

  return normalized.slice(0, 8);
}

export function pickFallbackSymbol(query, results, { allowFuzzy = false } = {}) {
  const clean = String(query || '').trim().toUpperCase();
  if (!clean || !Array.isArray(results) || results.length === 0) return null;

  const primary = results.filter((r) => PRIMARY_SEARCH_TYPES.has(String(r.type || '').toUpperCase()));
  const pool = primary.length > 0 ? primary : results;

  const exact = pool.find((r) => String(r.symbol || '').toUpperCase() === clean);
  if (exact) return exact.symbol;

  const suffixed = pool.find((r) => String(r.symbol || '').toUpperCase().startsWith(`${clean}.`));
  if (suffixed) return suffixed.symbol;

  if (allowFuzzy && primary.length > 0) {
    return primary[0].symbol;
  }

  return null;
}

export async function searchTickers(rawQuery) {
  const query = String(rawQuery || '').trim();
  if (!query) return [];

  const cacheKey = query.toUpperCase();
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < SEARCH_TTL_MS) {
    return cached.data;
  }

  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  let lastErr = null;

  for (const host of hosts) {
    try {
      const url = `https://${host}/v1/finance/search?q=${encodeURIComponent(
        query
      )}&quotesCount=10&newsCount=0&enableFuzzyQuery=false`;
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        lastErr = new Error(`Yahoo search HTTP ${res.status}`);
        continue;
      }
      const data = await res.json();
      const results = normalizeSearchQuotes(data?.quotes);
      if (searchCache.size >= MAX_SEARCH_CACHE_ENTRIES) {
        const oldestKey = searchCache.keys().next().value;
        if (oldestKey !== undefined) searchCache.delete(oldestKey);
      }
      searchCache.set(cacheKey, { ts: Date.now(), data: results });
      return results;
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr || new Error('Ticker search failed');
}

async function fetchRawFxPair(from, to) {
  const pair = `${from}${to}=X`;
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  let lastErr = null;

  for (const host of hosts) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(pair)}?range=5d&interval=1d`;
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        lastErr = new Error(`Yahoo FX HTTP ${res.status}`);
        continue;
      }
      const data = await res.json();
      const result = data?.chart?.result?.[0];
      const meta = result?.meta || {};
      const rawCloses = result?.indicators?.quote?.[0]?.close || [];
      const closes = rawCloses.filter((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
      const rate = Number(meta.regularMarketPrice ?? closes[closes.length - 1]);
      if (Number.isFinite(rate) && rate > 0) {
        return rate;
      }
      lastErr = new Error(`Invalid FX rate for ${pair}`);
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr || new Error(`FX pair ${pair} not available`);
}

export async function getFxRate(fromCurrency, toCurrency) {
  const from = normalizeCurrency(fromCurrency, '');
  const to = normalizeCurrency(toCurrency, '');
  if (!from || !to) {
    throw new Error('Valid 3-letter "from" and "to" currency codes are required');
  }
  const nowIso = new Date().toISOString();
  if (from === to) {
    return { from, to, rate: 1, fetchedAt: nowIso };
  }

  const cacheKey = `${from}->${to}`;
  const cached = fxCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < FX_TTL_MS) {
    return cached.data;
  }

  let rate;
  try {
    rate = await fetchRawFxPair(from, to);
  } catch (directErr) {
    try {
      const inv = await fetchRawFxPair(to, from);
      rate = 1 / inv;
    } catch {
      throw directErr;
    }
  }

  const rounded = Number(rate.toFixed(6));
  const payload = { from, to, rate: rounded, fetchedAt: nowIso };
  const now = Date.now();
  fxCache.set(cacheKey, { ts: now, data: payload });
  fxCache.set(`${to}->${from}`, {
    ts: now,
    data: { from: to, to: from, rate: Number((1 / rate).toFixed(6)), fetchedAt: nowIso },
  });
  return payload;
}

export async function getTickerSnapshot(rawTicker, options = {}) {
  const ticker = String(rawTicker || '').trim().toUpperCase();
  if (!ticker) {
    throw new Error('Ticker symbol is required');
  }
  const allowFuzzyFallback = Boolean(options.allowFuzzyFallback);
  const baseCurrency = options.baseCurrency ? normalizeCurrency(options.baseCurrency, 'USD') : null;

  const attachFx = async (snap) => {
    if (!baseCurrency) return snap;
    const snapCurrency = normalizeCurrency(snap.currency, 'USD');
    if (snapCurrency === baseCurrency) {
      return { ...snap, baseCurrency, fxRateToBase: 1 };
    }
    try {
      const fx = await getFxRate(snapCurrency, baseCurrency);
      return { ...snap, baseCurrency, fxRateToBase: fx.rate };
    } catch {
      return { ...snap, baseCurrency, fxRateToBase: null };
    }
  };

  const cached = snapshotCache.get(ticker);
  if (cached && Date.now() - cached.ts < SNAPSHOT_TTL_MS) {
    return attachFx(cached.data);
  }

  let resolvedTicker = ticker;
  let chart;
  let summary = null;

  try {
    const summaryPromise = fetchQuoteSummary(ticker).catch(() => null);
    chart = await fetchChartData(ticker);
    summary = await summaryPromise;
  } catch (primaryErr) {
    const canTrySearch = !ticker.includes('.') || allowFuzzyFallback;
    if (!canTrySearch) {
      throw primaryErr;
    }

    let searchResults = [];
    try {
      searchResults = await searchTickers(ticker);
    } catch {
      throw primaryErr;
    }

    const fallbackSymbol = pickFallbackSymbol(ticker, searchResults, {
      allowFuzzy: allowFuzzyFallback,
    });
    if (!fallbackSymbol || fallbackSymbol === ticker) {
      throw primaryErr;
    }

    const cachedFallback = snapshotCache.get(fallbackSymbol);
    if (cachedFallback && Date.now() - cachedFallback.ts < SNAPSHOT_TTL_MS) {
      return attachFx(cachedFallback.data);
    }

    resolvedTicker = fallbackSymbol;
    const [fbChart, fbSummary] = await Promise.all([
      fetchChartData(fallbackSymbol),
      fetchQuoteSummary(fallbackSymbol).catch(() => null),
    ]);
    chart = fbChart;
    summary = fbSummary;
  }

  const ema10 = calcEmaSeries(chart.closes, 10);
  const ema21 = calcEmaSeries(chart.closes, 21);
  const ema50 = calcEmaSeries(chart.closes, 50);
  const rsi14 = calcRsi14(chart.closes);

  const below3Ema = Boolean(
    ema10 !== null &&
      ema21 !== null &&
      ema50 !== null &&
      chart.currentPrice < ema10 &&
      chart.currentPrice < ema21 &&
      chart.currentPrice < ema50
  );

  const finalTicker = chart.ticker || resolvedTicker;
  const snapshot = {
    ticker: finalTicker,
    companyName: summary?.longName || chart.companyName || finalTicker,
    sector: summary?.sector || '',
    currentPrice: chart.currentPrice,
    currency: normalizeCurrency(chart.currency, 'USD'),
    exchange: chart.exchange,
    marketCapM: summary?.marketCapM ?? null,
    beta1y: summary?.beta1y ?? null,
    analystRating: summary?.analystRating ?? null,
    rsi14,
    ema10,
    ema21,
    ema50,
    below3Ema,
    fundamentalsAvailable: Boolean(summary),
    fetchedAt: new Date().toISOString(),
  };

  const now = Date.now();
  snapshotCache.set(finalTicker, { ts: now, data: snapshot });
  if (finalTicker !== ticker && finalTicker.startsWith(`${ticker}.`)) {
    snapshotCache.set(ticker, { ts: now, data: snapshot });
  }
  return attachFx(snapshot);
}

function addDaysIso(isoDate, deltaDays) {
  const ms = Date.parse(`${String(isoDate).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(ms)) return isoDate;
  return new Date(ms + deltaDays * 86400000).toISOString().slice(0, 10);
}

function getLocalTodayIso() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function fetchBenchmarkRangeFromYahoo(symbol, fromIso, toIso) {
  const period1 = Math.floor(Date.parse(`${fromIso}T00:00:00Z`) / 1000);
  const period2 = Math.floor(Date.parse(`${addDaysIso(toIso, 2)}T00:00:00Z`) / 1000);
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  let lastErr = null;

  for (const host of hosts) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(
        symbol
      )}?period1=${period1}&period2=${period2}&interval=1d`;
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) {
        lastErr = new Error(`Yahoo benchmark HTTP ${res.status}`);
        continue;
      }
      const data = await res.json();
      const result = data?.chart?.result?.[0];
      if (!result) {
        lastErr = new Error(data?.chart?.error?.description || `Benchmark "${symbol}" not found`);
        continue;
      }

      const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
      const adjCloses = result.indicators?.adjclose?.[0]?.adjclose;
      const rawCloses = result.indicators?.quote?.[0]?.close;
      const closes = Array.isArray(adjCloses) && adjCloses.length === timestamps.length
        ? adjCloses
        : Array.isArray(rawCloses)
        ? rawCloses
        : [];

      const points = [];
      for (let i = 0; i < timestamps.length; i += 1) {
        const ts = Number(timestamps[i]);
        const closeVal = Number(closes[i] ?? rawCloses?.[i]);
        if (!Number.isFinite(ts) || !Number.isFinite(closeVal) || closeVal <= 0) continue;
        const dateStr = new Date(ts * 1000).toISOString().slice(0, 10);
        points.push({ date: dateStr, close: Number(closeVal.toFixed(4)) });
      }
      if (points.length === 0) {
        lastErr = new Error(`No historical benchmark prices returned for "${symbol}"`);
        continue;
      }
      return points;
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr || new Error(`Failed to fetch benchmark history for "${symbol}"`);
}

export async function getBenchmarkHistory(database, rawTicker, fromDate, toDate) {
  const ticker = normalizeBenchmarkTicker(rawTicker, DEFAULT_BENCHMARK_TICKER);
  const cleanTo =
    toDate && /^\d{4}-\d{2}-\d{2}/.test(String(toDate).trim())
      ? String(toDate).trim().slice(0, 10)
      : getLocalTodayIso();
  const cleanFrom =
    fromDate && /^\d{4}-\d{2}-\d{2}/.test(String(fromDate).trim())
      ? String(fromDate).trim().slice(0, 10)
      : addDaysIso(cleanTo, -365);
  const paddedFrom = addDaysIso(cleanFrom, -14);

  const readCached = () =>
    database
      .prepare(
        `SELECT trade_date AS date, close, updated_at
         FROM benchmark_prices
         WHERE ticker = ? AND trade_date >= ? AND trade_date <= ?
         ORDER BY trade_date ASC`
      )
      .all(ticker, paddedFrom, cleanTo);

  let rows = readCached();
  const nowMs = Date.now();
  const BENCHMARK_STALE_MS = 12 * 60 * 60 * 1000;

  let needsRefresh = rows.length === 0;
  if (!needsRefresh) {
    const earliestDate = rows[0].date;
    const latestRow = rows[rows.length - 1];
    const latestMs = Date.parse(latestRow.updated_at || '');
    const staleUpdate = !Number.isFinite(latestMs) || nowMs - latestMs > BENCHMARK_STALE_MS;
    const missingStart = earliestDate > addDaysIso(cleanFrom, 7);
    const missingEnd = latestRow.date < addDaysIso(cleanTo, -3) && staleUpdate;
    needsRefresh = missingStart || missingEnd;
  }

  let warning = null;
  let cached = !needsRefresh;

  if (needsRefresh) {
    try {
      const fetched = await fetchBenchmarkRangeFromYahoo(ticker, paddedFrom, cleanTo);
      const nowIso = new Date().toISOString();
      const upsert = database.prepare(`
        INSERT INTO benchmark_prices (ticker, trade_date, close, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(ticker, trade_date) DO UPDATE SET
          close = excluded.close,
          updated_at = excluded.updated_at
      `);
      database.exec('BEGIN');
      try {
        for (const pt of fetched) {
          upsert.run(ticker, pt.date, pt.close, nowIso);
        }
        database.exec('COMMIT');
      } catch (err) {
        try {
          database.exec('ROLLBACK');
        } catch {
          // Ignore rollback error
        }
        throw err;
      }
      rows = readCached();
      cached = false;
    } catch (err) {
      warning = err instanceof Error ? err.message : 'Benchmark lookup unavailable';
      if (rows.length === 0) {
        return {
          ticker,
          points: [],
          cached: false,
          fetchedAt: new Date().toISOString(),
          warning,
        };
      }
      cached = true;
    }
  }

  return {
    ticker,
    points: rows.map((r) => ({ date: r.date, close: Number(r.close) })),
    cached,
    fetchedAt: new Date().toISOString(),
    warning,
  };
}
