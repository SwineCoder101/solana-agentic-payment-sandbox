import type { DatabaseSync } from "node:sqlite";
import { formatBaseUnits } from "../amount";
import { USDC_DECIMALS, explorerTxUrl } from "../constants";
import { nowIso } from "../db";

export type InvoiceRow = {
  id: string;
  description: string;
  recipient: string;
  mint: string;
  amount_base_units: string;
  reference: string;
  status: "pending" | "paid";
  created_at: string;
  paid_at: string | null;
};

export type SettlementRow = {
  signature: string;
  invoice_id: string;
  payer: string | null;
  slot: string | null;
  block_time: number | null;
  commitment: string;
  verified_at: string;
};

export type PaymentCheckRow = {
  invoice_id: string;
  signature: string;
  outcome: string;
  reason: string;
  checked_at: string;
};

export function newInvoiceId(): string {
  // Opaque id. Nothing about the customer is encoded in it.
  return `inv_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

export function insertInvoice(
  db: DatabaseSync,
  inv: { id: string; description: string; recipient: string; mint: string; amount: bigint; reference: string },
): InvoiceRow {
  db.prepare(
    `INSERT INTO invoices (id, description, recipient, mint, amount_base_units, reference, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
  ).run(inv.id, inv.description, inv.recipient, inv.mint, inv.amount.toString(), inv.reference, nowIso());
  return getInvoice(db, inv.id)!;
}

export function getInvoice(db: DatabaseSync, id: string): InvoiceRow | undefined {
  return db.prepare("SELECT * FROM invoices WHERE id = ?").get(id) as InvoiceRow | undefined;
}

export function listInvoices(db: DatabaseSync): (InvoiceRow & { signature: string | null })[] {
  return db
    .prepare(
      `SELECT i.*, s.signature FROM invoices i LEFT JOIN settlements s ON s.invoice_id = i.id
       ORDER BY i.created_at DESC LIMIT 200`,
    )
    .all() as (InvoiceRow & { signature: string | null })[];
}

export function getSettlement(db: DatabaseSync, invoiceId: string): SettlementRow | undefined {
  return db.prepare("SELECT * FROM settlements WHERE invoice_id = ?").get(invoiceId) as SettlementRow | undefined;
}

export function getSettlementBySignature(db: DatabaseSync, signature: string): SettlementRow | undefined {
  return db.prepare("SELECT * FROM settlements WHERE signature = ?").get(signature) as SettlementRow | undefined;
}

export function listChecks(db: DatabaseSync, invoiceId: string): PaymentCheckRow[] {
  return db
    .prepare("SELECT * FROM payment_checks WHERE invoice_id = ? ORDER BY checked_at DESC LIMIT 20")
    .all(invoiceId) as PaymentCheckRow[];
}

export function recordCheck(db: DatabaseSync, invoiceId: string, signature: string, outcome: string, reason: string) {
  db.prepare(
    `INSERT INTO payment_checks (invoice_id, signature, outcome, reason, checked_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (invoice_id, signature) DO UPDATE SET outcome = excluded.outcome, reason = excluded.reason, checked_at = excluded.checked_at`,
  ).run(invoiceId, signature, outcome, reason, nowIso());
}

/** JSON shape sent to the browser. Amounts are strings; bigint never crosses the wire. */
export function toInvoiceDto(inv: InvoiceRow, settlement?: SettlementRow) {
  return {
    id: inv.id,
    description: inv.description,
    recipient: inv.recipient,
    mint: inv.mint,
    amountBaseUnits: inv.amount_base_units,
    amount: formatBaseUnits(inv.amount_base_units, USDC_DECIMALS),
    reference: inv.reference,
    status: inv.status,
    createdAt: inv.created_at,
    paidAt: inv.paid_at,
    settlement: settlement
      ? {
          signature: settlement.signature,
          payer: settlement.payer,
          slot: settlement.slot,
          blockTime: settlement.block_time,
          commitment: settlement.commitment,
          verifiedAt: settlement.verified_at,
          explorerUrl: explorerTxUrl(settlement.signature),
        }
      : null,
  };
}
export type InvoiceDto = ReturnType<typeof toInvoiceDto>;
