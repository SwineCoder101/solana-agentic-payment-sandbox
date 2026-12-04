import type { DatabaseSync } from "node:sqlite";
import { formatBaseUnits } from "../amount";
import { USDC_DECIMALS } from "../constants";
import { nowIso } from "../db";

// Server-side spending cap for the demo agent. This is an APPLICATION control: it limits what
// this app will sign. It is not enforced on-chain and does not limit the keypair itself.
//
// Invariant: spent + reserved <= cap, maintained by single atomic UPDATE statements.
//   reserve()  before signing (fails if it would exceed the cap)
//   commit()   after a confirmed settlement: reserved -> spent
//   release()  when the payment definitely did NOT settle
// A payment whose outcome is unknown stays reserved, so it keeps counting against the cap.

const ID = "default";

export type Budget = { capUnits: bigint; spentUnits: bigint; reservedUnits: bigint; remainingUnits: bigint };

export function ensureBudget(db: DatabaseSync, defaultCap: bigint) {
  db.prepare(
    "INSERT OR IGNORE INTO agent_budget (id, cap_units, spent_units, reserved_units) VALUES (?, ?, '0', '0')",
  ).run(ID, defaultCap.toString());
}

export function getBudget(db: DatabaseSync): Budget {
  const row = db.prepare("SELECT cap_units, spent_units, reserved_units FROM agent_budget WHERE id = ?").get(ID) as
    | { cap_units: string; spent_units: string; reserved_units: string }
    | undefined;
  if (!row) throw new Error("Budget not initialised");
  const cap = BigInt(row.cap_units);
  const spent = BigInt(row.spent_units);
  const reserved = BigInt(row.reserved_units);
  return { capUnits: cap, spentUnits: spent, reservedUnits: reserved, remainingUnits: cap - spent - reserved };
}

export function budgetDto(b: Budget) {
  const f = (v: bigint) => formatBaseUnits(v < 0n ? 0n : v, USDC_DECIMALS);
  return { cap: f(b.capUnits), spent: f(b.spentUnits), reserved: f(b.reservedUnits), remaining: f(b.remainingUnits) };
}

/** Atomically reserve `amount` if it fits under the cap. Returns false (and changes nothing) otherwise. */
export function reserve(db: DatabaseSync, amount: bigint): boolean {
  if (amount <= 0n) return false;
  const res = db
    .prepare(
      `UPDATE agent_budget
         SET reserved_units = CAST(CAST(reserved_units AS INTEGER) + CAST(? AS INTEGER) AS TEXT)
       WHERE id = ?
         AND CAST(spent_units AS INTEGER) + CAST(reserved_units AS INTEGER) + CAST(? AS INTEGER) <= CAST(cap_units AS INTEGER)`,
    )
    .run(amount.toString(), ID, amount.toString());
  return res.changes === 1;
}

export function commit(db: DatabaseSync, amount: bigint) {
  db.prepare(
    `UPDATE agent_budget
       SET reserved_units = CAST(CAST(reserved_units AS INTEGER) - CAST(? AS INTEGER) AS TEXT),
           spent_units    = CAST(CAST(spent_units AS INTEGER) + CAST(? AS INTEGER) AS TEXT)
     WHERE id = ? AND CAST(reserved_units AS INTEGER) >= CAST(? AS INTEGER)`,
  ).run(amount.toString(), amount.toString(), ID, amount.toString());
}

export function release(db: DatabaseSync, amount: bigint) {
  db.prepare(
    `UPDATE agent_budget SET reserved_units = CAST(CAST(reserved_units AS INTEGER) - CAST(? AS INTEGER) AS TEXT)
     WHERE id = ? AND CAST(reserved_units AS INTEGER) >= CAST(? AS INTEGER)`,
  ).run(amount.toString(), ID, amount.toString());
}

export function setCap(db: DatabaseSync, cap: bigint) {
  db.prepare("UPDATE agent_budget SET cap_units = ? WHERE id = ?").run(cap.toString(), ID);
}

/** Reset spent and reserved to zero (demo convenience). */
export function resetSpend(db: DatabaseSync) {
  db.prepare("UPDATE agent_budget SET spent_units = '0', reserved_units = '0' WHERE id = ?").run(ID);
}

/** One agent run at a time. The lock expires so a crashed run cannot block forever. */
export function acquireRunLock(db: DatabaseSync, ttlMs = 90_000): boolean {
  const now = Date.now();
  return db.prepare("UPDATE agent_budget SET busy_until = ? WHERE id = ? AND busy_until < ?").run(now + ttlMs, ID, now).changes === 1;
}
export function releaseRunLock(db: DatabaseSync) {
  db.prepare("UPDATE agent_budget SET busy_until = 0 WHERE id = ?").run(ID);
}

export type LogEntry = {
  kind: "request" | "402" | "denied" | "signed" | "paid" | "error" | "info";
  message: string;
  httpStatus?: number;
  amountUnits?: bigint;
  signature?: string;
  details?: unknown;
};

export function log(db: DatabaseSync, runId: string, e: LogEntry) {
  db.prepare(
    `INSERT INTO agent_log (run_id, at, kind, message, http_status, amount_units, signature, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    runId,
    nowIso(),
    e.kind,
    e.message,
    e.httpStatus ?? null,
    e.amountUnits?.toString() ?? null,
    e.signature ?? null,
    e.details === undefined ? null : JSON.stringify(e.details),
  );
}

export function listLog(db: DatabaseSync, limit = 60) {
  const rows = db.prepare("SELECT * FROM agent_log ORDER BY id DESC LIMIT ?").all(limit) as {
    id: number;
    run_id: string;
    at: string;
    kind: string;
    message: string;
    http_status: number | null;
    amount_units: string | null;
    signature: string | null;
    details: string | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    runId: r.run_id,
    at: r.at,
    kind: r.kind,
    message: r.message,
    httpStatus: r.http_status,
    amount: r.amount_units ? formatBaseUnits(r.amount_units, USDC_DECIMALS) : null,
    signature: r.signature,
    details: r.details ? (JSON.parse(r.details) as unknown) : null,
  }));
}
