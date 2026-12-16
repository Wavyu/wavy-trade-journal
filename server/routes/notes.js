import { Router } from 'express';
import { db } from '../db.js';

const router = Router();

router.get('/', (_req, res) => {
  const rows = db
    .prepare('SELECT month_key, content, updated_at FROM monthly_notes ORDER BY month_key DESC')
    .all();
  res.json(rows);
});

router.put('/:monthKey', (req, res) => {
  const monthKey = String(req.params.monthKey || '').trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
    return res.status(400).json({ error: 'Invalid monthKey format (expected YYYY-MM)' });
  }

  const rawContent = req.body?.content;
  const content = typeof rawContent === 'string' ? rawContent : '';
  const updatedAt = new Date().toISOString();

  db.prepare(
    `
    INSERT INTO monthly_notes (month_key, content, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(month_key) DO UPDATE SET
      content = excluded.content,
      updated_at = excluded.updated_at
  `
  ).run(monthKey, content, updatedAt);

  res.json({ month_key: monthKey, content, updated_at: updatedAt });
});

export default router;
