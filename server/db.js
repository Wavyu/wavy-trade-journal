import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');
export const RUNTIME_DIR = path.join(ROOT_DIR, 'data');
export const DATA_DIR = process.env.WTJ_DATA_DIR || process.env.APEXSWING_DATA_DIR
  ? path.resolve(process.env.WTJ_DATA_DIR || process.env.APEXSWING_DATA_DIR)
  : RUNTIME_DIR;
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const DB_PATH = path.join(DATA_DIR, 'journal.db');
export const IBKR_CONFIG_PATH = path.join(DATA_DIR, 'ibkr-flex.json');
export const IS_EXTERNAL_DATA_DIR = path.resolve(DATA_DIR) !== path.resolve(RUNTIME_DIR);

if (!IS_EXTERNAL_DATA_DIR) {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
}
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA temp_store = MEMORY;
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS portfolio_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    total_capital REAL NOT NULL DEFAULT 50000,
    base_currency TEXT NOT NULL DEFAULT 'USD',
    swing_target_pct REAL NOT NULL DEFAULT 55,
    etf_target_pct REAL NOT NULL DEFAULT 30,
    cash_target_pct REAL NOT NULL DEFAULT 15,
    base_max_pos_pct REAL NOT NULL DEFAULT 60,
    swing_risk_per_trade_pct REAL NOT NULL DEFAULT 3,
    target_simultaneous_stocks INTEGER NOT NULL DEFAULT 4,
    benchmark_ticker TEXT NOT NULL DEFAULT 'SPY',
    max_open_risk_pct REAL NOT NULL DEFAULT 12,
    onboarding_completed INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS etf_holdings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    name TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    fx_rate_to_base REAL NOT NULL DEFAULT 1,
    shares REAL NOT NULL DEFAULT 0,
    avg_cost REAL NOT NULL DEFAULT 0,
    value_usd REAL NOT NULL DEFAULT 0,
    notes TEXT DEFAULT '',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    company_name TEXT DEFAULT '',
    currency TEXT NOT NULL DEFAULT 'USD',
    fx_rate_to_base REAL NOT NULL DEFAULT 1,
    sector TEXT NOT NULL,
    correlation_group TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'OPEN',
    timeframe TEXT NOT NULL DEFAULT '4H+1D',
    entry_date TEXT NOT NULL,
    entry_price REAL NOT NULL,
    planned_entry_price REAL,
    current_price REAL NOT NULL,
    position_size_usd REAL NOT NULL,
    fees_usd REAL NOT NULL DEFAULT 0,
    fees_estimated INTEGER NOT NULL DEFAULT 0,
    shares REAL NOT NULL,
    remaining_shares REAL NOT NULL,
    market_cap_m REAL NOT NULL DEFAULT 0,
    beta_1y REAL NOT NULL DEFAULT 1.0,
    analyst_rating TEXT NOT NULL DEFAULT 'Strong Buy',
    rsi_14 REAL NOT NULL DEFAULT 40,
    dd_score INTEGER NOT NULL DEFAULT 6,
    fear_greed_index INTEGER,
    entry_line_type TEXT NOT NULL DEFAULT 'HTF_LTF_CONFLUENCE',
    htf_bounce_confirmed INTEGER NOT NULL DEFAULT 0,
    ltf_confluence INTEGER NOT NULL DEFAULT 0,
    no_body_cross_confirmed INTEGER NOT NULL DEFAULT 0,
    historical_respects_count INTEGER NOT NULL DEFAULT 0,
    local_low_price REAL,
    bounce_5pct_confirmed INTEGER NOT NULL DEFAULT 0,
    l1_price REAL,
    h1_price REAL,
    l2_price REAL,
    h2_price REAL,
    l3_price REAL,
    below_vrvp_poc INTEGER NOT NULL DEFAULT 0,
    vrvp_poc_price REAL,
    below_3ema INTEGER NOT NULL DEFAULT 0,
    market_structure TEXT NOT NULL DEFAULT 'BULLISH_ACCUM',
    volume_absorption INTEGER NOT NULL DEFAULT 0,
    ssl_sweep INTEGER NOT NULL DEFAULT 0,
    clear_low_vol_setup INTEGER NOT NULL DEFAULT 0,
    tp_safe_price REAL,
    tp_max_price REAL,
    stop_loss_price REAL NOT NULL,
    secondary_ltf_stop_price REAL,
    ema10_under_2days INTEGER NOT NULL DEFAULT 0,
    ema21_failed_close INTEGER NOT NULL DEFAULT 0,
    ema50_hit_magnet INTEGER NOT NULL DEFAULT 0,
    exit_date TEXT,
    exit_price REAL,
    realized_pnl_usd REAL NOT NULL DEFAULT 0,
    realized_pnl_pct REAL NOT NULL DEFAULT 0,
    r_multiple REAL NOT NULL DEFAULT 0,
    exit_reason TEXT,
    sold_too_early INTEGER NOT NULL DEFAULT 0,
    reversed_after_exit INTEGER NOT NULL DEFAULT 0,
    dd_notes TEXT DEFAULT '',
    reddit_key_stats TEXT DEFAULT '',
    team_checked INTEGER NOT NULL DEFAULT 0,
    lessons_learned TEXT DEFAULT '',
    entry_chart_path TEXT,
    exit_chart_path TEXT,
    is_demo INTEGER NOT NULL DEFAULT 0,
    is_paper INTEGER NOT NULL DEFAULT 0,
    plan_followed INTEGER,
    skip_reason TEXT DEFAULT '',
    review_due_date TEXT,
    skip_verdict TEXT,
    skip_review_notes TEXT DEFAULT '',
    ibkr_source INTEGER NOT NULL DEFAULT 0,
    ibkr_trade_ids TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS trade_executions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trade_id INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
    execution_type TEXT NOT NULL,
    execution_date TEXT NOT NULL,
    price REAL NOT NULL,
    shares REAL NOT NULL,
    pct_of_position REAL,
    ema_level TEXT,
    realized_pnl_usd REAL NOT NULL DEFAULT 0,
    fees_usd REAL NOT NULL DEFAULT 0,
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS monthly_notes (
    month_key TEXT PRIMARY KEY,
    content TEXT NOT NULL DEFAULT '',
    rule_to_carry_forward TEXT NOT NULL DEFAULT '',
    review_completed_at TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS benchmark_prices (
    ticker TEXT NOT NULL,
    trade_date TEXT NOT NULL,
    close REAL NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (ticker, trade_date)
  );
`);

// Idempotent migration for existing databases: add is_demo & IBKR Flex tracking columns
const tradeColumns = db.prepare('PRAGMA table_info(trades)').all();
if (!tradeColumns.some((col) => col.name === 'is_demo')) {
  db.exec(`
    ALTER TABLE trades ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0;
    UPDATE trades
    SET is_demo = 1
    WHERE (ticker = 'BTDR' AND company_name = 'Bitdeer Technologies Group' AND dd_notes LIKE 'DD Score 5 (<6): High-beta momentum crypto miner play.%')
       OR (ticker = 'SOFI' AND company_name = 'SoFi Technologies' AND dd_notes LIKE 'DD Score 8 (>=6): Profitable member growth%')
       OR (ticker = 'CELH' AND company_name = 'Celsius Holdings' AND dd_notes LIKE 'DD Score 7 (>=6): Strong international growth runway%');
  `);
}
if (!tradeColumns.some((col) => col.name === 'ibkr_source')) {
  db.exec(`ALTER TABLE trades ADD COLUMN ibkr_source INTEGER NOT NULL DEFAULT 0;`);
}
if (!tradeColumns.some((col) => col.name === 'ibkr_trade_ids')) {
  db.exec(`ALTER TABLE trades ADD COLUMN ibkr_trade_ids TEXT DEFAULT '';`);
}
if (!tradeColumns.some((col) => col.name === 'currency')) {
  db.exec(`ALTER TABLE trades ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';`);
}
if (!tradeColumns.some((col) => col.name === 'fx_rate_to_base')) {
  db.exec(`ALTER TABLE trades ADD COLUMN fx_rate_to_base REAL NOT NULL DEFAULT 1;`);
}
if (!tradeColumns.some((col) => col.name === 'fees_usd')) {
  db.exec(`ALTER TABLE trades ADD COLUMN fees_usd REAL NOT NULL DEFAULT 0;`);
}
if (!tradeColumns.some((col) => col.name === 'fees_estimated')) {
  db.exec(`ALTER TABLE trades ADD COLUMN fees_estimated INTEGER NOT NULL DEFAULT 0;`);
}
if (!tradeColumns.some((col) => col.name === 'planned_entry_price')) {
  db.exec(`ALTER TABLE trades ADD COLUMN planned_entry_price REAL;`);
}
if (!tradeColumns.some((col) => col.name === 'is_paper')) {
  db.exec(`ALTER TABLE trades ADD COLUMN is_paper INTEGER NOT NULL DEFAULT 0;`);
}
if (!tradeColumns.some((col) => col.name === 'plan_followed')) {
  db.exec(`ALTER TABLE trades ADD COLUMN plan_followed INTEGER;`);
}
if (!tradeColumns.some((col) => col.name === 'skip_reason')) {
  db.exec(`ALTER TABLE trades ADD COLUMN skip_reason TEXT DEFAULT '';`);
}
if (!tradeColumns.some((col) => col.name === 'review_due_date')) {
  db.exec(`ALTER TABLE trades ADD COLUMN review_due_date TEXT;`);
}
if (!tradeColumns.some((col) => col.name === 'skip_verdict')) {
  db.exec(`ALTER TABLE trades ADD COLUMN skip_verdict TEXT;`);
}
if (!tradeColumns.some((col) => col.name === 'skip_review_notes')) {
  db.exec(`ALTER TABLE trades ADD COLUMN skip_review_notes TEXT DEFAULT '';`);
}

