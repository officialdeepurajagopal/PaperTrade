// SQLite persistence using Node's built-in node:sqlite (Node >= 22.5). No native build step needed.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS instruments (
  id TEXT PRIMARY KEY,
  grp TEXT NOT NULL DEFAULT 'euronext-dublin',
  ticker TEXT NOT NULL,
  name TEXT NOT NULL,
  exchange TEXT NOT NULL,
  mic TEXT,
  currency TEXT NOT NULL DEFAULT 'EUR',
  isin TEXT,
  provider_symbol TEXT,
  stamp_duty INTEGER NOT NULL DEFAULT 1,
  watch INTEGER NOT NULL DEFAULT 1,
  verification TEXT,
  official_url TEXT,
  ir_url TEXT
);
CREATE TABLE IF NOT EXISTS cache (
  key TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instrument_id TEXT NOT NULL,
  qty TEXT NOT NULL,
  entry_price TEXT NOT NULL,
  entry_at TEXT NOT NULL,
  entry_cost_eur TEXT NOT NULL,
  entry_detail TEXT NOT NULL,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  exit_price TEXT,
  exit_at TEXT,
  exit_proceeds_eur TEXT,
  exit_detail TEXT,
  realized_pl_eur TEXT,
  parent_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  action TEXT NOT NULL,
  position_id INTEGER,
  detail TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_usage (
  provider TEXT NOT NULL,
  day TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (provider, day)
);
`;

export function openDb(file) {
  if (file && file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file || ':memory:');
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export function getSetting(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : fallback;
}
export function setSetting(db, key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}
