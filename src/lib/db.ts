import "server-only";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getCoreConfig } from "./config";

// A tiny local SQLite ledger using Node's built-in `node:sqlite` (Node >= 22.13).
// All amounts are stored as TEXT integer base units to avoid any floating point.

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS invoices (
  id                 TEXT PRIMARY KEY,
  description        TEXT NOT NULL,
  recipient          TEXT NOT NULL,
  mint               TEXT NOT NULL,
  amount_base_units  TEXT NOT NULL,
  reference          TEXT NOT NULL UNIQUE,
  status             TEXT NOT NULL CHECK (status IN ('pending', 'paid')),
  created_at         TEXT NOT NULL,
  paid_at            TEXT
);

-- One row per verified settlement. Both columns are UNIQUE:
--  * a transaction signature can settle at most one invoice (replay protection)
--  * an invoice can be settled at most once
CREATE TABLE IF NOT EXISTS settlements (
  signature    TEXT PRIMARY KEY,
  invoice_id   TEXT NOT NULL UNIQUE REFERENCES invoices(id),
  payer        TEXT,
  slot         TEXT,
  block_time   INTEGER,
  commitment   TEXT NOT NULL,
  verified_at  TEXT NOT NULL
);

-- Candidate transactions that were looked at but rejected, kept to help builders debug.
CREATE TABLE IF NOT EXISTS payment_checks (
  invoice_id  TEXT NOT NULL REFERENCES invoices(id),
  signature   TEXT NOT NULL,
  outcome     TEXT NOT NULL,
  reason      TEXT NOT NULL,
  checked_at  TEXT NOT NULL,
  PRIMARY KEY (invoice_id, signature)
);

-- SDP payouts
CREATE TABLE IF NOT EXISTS payout_runs (
  id              TEXT PRIMARY KEY,
  external_id     TEXT NOT NULL UNIQUE,
  token           TEXT NOT NULL,
  status          TEXT NOT NULL,
  batch_id        TEXT,
  batch_idempotency_key TEXT NOT NULL,
  batch_state     TEXT NOT NULL DEFAULT 'not_needed',
  last_error      TEXT,
  locked_until    INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  confirmed_at    TEXT
);

CREATE TABLE IF NOT EXISTS payout_items (
  run_id            TEXT NOT NULL REFERENCES payout_runs(id),
  idx               INTEGER NOT NULL,
  kind              TEXT NOT NULL CHECK (kind IN ('saved', 'raw')),
  label             TEXT NOT NULL,
  counterparty_account_id TEXT,
  destination       TEXT,
  amount            TEXT NOT NULL,
  idempotency_key   TEXT NOT NULL UNIQUE,
  external_id       TEXT NOT NULL,
  submit_state      TEXT NOT NULL DEFAULT 'not_submitted',
  status            TEXT NOT NULL DEFAULT 'draft',
  sdp_transfer_id   TEXT,
  signature         TEXT,
  error             TEXT,
  PRIMARY KEY (run_id, idx)
);

-- x402 agent budget (single row) and request log
CREATE TABLE IF NOT EXISTS agent_budget (
  id              TEXT PRIMARY KEY,
  cap_units       TEXT NOT NULL,
  spent_units     TEXT NOT NULL,
  reserved_units  TEXT NOT NULL,
  busy_until      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS agent_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id      TEXT NOT NULL,
  at          TEXT NOT NULL,
  kind        TEXT NOT NULL,
  message     TEXT NOT NULL,
  http_status INTEGER,
  amount_units TEXT,
  signature   TEXT,
  details     TEXT
);
`;

declare global {
  var __ledgerDb: DatabaseSync | undefined;
}

export function openDatabase(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  return db;
}

/** Process-wide database handle (survives Next.js dev hot reloads). */
export function getDb(): DatabaseSync {
  if (!globalThis.__ledgerDb) {
    globalThis.__ledgerDb = openDatabase(getCoreConfig().databasePath);
  }
  return globalThis.__ledgerDb;
}

/** Run `fn` inside BEGIN IMMEDIATE ... COMMIT, rolling back on any error. */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}
