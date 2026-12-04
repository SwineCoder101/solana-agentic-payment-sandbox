import type { DatabaseSync } from "node:sqlite";
import { address, isSignature, type Address } from "@solana/kit";
import { USDC_DECIMALS } from "../constants";
import { nowIso, transaction } from "../db";
import { verifyTransferTransaction, type RpcTransactionResponse } from "../solana/verify";
import type { SignatureCandidate } from "../solana/rpc";
import { getInvoice, getSettlement, getSettlementBySignature, recordCheck, type InvoiceRow } from "./repo";

export type ReconcileDeps = {
  db: DatabaseSync;
  commitment: "confirmed" | "finalized";
  fetchSignatures: (reference: Address) => Promise<SignatureCandidate[]>;
  fetchTransaction: (signature: string) => Promise<RpcTransactionResponse | null>;
};

export type ReconcileOutcome =
  | { status: "paid"; signature: string; alreadyPaid: boolean }
  | { status: "pending"; checked: number; message: string };

const MAX_CANDIDATES = 10;

/**
 * Look for a valid payment for an invoice and settle it at most once.
 *
 * - Candidate transactions come from `getSignaturesForAddress(reference)`.
 * - `hintSignature` (e.g. from the browser after sending) is only a lookup hint: it goes through
 *   exactly the same verification as every other candidate.
 * - Safe to call repeatedly or concurrently: settlement is a single SQLite transaction guarded by
 *   UNIQUE constraints on both the signature and the invoice id.
 * - RPC failures throw RpcUnavailableError and leave the invoice pending.
 */
export async function reconcileInvoice(
  deps: ReconcileDeps,
  invoiceId: string,
  hintSignature?: string,
): Promise<ReconcileOutcome> {
  const invoice = getInvoice(deps.db, invoiceId);
  if (!invoice) throw new Error(`Invoice ${invoiceId} not found`);
  if (invoice.status === "paid") {
    const s = getSettlement(deps.db, invoiceId);
    return { status: "paid", signature: s?.signature ?? "", alreadyPaid: true };
  }

  const candidates: string[] = [];
  if (hintSignature && isSignature(hintSignature)) candidates.push(hintSignature);

  for (const c of await deps.fetchSignatures(address(invoice.reference))) {
    if (!candidates.includes(c.signature)) candidates.push(c.signature);
  }

  let checked = 0;
  for (const signature of candidates.slice(0, MAX_CANDIDATES)) {
    checked++;
    const existing = getSettlementBySignature(deps.db, signature);
    if (existing) {
      if (existing.invoice_id === invoiceId) return { status: "paid", signature, alreadyPaid: true };
      recordCheck(deps.db, invoiceId, signature, "rejected", `Transaction already settled invoice ${existing.invoice_id}.`);
      continue;
    }

    const tx = await deps.fetchTransaction(signature);
    const result = await verifyTransferTransaction(tx, expectedFor(invoice));
    if (!result.ok) {
      // "not_found" usually means the transaction hasn't reached the required commitment yet.
      recordCheck(deps.db, invoiceId, signature, result.code === "not_found" ? "waiting" : "rejected", result.reason);
      continue;
    }

    const settled = settle(deps.db, invoice, signature, result, deps.commitment);
    if (settled.ok) return { status: "paid", signature, alreadyPaid: false };
    recordCheck(deps.db, invoiceId, signature, "rejected", settled.reason);
    if (settled.invoicePaid) {
      const s = getSettlement(deps.db, invoiceId);
      return { status: "paid", signature: s?.signature ?? "", alreadyPaid: true };
    }
  }

  return {
    status: "pending",
    checked,
    message:
      checked === 0
        ? `No transactions reference this invoice yet (commitment: ${deps.commitment}).`
        : `Checked ${checked} candidate transaction(s); none settled this invoice. See the checks below.`,
  };
}

function expectedFor(invoice: InvoiceRow) {
  return {
    recipient: address(invoice.recipient),
    mint: address(invoice.mint),
    amount: BigInt(invoice.amount_base_units),
    decimals: USDC_DECIMALS,
    reference: address(invoice.reference),
  };
}

function settle(
  db: DatabaseSync,
  invoice: InvoiceRow,
  signature: string,
  verified: { payer: string; slot: bigint; blockTime: number | null },
  commitment: string,
): { ok: true } | { ok: false; reason: string; invoicePaid: boolean } {
  try {
    return transaction(db, () => {
      const update = db
        .prepare("UPDATE invoices SET status = 'paid', paid_at = ? WHERE id = ? AND status = 'pending'")
        .run(nowIso(), invoice.id);
      if (update.changes !== 1) {
        throw new SettleConflict("Invoice was already settled by another check.", true);
      }
      db.prepare(
        `INSERT INTO settlements (signature, invoice_id, payer, slot, block_time, commitment, verified_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(signature, invoice.id, verified.payer, verified.slot.toString(), verified.blockTime, commitment, nowIso());
      db.prepare("DELETE FROM payment_checks WHERE invoice_id = ? AND signature = ?").run(invoice.id, signature);
      return { ok: true as const };
    });
  } catch (error) {
    if (error instanceof SettleConflict) return { ok: false, reason: error.message, invoicePaid: error.invoicePaid };
    if (error instanceof Error && /UNIQUE constraint failed: settlements\.signature/.test(error.message)) {
      return { ok: false, reason: "Transaction already settled a different invoice.", invoicePaid: false };
    }
    throw error;
  }
}

class SettleConflict extends Error {
  constructor(message: string, readonly invoicePaid: boolean) {
    super(message);
  }
}
