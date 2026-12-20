import { Router } from 'express';
import { db } from '../db.js';

const router = Router();

router.get('/', (_req, res) => {
  const rows = db
    .prepare(
      'SELECT month_key, content, rule_to_carry_forward, review_completed_at, updated_at FROM monthly_notes ORDER BY month_key DESC'
    )
    .all();
  res.json(
    rows.map((r) => ({
      month_key: r.month_key,
      content: typeof r.content === 'string' ? r.content : '',
      rule_to_carry_forward:
        typeof r.rule_to_carry_forward === 'string' ? r.rule_to_carry_forward : '',
      review_completed_at: r.review_completed_at || null,
      updated_at: r.updated_at,
    }))
  );
});

router.put('/:monthKey', (req, res) => {
  const monthKey = String(req.params.monthKey || '').trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
    return res.status(400).json({ error: 'Invalid monthKey format (expected YYYY-MM)' });
  }

  const existing = db
    .prepare(
      'SELECT month_key, content, rule_to_carry_forward, review_completed_at FROM monthly_notes WHERE month_key = ?'
    )
    .get(monthKey);

  const body = req.body || {};
  const content =
    body.content !== undefined
      ? typeof body.content === 'string'
        ? body.content
        : ''
      : typeof existing?.content === 'string'
      ? existing.content
      : '';
  const ruleToCarryForward =
    body.rule_to_carry_forward !== undefined
      ? typeof body.rule_to_carry_forward === 'string'
        ? body.rule_to_carry_forward.trim()
        : ''
      : typeof existing?.rule_to_carry_forward === 'string'
      ? existing.rule_to_carry_forward
      : '';
  let reviewCompletedAt = existing?.review_completed_at ?? null;
  if (body.review_completed_at !== undefined) {
    reviewCompletedAt =
      typeof body.review_completed_at === 'string' && body.review_completed_at.trim()
        ? body.review_completed_at.trim()
        : null;
  }
  const updatedAt = new Date().toISOString();

  db.prepare(
    `
    INSERT INTO monthly_notes (month_key, content, rule_to_carry_forward, review_completed_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(month_key) DO UPDATE SET
      content = excluded.content,
      rule_to_carry_forward = excluded.rule_to_carry_forward,
      review_completed_at = excluded.review_completed_at,
      updated_at = excluded.updated_at
  `
  ).run(monthKey, content, ruleToCarryForward, reviewCompletedAt, updatedAt);

  res.json({
    month_key: monthKey,
    content,
    rule_to_carry_forward: ruleToCarryForward,
    review_completed_at: reviewCompletedAt,
    updated_at: updatedAt,
  });
});

export default router;
