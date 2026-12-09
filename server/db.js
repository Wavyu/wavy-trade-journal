import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');
export const RUNTIME_DIR = path.join(ROOT_DIR, 'data');
export const DATA_DIR = process.env.APEXSWING_DATA_DIR
  ? path.resolve(process.env.APEXSWING_DATA_DIR)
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
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS portfolio_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    total_capital REAL NOT NULL DEFAULT 50000,
    swing_target_pct REAL NOT NULL DEFAULT 55,
    etf_target_pct REAL NOT NULL DEFAULT 30,
    cash_target_pct REAL NOT NULL DEFAULT 15,
    base_max_pos_pct REAL NOT NULL DEFAULT 20,
    onboarding_completed INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS etf_holdings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    name TEXT NOT NULL,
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
    sector TEXT NOT NULL,
    correlation_group TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'OPEN',
    timeframe TEXT NOT NULL DEFAULT '4H+1D',
    entry_date TEXT NOT NULL,
    entry_price REAL NOT NULL,
    current_price REAL NOT NULL,
    position_size_usd REAL NOT NULL,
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
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS monthly_notes (
    month_key TEXT PRIMARY KEY,
    content TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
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

// Idempotent migration: add onboarding_completed to portfolio_config (existing users skip onboarding)
const configColumns = db.prepare('PRAGMA table_info(portfolio_config)').all();
if (!configColumns.some((col) => col.name === 'onboarding_completed')) {
  db.exec(`
    ALTER TABLE portfolio_config ADD COLUMN onboarding_completed INTEGER NOT NULL DEFAULT 0;
    UPDATE portfolio_config SET onboarding_completed = 1 WHERE id = 1;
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
  'ibkr_source',
];

export function mapTradeRow(row) {
  if (!row) return null;
  const mapped = { ...row };
  for (const field of TRADE_BOOL_FIELDS) {
    mapped[field] = fromSqlBool(row[field]);
  }
  return mapped;
}

export function runInTransaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
