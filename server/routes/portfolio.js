import { Router } from 'express';
import { db, mapTradeRow } from '../db.js';

const router = Router();

export function calcBetaMaxPct(beta, baseMaxPct) {
  const b = Number(beta) || 1;
  const base = Number(baseMaxPct) || 20;
  if (b <= 1.1) return Math.min(25, Math.max(5, base));
  const scaled = base * (1.1 / b);
  return Math.max(5, Math.min(25, Number(scaled.toFixed(2))));
}

export function buildPortfolioSummary() {
  const rawConfig = db.prepare('SELECT * FROM portfolio_config WHERE id = 1').get();
  const config = rawConfig
    ? { ...rawConfig, onboarding_completed: Boolean(rawConfig.onboarding_completed) }
    : rawConfig;
  const etfs = db.prepare('SELECT * FROM etf_holdings ORDER BY ticker ASC').all();
  const activeTrades = db
    .prepare("SELECT * FROM trades WHERE status IN ('OPEN', 'PARTIAL') AND COALESCE(is_demo, 0) = 0 ORDER BY entry_date DESC")
    .all()
    .map(mapTradeRow);

  const totalCapital = Number(config?.total_capital ?? 50000);
  const swingTargetPct = Number(config?.swing_target_pct ?? 55);
  const etfTargetPct = Number(config?.etf_target_pct ?? 30);
  const cashTargetPct = Number(config?.cash_target_pct ?? 15);
  const baseMaxPosPct = Number(config?.base_max_pos_pct ?? 20);

  const swingTargetUsd = Number(((totalCapital * swingTargetPct) / 100).toFixed(2));
  const etfTargetUsd = Number(((totalCapital * etfTargetPct) / 100).toFixed(2));
  const cashTargetUsd = Number(((totalCapital * cashTargetPct) / 100).toFixed(2));

  const swingDeployedUsd = Number(
    activeTrades
      .reduce((sum, t) => sum + Number(t.remaining_shares) * Number(t.entry_price), 0)
      .toFixed(2)
  );
  const swingAvailableUsd = Number((swingTargetUsd - swingDeployedUsd).toFixed(2));

  const etfActualUsd = Number(
    etfs.reduce((sum, e) => sum + Number(e.value_usd), 0).toFixed(2)
  );
  const cashActualUsd = Number((totalCapital - swingDeployedUsd - etfActualUsd).toFixed(2));

  const oversizedPositions = [];
  for (const t of activeTrades) {
    const deployedUsd = Number(t.remaining_shares) * Number(t.entry_price);
    const pctOfSwingPool = swingTargetUsd > 0 ? (deployedUsd / swingTargetUsd) * 100 : 0;
    const maxAllowedPct = calcBetaMaxPct(t.beta_1y, baseMaxPosPct);
    if (pctOfSwingPool > maxAllowedPct + 0.1) {
      oversizedPositions.push({
        id: t.id,
        ticker: t.ticker,
        beta_1y: t.beta_1y,
        deployedUsd: Number(deployedUsd.toFixed(2)),
        pctOfSwingPool: Number(pctOfSwingPool.toFixed(2)),
        maxAllowedPct,
      });
    }
  }

  // Correlation conflicts across open/partial trades
  const sectorMap = new Map();
  const corrMap = new Map();
  for (const t of activeTrades) {
    const sector = (t.sector || '').trim();
    if (sector) {
      if (!sectorMap.has(sector)) sectorMap.set(sector, []);
      sectorMap.get(sector).push(t.ticker);
    }
    const group = (t.correlation_group || '').trim();
    if (group) {
      if (!corrMap.has(group)) corrMap.set(group, []);
      corrMap.get(group).push(t.ticker);
    }
  }

  const correlationConflicts = [];
  for (const [label, tickers] of sectorMap.entries()) {
    if (tickers.length > 1) {
      correlationConflicts.push({ type: 'Sector', label, tickers });
    }
  }
  for (const [label, tickers] of corrMap.entries()) {
    if (tickers.length > 1) {
      correlationConflicts.push({ type: 'Correlation Group', label, tickers });
    }
  }

  return {
    config,
    etfs,
    metrics: {
      totalCapital,
      swingTargetPct,
      etfTargetPct,
      cashTargetPct,
      baseMaxPosPct,
      swingTargetUsd,
      swingDeployedUsd,
      swingAvailableUsd,
      swingActualPct: totalCapital > 0 ? Number(((swingDeployedUsd / totalCapital) * 100).toFixed(2)) : 0,
      etfTargetUsd,
      etfActualUsd,
      etfActualPct: totalCapital > 0 ? Number(((etfActualUsd / totalCapital) * 100).toFixed(2)) : 0,
      cashTargetUsd,
      cashActualUsd,
      cashActualPct: totalCapital > 0 ? Number(((cashActualUsd / totalCapital) * 100).toFixed(2)) : 0,
      activeCount: activeTrades.length,
      oversizedPositions,
      correlationConflicts,
    },
  };
}

