import { Router } from 'express';
import { db, mapTradeRow } from '../db.js';
import { getFxRate, normalizeCurrency } from '../services/marketData.js';
import {
  DEFAULT_BASE_MAX_POS_PCT,
  DEFAULT_SWING_POOL_RISK_PCT,
  DEFAULT_TARGET_SIMULTANEOUS_STOCKS,
  MIN_STOP_LOSS_PCT,
  calcBetaMaxPositionPct,
  calcBetaStopLossPct,
  evaluatePositionSizeCap,
} from '../../shared/positionSizing.js';
import {
  DEFAULT_BENCHMARK_TICKER,
  DEFAULT_MAX_OPEN_RISK_PCT,
  calcPortfolioRiskExposure,
  normalizeBenchmarkTicker,
} from '../../shared/portfolioAnalytics.js';

const router = Router();

export { calcBetaStopLossPct };

export function calcBetaMaxPct(
  beta,
  baseMaxPct = DEFAULT_BASE_MAX_POS_PCT,
  stopLossPct,
  riskPerTradePct = DEFAULT_SWING_POOL_RISK_PCT
) {
  return calcBetaMaxPositionPct(beta, stopLossPct, baseMaxPct, riskPerTradePct);
}

export function buildPortfolioSummary() {
  const rawConfig = db.prepare('SELECT * FROM portfolio_config WHERE id = 1').get();
  const baseCurrency = normalizeCurrency(rawConfig?.base_currency, 'USD');
  const swingRiskPerTradePct = Number(
    rawConfig?.swing_risk_per_trade_pct ?? DEFAULT_SWING_POOL_RISK_PCT
  );
  const targetSimultaneousStocks = Math.max(
    1,
    Math.round(Number(rawConfig?.target_simultaneous_stocks ?? DEFAULT_TARGET_SIMULTANEOUS_STOCKS))
  );
  const benchmarkTicker = normalizeBenchmarkTicker(
    rawConfig?.benchmark_ticker,
    DEFAULT_BENCHMARK_TICKER
  );
  const maxOpenRiskPct = Math.max(
    1,
    Math.min(50, Number(rawConfig?.max_open_risk_pct ?? DEFAULT_MAX_OPEN_RISK_PCT) || DEFAULT_MAX_OPEN_RISK_PCT)
  );
  const config = rawConfig
    ? {
        ...rawConfig,
        base_currency: baseCurrency,
        swing_risk_per_trade_pct: swingRiskPerTradePct,
        target_simultaneous_stocks: targetSimultaneousStocks,
        benchmark_ticker: benchmarkTicker,
        max_open_risk_pct: maxOpenRiskPct,
        onboarding_completed: Boolean(rawConfig.onboarding_completed),
      }
    : rawConfig;
  const rawEtfs = db.prepare('SELECT * FROM etf_holdings ORDER BY ticker ASC').all();
  const etfs = rawEtfs.map((e) => {
    const currency = normalizeCurrency(e.currency, baseCurrency);
    const rawFx = Number(e.fx_rate_to_base);
    const fx = currency === baseCurrency ? 1 : Number.isFinite(rawFx) && rawFx > 0 ? rawFx : 1;
    return {
      ...e,
      currency,
      fx_rate_to_base: fx,
      value_base: Number((Number(e.value_usd) * fx).toFixed(2)),
    };
  });
  const activeTrades = db
    .prepare("SELECT * FROM trades WHERE status IN ('OPEN', 'PARTIAL') AND COALESCE(is_demo, 0) = 0 AND COALESCE(is_paper, 0) = 0 ORDER BY entry_date DESC")
    .all()
    .map(mapTradeRow);

  const totalCapital = Number(config?.total_capital ?? 50000);
  const swingTargetPct = Number(config?.swing_target_pct ?? 55);
  const etfTargetPct = Number(config?.etf_target_pct ?? 30);
  const cashTargetPct = Number(config?.cash_target_pct ?? 15);
  const baseMaxPosPct = Number(config?.base_max_pos_pct ?? DEFAULT_BASE_MAX_POS_PCT);

  const swingTargetUsd = Number(((totalCapital * swingTargetPct) / 100).toFixed(2));
  const etfTargetUsd = Number(((totalCapital * etfTargetPct) / 100).toFixed(2));
  const cashTargetUsd = Number(((totalCapital * cashTargetPct) / 100).toFixed(2));

  const swingDeployedUsd = Number(
    activeTrades
      .reduce((sum, t) => sum + Number(t.remaining_shares) * Number(t.entry_price) * Number(t.fx_rate_to_base || 1), 0)
      .toFixed(2)
  );
  const swingMarketValueUsd = Number(
    activeTrades
      .reduce((sum, t) => sum + Number(t.remaining_shares) * Number(t.current_price) * Number(t.fx_rate_to_base || 1), 0)
      .toFixed(2)
  );
  const swingAvailableUsd = Number((swingTargetUsd - swingDeployedUsd).toFixed(2));
  const swingPoolUsedPct =
    swingTargetUsd > 0 ? Number(((swingDeployedUsd / swingTargetUsd) * 100).toFixed(1)) : 0;

  const etfActualUsd = Number(
    etfs.reduce((sum, e) => sum + Number(e.value_base), 0).toFixed(2)
  );
  const cashActualUsd = Number((totalCapital - swingDeployedUsd - etfActualUsd).toFixed(2));
  const riskExposure = calcPortfolioRiskExposure({
    activeTrades,
    swingTargetUsd,
    totalCapital,
    etfActualUsd,
    maxOpenRiskPct,
  });

  const oversizedPositions = [];
  for (const t of activeTrades) {
    const rawDeployedUsd =
      Number(t.remaining_shares) * Number(t.entry_price) * Number(t.fx_rate_to_base || 1);
    const sizeCheck = evaluatePositionSizeCap({
      positionSizeBaseUsd: rawDeployedUsd,
      swingTargetUsd,
      beta1y: t.beta_1y,
      entryPrice: t.entry_price,
      stopLossPrice: t.stop_loss_price,
      fallbackStopLossPct: MIN_STOP_LOSS_PCT,
      baseMaxPosPct,
      riskPerTradePct: swingRiskPerTradePct,
    });
    if (sizeCheck.isOversized) {
      oversizedPositions.push({
        id: t.id,
        ticker: t.ticker,
        beta_1y: t.beta_1y,
        deployedUsd: sizeCheck.deployedBaseUsd,
        pctOfSwingPool: sizeCheck.pctOfSwingPoolRounded,
        maxAllowedPct: sizeCheck.maxAllowedPct,
      });
    }
  }

  // Correlation conflicts across open/partial trades (case-insensitive, ignoring generic placeholders)
  const PLACEHOLDER_SECTORS = new Set(['general', 'uncategorized', 'unassigned']);
  const sectorMap = new Map();
  const corrMap = new Map();
  for (const t of activeTrades) {
    const sector = (t.sector || '').trim();
    const sectorKey = sector.toLowerCase();
    if (sector && !PLACEHOLDER_SECTORS.has(sectorKey)) {
      if (!sectorMap.has(sectorKey)) sectorMap.set(sectorKey, { label: sector, tickers: [] });
      sectorMap.get(sectorKey).tickers.push(t.ticker);
    }
    const group = (t.correlation_group || '').trim();
    const groupKey = group.toLowerCase();
    if (group) {
      if (!corrMap.has(groupKey)) corrMap.set(groupKey, { label: group, tickers: [] });
      corrMap.get(groupKey).tickers.push(t.ticker);
    }
  }

  const correlationConflicts = [];
  for (const { label, tickers } of sectorMap.values()) {
    if (tickers.length > 1) {
      correlationConflicts.push({ type: 'Sector', label, tickers });
    }
  }
  for (const { label, tickers } of corrMap.values()) {
    if (tickers.length > 1) {
      correlationConflicts.push({ type: 'Correlation Group', label, tickers });
    }
  }

  return {
    config,
    etfs,
    metrics: {
      baseCurrency,
      totalCapital,
      swingTargetPct,
      etfTargetPct,
      cashTargetPct,
      baseMaxPosPct,
      swingRiskPerTradePct,
      targetSimultaneousStocks,
      swingTargetUsd,
      swingDeployedUsd,
      swingMarketValueUsd,
      swingAvailableUsd,
      swingPoolUsedPct,
      swingActualPct: totalCapital > 0 ? Number(((swingDeployedUsd / totalCapital) * 100).toFixed(2)) : 0,
      etfTargetUsd,
      etfActualUsd,
      etfActualPct: totalCapital > 0 ? Number(((etfActualUsd / totalCapital) * 100).toFixed(2)) : 0,
      cashTargetUsd,
      cashActualUsd,
      cashActualPct: totalCapital > 0 ? Number(((cashActualUsd / totalCapital) * 100).toFixed(2)) : 0,
      activeCount: activeTrades.length,
      benchmarkTicker,
      weightedSwingBeta: riskExposure.weightedSwingBeta,
      totalPortfolioBeta: riskExposure.totalPortfolioBeta,
      totalOpenRiskUsd: riskExposure.totalOpenRiskUsd,
      totalOpenRiskPct: riskExposure.totalOpenRiskPct,
      maxOpenRiskPct: riskExposure.maxOpenRiskPct,
      openRiskExceeded: riskExposure.openRiskExceeded,
      oversizedPositions,
      correlationConflicts,
    },
  };
}

