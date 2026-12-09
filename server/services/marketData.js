const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SNAPSHOT_TTL_MS = 60 * 1000;
const CRUMB_TTL_MS = 30 * 60 * 1000;

const snapshotCache = new Map();
let crumbCache = { crumb: null, cookie: null, fetchedAt: 0 };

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

  if (avgLoss === 0) return 100;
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
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?range=6mo&interval=1d`;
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
          .split(',')
          .map((part) => part.trim().split(';')[0])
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

async function fetchQuoteSummary(symbol) {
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

    if (!res.ok) return null;
    const json = await res.json();
    const summary = json?.quoteSummary?.result?.[0];
    if (!summary) return null;

    const rawMcap = summary.price?.marketCap?.raw ?? summary.summaryDetail?.marketCap?.raw;
    const marketCapM = Number.isFinite(Number(rawMcap)) ? Math.round(Number(rawMcap) / 1_000_000) : null;

    const rawBeta = summary.summaryDetail?.beta?.raw;
    const beta1y = Number.isFinite(Number(rawBeta)) ? Number(Number(rawBeta).toFixed(2)) : null;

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

export async function getTickerSnapshot(rawTicker) {
  const ticker = String(rawTicker || '').trim().toUpperCase();
  if (!ticker) {
    throw new Error('Ticker symbol is required');
  }

  const cached = snapshotCache.get(ticker);
  if (cached && Date.now() - cached.ts < SNAPSHOT_TTL_MS) {
    return cached.data;
  }

  const [chart, summary] = await Promise.all([
    fetchChartData(ticker),
    fetchQuoteSummary(ticker).catch(() => null),
  ]);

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

  const snapshot = {
    ticker: chart.ticker || ticker,
    companyName: summary?.longName || chart.companyName || ticker,
    sector: summary?.sector || '',
    currentPrice: chart.currentPrice,
    currency: chart.currency,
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

  snapshotCache.set(ticker, { ts: Date.now(), data: snapshot });
  return snapshot;
}