router.get('/', (_req, res) => {
  res.json(buildPortfolioSummary());
});

router.put('/config', (req, res) => {
  const {
    total_capital,
    swing_target_pct,
    etf_target_pct,
    cash_target_pct,
    base_max_pos_pct,
    onboarding_completed,
  } = req.body || {};

  const current = db.prepare('SELECT * FROM portfolio_config WHERE id = 1').get();
  if (!current) {
    return res.status(404).json({ error: 'Portfolio config not initialized' });
  }

  const nextTotal = Number(total_capital ?? current.total_capital);
  const nextSwing = Number(swing_target_pct ?? current.swing_target_pct);
  const nextEtf = Number(etf_target_pct ?? current.etf_target_pct);
  const nextCash = Number(cash_target_pct ?? current.cash_target_pct);
  const nextBaseMax = Number(base_max_pos_pct ?? current.base_max_pos_pct);
  const nextOnboarded =
    onboarding_completed !== undefined
      ? (onboarding_completed ? 1 : 0)
      : Number(current.onboarding_completed ?? 0);

  if (nextTotal <= 0) {
    return res.status(400).json({ error: 'Total capital must be greater than 0' });
  }
  if (Math.abs(nextSwing + nextEtf + nextCash - 100) > 0.01) {
    return res.status(400).json({ error: 'Target allocation percentages must sum to 100%' });
  }

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE portfolio_config
    SET total_capital = ?, swing_target_pct = ?, etf_target_pct = ?, cash_target_pct = ?, base_max_pos_pct = ?, onboarding_completed = ?, updated_at = ?
    WHERE id = 1
  `).run(nextTotal, nextSwing, nextEtf, nextCash, nextBaseMax, nextOnboarded, now);

  res.json(buildPortfolioSummary());
});

router.post('/etfs', (req, res) => {
  const { ticker, name, shares = 0, avg_cost = 0, value_usd, notes = '' } = req.body || {};
  if (!ticker || !String(ticker).trim()) {
    return res.status(400).json({ error: 'ETF ticker is required' });
  }
  const cleanTicker = String(ticker).trim().toUpperCase();
  const cleanName = String(name || cleanTicker).trim();
  const numShares = Number(shares) || 0;
  const numAvg = Number(avg_cost) || 0;
  const numVal = value_usd !== undefined ? Number(value_usd) : Number((numShares * numAvg).toFixed(2));
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO etf_holdings (ticker, name, shares, avg_cost, value_usd, notes, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(cleanTicker, cleanName, numShares, numAvg, numVal, String(notes || ''), now);

  res.status(201).json(buildPortfolioSummary());
});

router.put('/etfs/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM etf_holdings WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: 'ETF holding not found' });
  }

  const { ticker, name, shares, avg_cost, value_usd, notes } = req.body || {};
  const cleanTicker = String(ticker ?? existing.ticker).trim().toUpperCase();
  const cleanName = String(name ?? existing.name).trim();
  const numShares = Number(shares ?? existing.shares);
  const numAvg = Number(avg_cost ?? existing.avg_cost);
  const numVal = value_usd !== undefined ? Number(value_usd) : Number(existing.value_usd);
  const cleanNotes = String(notes ?? existing.notes ?? '');
  const now = new Date().toISOString();

  db.prepare(`
    UPDATE etf_holdings
    SET ticker = ?, name = ?, shares = ?, avg_cost = ?, value_usd = ?, notes = ?, updated_at = ?
    WHERE id = ?
  `).run(cleanTicker, cleanName, numShares, numAvg, numVal, cleanNotes, now, id);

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