router.get('/', (_req, res) => {
  res.json(buildPortfolioSummary());
});

router.put('/config', async (req, res) => {
  const {
    total_capital,
    base_currency,
    swing_target_pct,
    etf_target_pct,
    cash_target_pct,
    base_max_pos_pct,
    swing_risk_per_trade_pct,
    target_simultaneous_stocks,
    benchmark_ticker,
    max_open_risk_pct,
    onboarding_completed,
  } = req.body || {};

  const current = db.prepare('SELECT * FROM portfolio_config WHERE id = 1').get();
  if (!current) {
    return res.status(404).json({ error: 'Portfolio config not initialized' });
  }

  const prevBaseCurrency = normalizeCurrency(current.base_currency, 'USD');
  let nextBaseCurrency = prevBaseCurrency;
  if (base_currency !== undefined && base_currency !== null && String(base_currency).trim() !== '') {
    const normalized = normalizeCurrency(base_currency, '');
    if (!normalized) {
      return res.status(400).json({ error: 'Base currency must be a valid 3-letter ISO code (e.g. CHF, USD, EUR)' });
    }
    nextBaseCurrency = normalized;
  }

  const nextTotal = Number(total_capital ?? current.total_capital);
  const nextSwing = Number(swing_target_pct ?? current.swing_target_pct);
  const nextEtf = Number(etf_target_pct ?? current.etf_target_pct);
  const nextCash = Number(cash_target_pct ?? current.cash_target_pct);
  const nextBaseMax = Number(base_max_pos_pct ?? current.base_max_pos_pct);
  const nextRiskPct = Number(
    swing_risk_per_trade_pct ?? current.swing_risk_per_trade_pct ?? DEFAULT_SWING_POOL_RISK_PCT
  );
  const nextTargetStocks = Math.round(
    Number(target_simultaneous_stocks ?? current.target_simultaneous_stocks ?? DEFAULT_TARGET_SIMULTANEOUS_STOCKS)
  );
  let nextBenchmarkTicker = normalizeBenchmarkTicker(
    current.benchmark_ticker,
    DEFAULT_BENCHMARK_TICKER
  );
  if (benchmark_ticker !== undefined && benchmark_ticker !== null && String(benchmark_ticker).trim() !== '') {
    const cleanedBench = normalizeBenchmarkTicker(benchmark_ticker, '');
    if (!cleanedBench) {
      return res.status(400).json({ error: 'Benchmark ticker must be 1–15 valid ticker characters (e.g. SPY, VOO, QQQ)' });
    }
    nextBenchmarkTicker = cleanedBench;
  }
  const nextMaxOpenRiskPct = Number(
    max_open_risk_pct ?? current.max_open_risk_pct ?? DEFAULT_MAX_OPEN_RISK_PCT
  );
  const nextOnboarded =
    onboarding_completed !== undefined
      ? (onboarding_completed ? 1 : 0)
      : Number(current.onboarding_completed ?? 0);

  if (!Number.isFinite(nextTotal) || nextTotal <= 0) {
    return res.status(400).json({ error: 'Total capital must be greater than 0' });
  }
  if (
    !Number.isFinite(nextSwing) ||
    !Number.isFinite(nextEtf) ||
    !Number.isFinite(nextCash) ||
    nextSwing < 0 ||
    nextSwing > 100 ||
    nextEtf < 0 ||
    nextEtf > 100 ||
    nextCash < 0 ||
    nextCash > 100
  ) {
    return res.status(400).json({ error: 'Each allocation percentage must be between 0% and 100%' });
  }
  if (Math.abs(nextSwing + nextEtf + nextCash - 100) > 0.01) {
    return res.status(400).json({ error: 'Target allocation percentages must sum to 100%' });
  }
  if (!Number.isFinite(nextBaseMax) || nextBaseMax < 5 || nextBaseMax > 100) {
    return res.status(400).json({ error: 'Hard max single position (%) must be between 5 and 100' });
  }
  if (!Number.isFinite(nextRiskPct) || nextRiskPct < 0.25 || nextRiskPct > 25) {
    return res.status(400).json({ error: 'Max risk per trade (% of swing pool) must be between 0.25 and 25' });
  }
  if (!Number.isFinite(nextTargetStocks) || nextTargetStocks < 1 || nextTargetStocks > 20) {
    return res.status(400).json({ error: 'Target simultaneous stocks must be between 1 and 20' });
  }
  if (!Number.isFinite(nextMaxOpenRiskPct) || nextMaxOpenRiskPct < 1 || nextMaxOpenRiskPct > 50) {
    return res.status(400).json({ error: 'Max combined open risk (% of swing pool) must be between 1 and 50' });
  }

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE portfolio_config
    SET total_capital = ?, base_currency = ?, swing_target_pct = ?, etf_target_pct = ?, cash_target_pct = ?, base_max_pos_pct = ?, swing_risk_per_trade_pct = ?, target_simultaneous_stocks = ?, benchmark_ticker = ?, max_open_risk_pct = ?, onboarding_completed = ?, updated_at = ?
    WHERE id = 1
  `).run(
    nextTotal,
    nextBaseCurrency,
    nextSwing,
    nextEtf,
    nextCash,
    nextBaseMax,
    nextRiskPct,
    nextTargetStocks,
    nextBenchmarkTicker,
    nextMaxOpenRiskPct,
    nextOnboarded,
    now
  );

  // Rebase FX rates on existing trades & ETFs whenever base_currency changes
  if (nextBaseCurrency !== prevBaseCurrency) {
    const allTrades = db.prepare('SELECT id, status, currency, fx_rate_to_base FROM trades').all();
    const allEtfs = db.prepare('SELECT id, currency, fx_rate_to_base FROM etf_holdings').all();

    const neededCurrencies = new Set([prevBaseCurrency]);
    for (const row of [...allTrades, ...allEtfs]) {
      const c = normalizeCurrency(row.currency, prevBaseCurrency);
      if (c !== nextBaseCurrency) neededCurrencies.add(c);
    }

    const rateToNewBase = new Map([[nextBaseCurrency, 1]]);
    await Promise.allSettled(
      Array.from(neededCurrencies).map(async (c) => {
        if (c === nextBaseCurrency) return;
        const fx = await getFxRate(c, nextBaseCurrency);
        rateToNewBase.set(c, fx.rate);
      })
    );
    const prevToNew = rateToNewBase.get(prevBaseCurrency) ?? null;

    const updateTradeFx = db.prepare('UPDATE trades SET fx_rate_to_base = ? WHERE id = ?');
    for (const t of allTrades) {
      const c = normalizeCurrency(t.currency, prevBaseCurrency);
      if (c === nextBaseCurrency) {
        updateTradeFx.run(1, t.id);
      } else if (t.status === 'CLOSED' && prevToNew) {
        const oldFx = Number(t.fx_rate_to_base) > 0 ? Number(t.fx_rate_to_base) : 1;
        updateTradeFx.run(Number((oldFx * prevToNew).toFixed(6)), t.id);
      } else if (rateToNewBase.has(c)) {
        updateTradeFx.run(rateToNewBase.get(c), t.id);
      }
    }

    const updateEtfFx = db.prepare('UPDATE etf_holdings SET fx_rate_to_base = ? WHERE id = ?');
    for (const e of allEtfs) {
      const c = normalizeCurrency(e.currency, prevBaseCurrency);
      if (c === nextBaseCurrency) {
        updateEtfFx.run(1, e.id);
      } else if (rateToNewBase.has(c)) {
        updateEtfFx.run(rateToNewBase.get(c), e.id);
      }
    }
  }

  res.json(buildPortfolioSummary());
});

router.post('/etfs', async (req, res) => {
  const { ticker, name, shares = 0, avg_cost = 0, value_usd, currency, fx_rate_to_base, notes = '' } = req.body || {};
  if (!ticker || !String(ticker).trim()) {
    return res.status(400).json({ error: 'ETF ticker is required' });
  }
  const cfgRow = db.prepare('SELECT base_currency FROM portfolio_config WHERE id = 1').get();
  const baseCurrency = normalizeCurrency(cfgRow?.base_currency, 'USD');
  const cleanCurrency = normalizeCurrency(currency, baseCurrency);
  let fxRate = 1;
  if (cleanCurrency !== baseCurrency) {
    const parsedFx = Number(fx_rate_to_base);
    if (Number.isFinite(parsedFx) && parsedFx > 0) {
      fxRate = parsedFx;
    } else {
      try {
        const fx = await getFxRate(cleanCurrency, baseCurrency);
        fxRate = fx.rate;
      } catch {
        fxRate = 1;
      }
    }
  }

  const cleanTicker = String(ticker).trim().toUpperCase();
  const cleanName = String(name || cleanTicker).trim();
  const numShares = Number(shares === '' || shares === null ? 0 : shares);
  const numAvg = Number(avg_cost === '' || avg_cost === null ? 0 : avg_cost);
  const hasExplicitVal = value_usd !== undefined && value_usd !== null && value_usd !== '';
  const numVal = hasExplicitVal
    ? Number(value_usd)
    : Number((numShares * numAvg).toFixed(2));

  if (!Number.isFinite(numShares) || numShares < 0 || !Number.isFinite(numAvg) || numAvg < 0 || !Number.isFinite(numVal) || numVal < 0) {
    return res.status(400).json({ error: 'ETF shares, average cost, and value must be non-negative numbers' });
  }

  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO etf_holdings (ticker, name, currency, fx_rate_to_base, shares, avg_cost, value_usd, notes, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(cleanTicker, cleanName, cleanCurrency, fxRate, numShares, numAvg, Number(numVal.toFixed(2)), String(notes || ''), now);

  res.status(201).json(buildPortfolioSummary());
});

router.put('/etfs/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM etf_holdings WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: 'ETF holding not found' });
  }

  const cfgRow = db.prepare('SELECT base_currency FROM portfolio_config WHERE id = 1').get();
  const baseCurrency = normalizeCurrency(cfgRow?.base_currency, 'USD');

  const { ticker, name, shares, avg_cost, value_usd, currency, fx_rate_to_base, notes } = req.body || {};
  const cleanTicker = String(ticker ?? existing.ticker).trim().toUpperCase();
  if (!cleanTicker) {
    return res.status(400).json({ error: 'ETF ticker is required' });
  }
  const cleanName = String(name ?? existing.name).trim() || cleanTicker;
  const cleanCurrency = currency !== undefined
    ? normalizeCurrency(currency, baseCurrency)
    : normalizeCurrency(existing.currency, baseCurrency);
  const currencyChanged = cleanCurrency !== normalizeCurrency(existing.currency, baseCurrency);

  let fxRate = 1;
  if (cleanCurrency !== baseCurrency) {
    const parsedFx = Number(fx_rate_to_base);
    if (fx_rate_to_base !== undefined && Number.isFinite(parsedFx) && parsedFx > 0) {
      fxRate = parsedFx;
    } else if (!currencyChanged && Number(existing.fx_rate_to_base) > 0) {
      fxRate = Number(existing.fx_rate_to_base);
    } else {
      try {
        const fx = await getFxRate(cleanCurrency, baseCurrency);
        fxRate = fx.rate;
      } catch {
        fxRate = 1;
      }
    }
  }

  const numShares = Number(shares ?? existing.shares);
  const numAvg = Number(avg_cost ?? existing.avg_cost);
  const hasExplicitVal = value_usd !== undefined && value_usd !== null && value_usd !== '';
  const numVal = hasExplicitVal
    ? Number(value_usd)
    : (shares !== undefined || avg_cost !== undefined) && numShares > 0 && numAvg > 0
    ? Number((numShares * numAvg).toFixed(2))
    : Number(existing.value_usd);

  if (!Number.isFinite(numShares) || numShares < 0 || !Number.isFinite(numAvg) || numAvg < 0 || !Number.isFinite(numVal) || numVal < 0) {
    return res.status(400).json({ error: 'ETF shares, average cost, and value must be non-negative numbers' });
  }

  const cleanNotes = String(notes ?? existing.notes ?? '');
  const now = new Date().toISOString();

  db.prepare(`
    UPDATE etf_holdings
    SET ticker = ?, name = ?, currency = ?, fx_rate_to_base = ?, shares = ?, avg_cost = ?, value_usd = ?, notes = ?, updated_at = ?
    WHERE id = ?
  `).run(cleanTicker, cleanName, cleanCurrency, fxRate, numShares, numAvg, Number(numVal.toFixed(2)), cleanNotes, now, id);

  res.json(buildPortfolioSummary());
});

router.delete('/etfs/:id', (req, res) => {
  const id = Number(req.params.id);
  const info = db.prepare('DELETE FROM etf_holdings WHERE id = ?').run(id);
  if (info.changes === 0) {
    return res.status(404).json({ error: 'ETF holding not found' });
  }
  res.json(buildPortfolioSummary());
});

export default router;
