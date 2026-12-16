import { Router } from 'express';
import { db } from '../db.js';
import { commitCsvImportTrades, previewCsvImport } from '../services/csvImport.js';

const router = Router();

router.post('/csv/preview', async (req, res) => {
  try {
    const { csvText, brokerHint, columnMap, resolveOnline } = req.body || {};
    if (!csvText || typeof csvText !== 'string' || !csvText.trim()) {
      return res.status(400).json({ error: 'csvText is required' });
    }
    const result = await previewCsvImport(db, {
      csvText,
      brokerHint: typeof brokerHint === 'string' ? brokerHint : 'auto',
      columnMap: columnMap && typeof columnMap === 'object' ? columnMap : {},
      resolveOnline: resolveOnline !== false,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err?.message || 'Failed to parse CSV file' });
  }
});

router.post('/csv/commit', (req, res) => {
  try {
    const { trades } = req.body || {};
    if (!Array.isArray(trades) || trades.length === 0) {
      return res.status(400).json({ error: 'trades array is required' });
    }
    const result = commitCsvImportTrades(db, trades);
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err?.message || 'Failed to import CSV trades' });
  }
});

export default router;