const monthlyNotesColumns = db.prepare('PRAGMA table_info(monthly_notes)').all();
if (!monthlyNotesColumns.some((col) => col.name === 'rule_to_carry_forward')) {
  db.exec(`ALTER TABLE monthly_notes ADD COLUMN rule_to_carry_forward TEXT NOT NULL DEFAULT '';`);
}
if (!monthlyNotesColumns.some((col) => col.name === 'review_completed_at')) {
  db.exec(`ALTER TABLE monthly_notes ADD COLUMN review_completed_at TEXT;`);
}

const executionColumns = db.prepare('PRAGMA table_info(trade_executions)').all();
if (!executionColumns.some((col) => col.name === 'fees_usd')) {
  db.exec(`ALTER TABLE trade_executions ADD COLUMN fees_usd REAL NOT NULL DEFAULT 0;`);
}

const etfColumns = db.prepare('PRAGMA table_info(etf_holdings)').all();
if (!etfColumns.some((col) => col.name === 'currency')) {
  db.exec(`ALTER TABLE etf_holdings ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';`);
}
if (!etfColumns.some((col) => col.name === 'fx_rate_to_base')) {
  db.exec(`ALTER TABLE etf_holdings ADD COLUMN fx_rate_to_base REAL NOT NULL DEFAULT 1;`);
}

