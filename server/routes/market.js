import { Router } from 'express';
import { db } from '../db.js';
import { getTickerSnapshot } from '../services/marketData.js';

const router = Router();

router.get('/lookup', async (req, res) => {
  const ticker = String(req.query.ticker || '').trim();
  if (!ticker) {
    return res.status(400).json({ error: 'Query parameter "ticker" is required' });
  }

  try {
    const snapshot = await getTickerSnapshot(ticker);
    res.json(snapshot);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Market lookup failed';
    const status = msg.toLowerCase().includes('not found') ? 404 : 400;
    res.status(status).json({ error: msg });
  }
});

router.post('/refresh-active', async (_req, res) => {
  const activeRows = db
    .prepare("SELECT id, ticker FROM trades WHERE status IN ('OPEN', 'PARTIAL')")
    .all();

  if (activeRows.length === 0) {
    return res.json({ updated: [], failed: [] });
  }

  const uniqueTickers = Array.from(
    new Set(activeRows.map((r) => String(r.ticker || '').trim().toUpperCase()).filter(Boolean))
  );

  const settled = await Promise.allSettled(
    uniqueTickers.map(async (ticker) => ({
      ticker,
      snapshot: await getTickerSnapshot(ticker),
    }))
  );

  const now = new Date().toISOString();
  const updateStmt = db.prepare('UPDATE trades SET current_price = ?, updated_at = ? WHERE id = ?');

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
        updateStmt.run(snap.currentPrice, now, row.id);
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
