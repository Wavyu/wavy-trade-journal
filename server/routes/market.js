import { Router } from 'express';
import { db } from '../db.js';
import {
  getBenchmarkHistory,
  getComparisonBundle,
  getFxRate,
  getGammaExposure,
  getSectorRotation,
  getTickerSnapshot,
  normalizeCurrency,
  searchTickers,
} from '../services/marketData.js';
import { DEFAULT_BENCHMARK_TICKER, normalizeBenchmarkTicker } from '../../shared/portfolioAnalytics.js';

const router = Router();

function getPortfolioBaseCurrency() {
  const row = db.prepare('SELECT base_currency FROM portfolio_config WHERE id = 1').get();
  return normalizeCurrency(row?.base_currency, 'USD');
}

function getPortfolioBenchmarkTicker() {
  const row = db.prepare('SELECT benchmark_ticker FROM portfolio_config WHERE id = 1').get();
  return normalizeBenchmarkTicker(row?.benchmark_ticker, DEFAULT_BENCHMARK_TICKER);
}

router.get('/benchmark', async (req, res) => {
  const rawTicker = req.query.ticker ? String(req.query.ticker) : getPortfolioBenchmarkTicker();
  const cleanTicker = normalizeBenchmarkTicker(rawTicker, '');
  if (!cleanTicker) {
    return res.status(400).json({ error: 'Invalid benchmark ticker symbol' });
  }
  try {
    const data = await getBenchmarkHistory(
      db,
      cleanTicker,
      req.query.from ? String(req.query.from) : undefined,
      req.query.to ? String(req.query.to) : undefined
    );
    res.json(data);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Benchmark lookup failed';
    res.status(502).json({ error: msg });
  }
});

router.get('/fx', async (req, res) => {
  const from = String(req.query.from || '').trim();
  const to = String(req.query.to || getPortfolioBaseCurrency()).trim();
  if (!from) {
    return res.status(400).json({ error: 'Query parameter "from" is required' });
  }
  try {
    const fx = await getFxRate(from, to);
    res.json(fx);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'FX lookup failed';
    const status = msg.toLowerCase().includes('required') ? 400 : 502;
    res.status(status).json({ error: msg });
  }
});

router.get('/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) {
    return res.json({ results: [] });
  }

  try {
    const results = await searchTickers(q);
    res.json({ results });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Ticker search failed';
    res.status(502).json({ error: msg, results: [] });
  }
});

router.get('/lookup', async (req, res) => {
  const ticker = String(req.query.ticker || '').trim();
  if (!ticker) {
    return res.status(400).json({ error: 'Query parameter "ticker" is required' });
  }

  try {
    const baseCurrency = req.query.base
      ? normalizeCurrency(req.query.base, getPortfolioBaseCurrency())
      : getPortfolioBaseCurrency();
    const snapshot = await getTickerSnapshot(ticker, { allowFuzzyFallback: true, baseCurrency });
    res.json(snapshot);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Market lookup failed';
    const lower = msg.toLowerCase();
    const status = lower.includes('not found')
      ? 404
      : lower.includes('required')
      ? 400
      : 502;
    res.status(status).json({ error: msg });
  }
});

router.get('/gex', async (req, res) => {
  const ticker = String(req.query.ticker || '').trim();
  if (!ticker) {
    return res.status(400).json({ error: 'Query parameter "ticker" is required' });
  }

  const rawExp = req.query.expiration ? Number(req.query.expiration) : null;
  const expiration = rawExp !== null && Number.isFinite(rawExp) && rawExp > 0 ? Math.trunc(rawExp) : null;
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';

  try {
    const gex = await getGammaExposure(ticker, { expiration, forceRefresh });
    res.json(gex);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gamma exposure lookup failed';
    const status = msg.toLowerCase().includes('required') ? 400 : 502;
    res.status(status).json({ error: msg });
  }
});

router.get('/sectors', async (req, res) => {
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  try {
    const data = await getSectorRotation({ forceRefresh });
    res.json(data);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Sector rotation lookup failed';
    res.status(502).json({ error: msg });
  }
});