// Idempotent migration: add onboarding_completed & multi-currency columns to portfolio_config
const configColumns = db.prepare('PRAGMA table_info(portfolio_config)').all();
if (!configColumns.some((col) => col.name === 'base_currency')) {
  db.exec(`ALTER TABLE portfolio_config ADD COLUMN base_currency TEXT NOT NULL DEFAULT 'USD';`);
}
if (!configColumns.some((col) => col.name === 'onboarding_completed')) {
  db.exec(`
    ALTER TABLE portfolio_config ADD COLUMN onboarding_completed INTEGER NOT NULL DEFAULT 0;
    UPDATE portfolio_config SET onboarding_completed = 1 WHERE id = 1;
  `);
}
if (!configColumns.some((col) => col.name === 'swing_risk_per_trade_pct')) {
  db.exec(`
    ALTER TABLE portfolio_config ADD COLUMN swing_risk_per_trade_pct REAL NOT NULL DEFAULT 3;
  `);
}
if (!configColumns.some((col) => col.name === 'target_simultaneous_stocks')) {
  db.exec(`
    ALTER TABLE portfolio_config ADD COLUMN target_simultaneous_stocks INTEGER NOT NULL DEFAULT 4;
  `);
}
if (!configColumns.some((col) => col.name === 'benchmark_ticker')) {
  db.exec(`
    ALTER TABLE portfolio_config ADD COLUMN benchmark_ticker TEXT NOT NULL DEFAULT 'SPY';
  `);
}
if (!configColumns.some((col) => col.name === 'max_open_risk_pct')) {
  db.exec(`
    ALTER TABLE portfolio_config ADD COLUMN max_open_risk_pct REAL NOT NULL DEFAULT 12;
  `);
}

// One-time migration: raise default base_max_pos_pct from 20% to 60% to support 3% swing pool risk sizing
const userVersionRow = db.prepare('PRAGMA user_version').get();
if (Number(userVersionRow?.user_version ?? 0) < 1) {
  db.exec(`
    UPDATE portfolio_config SET base_max_pos_pct = 60 WHERE id = 1 AND base_max_pos_pct = 20;
    PRAGMA user_version = 1;
  `);
}

export const toSqlBool = (val) => (val ? 1 : 0);
export const fromSqlBool = (val) => Boolean(val);

export const TRADE_BOOL_FIELDS = [
  'htf_bounce_confirmed',
  'ltf_confluence',
  'no_body_cross_confirmed',
  'bounce_5pct_confirmed',
  'below_vrvp_poc',
  'below_3ema',
  'volume_absorption',
  'ssl_sweep',
  'clear_low_vol_setup',
  'ema10_under_2days',
  'ema21_failed_close',
  'ema50_hit_magnet',
  'sold_too_early',
  'reversed_after_exit',
  'team_checked',
  'is_demo',
  'is_paper',
  'ibkr_source',
  'fees_estimated',
];

export function mapTradeRow(row) {
  if (!row) return null;
  const mapped = { ...row };
  for (const field of TRADE_BOOL_FIELDS) {
    mapped[field] = fromSqlBool(row[field]);
  }
  mapped.plan_followed =
    row.plan_followed === null || row.plan_followed === undefined
      ? null
      : fromSqlBool(row.plan_followed);
  mapped.skip_reason = typeof row.skip_reason === 'string' ? row.skip_reason : '';
  mapped.review_due_date =
    typeof row.review_due_date === 'string' && row.review_due_date.trim()
      ? row.review_due_date.trim()
      : null;
  mapped.skip_verdict =
    row.skip_verdict === 'GOOD_PASS' || row.skip_verdict === 'MISSED_OPPORTUNITY'
      ? row.skip_verdict
      : null;
  mapped.skip_review_notes =
    typeof row.skip_review_notes === 'string' ? row.skip_review_notes : '';
  mapped.currency = String(row.currency || 'USD').trim().toUpperCase() || 'USD';
  const fx = Number(row.fx_rate_to_base);
  mapped.fx_rate_to_base = Number.isFinite(fx) && fx > 0 ? fx : 1;
  const fees = Number(row.fees_usd);
  mapped.fees_usd = Number.isFinite(fees) && fees > 0 ? Number(fees.toFixed(2)) : 0;
  const planned = Number(row.planned_entry_price);
  mapped.planned_entry_price =
    row.planned_entry_price !== null &&
    row.planned_entry_price !== undefined &&
    Number.isFinite(planned) &&
    planned > 0
      ? planned
      : null;
  return mapped;
}

export function runInTransaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback error if transaction already rolled back
    }
    throw err;
  }
}