router.post('/compare', async (req, res) => {
  const body = req.body || {};
  const tickers = Array.isArray(body.tickers) ? body.tickers : [];
  const activeTickers = Array.isArray(body.activeTickers) ? body.activeTickers : [];
  const forceRefresh = Boolean(body.refresh);

  if (tickers.length === 0) {
    return res.status(400).json({ error: 'At least one ticker symbol is required' });
  }

  try {
    const baseCurrency = body.baseCurrency
      ? normalizeCurrency(body.baseCurrency, getPortfolioBaseCurrency())
      : getPortfolioBaseCurrency();
    const bundle = await getComparisonBundle({
      candidateTickers: tickers,
      activeTickers,
      baseCurrency,
      forceRefresh,
    });
    res.json(bundle);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Stock comparison failed';
    const status = msg.toLowerCase().includes('required') ? 400 : 502;
    res.status(status).json({ error: msg });
  }
});

router.post('/refresh-active', async (_req, res) => {
  const baseCurrency = getPortfolioBaseCurrency();
  const activeRows = db
    .prepare("SELECT id, ticker, currency FROM trades WHERE status IN ('OPEN', 'PARTIAL')")
    .all();
  const etfRows = db.prepare('SELECT id, currency FROM etf_holdings').all();

  // Refresh live FX rates for all open/partial trades & ETFs in non-base currencies
  const fxCurrencies = new Set();
  for (const row of [...activeRows, ...etfRows]) {
    const c = normalizeCurrency(row.currency, baseCurrency);
    if (c !== baseCurrency) fxCurrencies.add(c);
  }
  const fxRateMap = new Map([[baseCurrency, 1]]);
  await Promise.allSettled(
    Array.from(fxCurrencies).map(async (c) => {
      const fx = await getFxRate(c, baseCurrency);
      fxRateMap.set(c, fx.rate);
    })
  );

  const now = new Date().toISOString();
  const updateEtfFxStmt = db.prepare('UPDATE etf_holdings SET fx_rate_to_base = ?, updated_at = ? WHERE id = ?');
  for (const etf of etfRows) {
    const c = normalizeCurrency(etf.currency, baseCurrency);
    const rate = fxRateMap.get(c);
    if (rate && Number.isFinite(rate) && rate > 0) {
      updateEtfFxStmt.run(rate, now, etf.id);
    }
  }

  if (activeRows.length === 0) {
    return res.json({ updated: [], failed: [] });
  }

  const uniqueTickers = Array.from(
    new Set(activeRows.map((r) => String(r.ticker || '').trim().toUpperCase()).filter(Boolean))
  );

  const settled = await Promise.allSettled(
    uniqueTickers.map(async (ticker) => ({
      ticker,
      snapshot: await getTickerSnapshot(ticker, { baseCurrency }),
    }))
  );

  const updateStmt = db.prepare('UPDATE trades SET current_price = ?, fx_rate_to_base = ?, updated_at = ? WHERE id = ?');
  const updatePriceOnlyStmt = db.prepare('UPDATE trades SET current_price = ?, updated_at = ? WHERE id = ?');

  const updated = [];
  const failed = [];

  for (let i = 0; i < settled.length; i += 1) {
    const ticker = uniqueTickers[i];
    const outcome = settled[i];

    if (outcome.status === 'fulfilled') {
      const snap = outcome.value.snapshot;
      const matchingRows = activeRows.filter(
        (r) => String(r.ticker || '').trim().toUpperCase() === ticker
      );
      for (const row of matchingRows) {
        const tradeCurrency = normalizeCurrency(row.currency, baseCurrency);
        const nextFx = fxRateMap.get(tradeCurrency) ?? (snap.currency === tradeCurrency ? snap.fxRateToBase : null);
        if (nextFx && Number.isFinite(nextFx) && nextFx > 0) {
          updateStmt.run(snap.currentPrice, nextFx, now, row.id);
        } else {
          updatePriceOnlyStmt.run(snap.currentPrice, now, row.id);
        }
      }
      updated.push({
        ticker,
        currentPrice: snap.currentPrice,
        rsi14: snap.rsi14,
        ema10: snap.ema10,
        ema21: snap.ema21,
        ema50: snap.ema50,
      });
    } else {
      failed.push({
        ticker,
        error: outcome.reason instanceof Error ? outcome.reason.message : 'Lookup failed',
      });
    }
  }

  res.json({ updated, failed });
});

export default router;
