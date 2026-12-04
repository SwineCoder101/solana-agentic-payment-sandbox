import type { DatabaseSync } from "node:sqlite";
import { isAddress } from "@solana/kit";
import { AmountError, formatBaseUnits, parseDecimalToBaseUnits } from "../amount";
import { USDC_DECIMALS, explorerTxUrl } from "../constants";
import { nowIso, transaction } from "../db";
import { SdpApiError, SdpNetworkError, type SdpBatchResult, type SdpClient, type SdpTransfer } from "./sdp-client";

// Payout runs are persisted BEFORE anything is sent. Every outbound SDP call uses an
// Idempotency-Key that was generated once and stored with the run, so retrying after a crash,
// timeout or 5xx replays the original request instead of paying twice.
//
// submit_state / batch_state:
//   not_submitted -> submitting -> submitted     (SDP accepted; see status/signature)
//                               -> unknown       (network error / 5xx: resend with the SAME key)
//                               -> rejected      (4xx: SDP refused; nothing was sent)

export class PayoutError extends Error {
  name = "PayoutError";
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export type RecipientInput = {
  kind: "saved" | "raw";
  label: string;
  counterpartyAccountId?: string;
  destination?: string;
  amount: string;
};

type RunRow = {
  id: string;
  external_id: string;
  token: string;
  status: string;
  batch_id: string | null;
  batch_idempotency_key: string;
  batch_state: string;
  last_error: string | null;
  locked_until: number;
  created_at: string;
  confirmed_at: string | null;
};

type ItemRow = {
  run_id: string;
  idx: number;
  kind: "saved" | "raw";
  label: string;
  counterparty_account_id: string | null;
  destination: string | null;
  amount: string;
  idempotency_key: string;
  external_id: string;
  submit_state: string;
  status: string;
  sdp_transfer_id: string | null;
  signature: string | null;
  error: string | null;
};

const MAX_RECIPIENTS = 2;
const FINAL_OK = new Set(["confirmed", "finalized"]);

export function createPayoutRun(db: DatabaseSync, input: { recipients?: unknown; token: string }) {
  const recipients = Array.isArray(input.recipients) ? (input.recipients as RecipientInput[]) : [];
  if (recipients.length === 0 || recipients.length > MAX_RECIPIENTS) {
    throw new PayoutError(`Provide 1 to ${MAX_RECIPIENTS} recipients.`);
  }
  const normalized = recipients.map((r, idx) => {
    const label = String(r.label ?? "").trim() || `Recipient ${idx + 1}`;
    let amount: string;
    try {
      const units = parseDecimalToBaseUnits(String(r.amount ?? ""), USDC_DECIMALS);
      if (units <= 0n) throw new AmountError("must be greater than zero");
      amount = formatBaseUnits(units, USDC_DECIMALS); // canonical decimal string, as SDP expects
    } catch (error) {
      throw new PayoutError(`${label}: invalid amount (${(error as Error).message}).`);
    }
    if (r.kind === "saved") {
      if (!r.counterpartyAccountId?.trim()) throw new PayoutError(`${label}: choose a saved counterparty account.`);
      return { kind: "saved" as const, label, counterpartyAccountId: r.counterpartyAccountId.trim(), destination: r.destination ?? null, amount };
    }
    if (r.kind === "raw") {
      if (!r.destination || !isAddress(r.destination.trim())) throw new PayoutError(`${label}: enter a valid Solana wallet address.`);
      return { kind: "raw" as const, label, counterpartyAccountId: null, destination: r.destination.trim(), amount };
    }
    throw new PayoutError(`${label}: kind must be "saved" or "raw".`);
  });

  const id = `po_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  transaction(db, () => {
    db.prepare(
      `INSERT INTO payout_runs (id, external_id, token, status, batch_idempotency_key, batch_state, created_at)
       VALUES (?, ?, ?, 'draft', ?, ?, ?)`,
    ).run(id, `run_${id}`, input.token, `${id}:batch`, normalized.some((r) => r.kind === "saved") ? "not_submitted" : "not_needed", nowIso());
    normalized.forEach((r, idx) => {
      db.prepare(
        `INSERT INTO payout_items (run_id, idx, kind, label, counterparty_account_id, destination, amount, idempotency_key, external_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, idx, r.kind, r.label, r.counterpartyAccountId, r.destination, r.amount, `${id}:item:${idx}`, `${id}:${idx}`);
    });
  });
  return getPayoutRun(db, id)!;
}

export function getPayoutRun(db: DatabaseSync, id: string) {
  const run = db.prepare("SELECT * FROM payout_runs WHERE id = ?").get(id) as RunRow | undefined;
  if (!run) return undefined;
  const items = db.prepare("SELECT * FROM payout_items WHERE run_id = ? ORDER BY idx").all(id) as ItemRow[];
  return toDto(run, items);
}

export function listPayoutRuns(db: DatabaseSync) {
  const runs = db.prepare("SELECT id FROM payout_runs ORDER BY created_at DESC LIMIT 20").all() as { id: string }[];
  return runs.map((r) => getPayoutRun(db, r.id)!);
}

function toDto(run: RunRow, items: ItemRow[]) {
  const total = items.reduce((sum, i) => sum + parseDecimalToBaseUnits(i.amount, USDC_DECIMALS), 0n);
  return {
    id: run.id,
    externalId: run.external_id,
    token: run.token,
    status: run.status,
    batchId: run.batch_id,
    batchState: run.batch_state,
    lastError: run.last_error,
    createdAt: run.created_at,
    total: formatBaseUnits(total, USDC_DECIMALS),
    canSubmit: items.some((i) => i.submit_state === "not_submitted" || i.submit_state === "unknown"),
    items: items.map((i) => ({
      idx: i.idx,
      kind: i.kind,
      label: i.label,
      counterpartyAccountId: i.counterparty_account_id,
      destination: i.destination,
      amount: i.amount,
      submitState: i.submit_state,
      status: i.status,
      transferId: i.sdp_transfer_id,
      signature: i.signature,
      explorerUrl: i.signature ? explorerTxUrl(i.signature) : null,
      error: i.error,
    })),
  };
}
export type PayoutRunDto = NonNullable<ReturnType<typeof getPayoutRun>>;

/** Acquire a short DB lock so two concurrent "execute" clicks can't both submit. */
function lockRun(db: DatabaseSync, id: string): boolean {
  const now = Date.now();
  const res = db
    .prepare("UPDATE payout_runs SET locked_until = ? WHERE id = ? AND locked_until < ?")
    .run(now + 120_000, id, now);
  return res.changes === 1;
}
function unlockRun(db: DatabaseSync, id: string) {
  db.prepare("UPDATE payout_runs SET locked_until = 0 WHERE id = ?").run(id);
}

/**
 * Submit every part of the run that has not been accepted yet. Safe to call repeatedly:
 * parts already submitted are skipped; parts in an unknown state are resent with their ORIGINAL key.
 */
export async function executePayoutRun(db: DatabaseSync, client: SdpClient, runId: string, sourceWalletId: string) {
  const runRow = db.prepare("SELECT * FROM payout_runs WHERE id = ?").get(runId) as RunRow | undefined;
  if (!runRow) throw new PayoutError("Payout run not found.", 404);
  if (!lockRun(db, runId)) throw new PayoutError("This payout is already being submitted. Wait a moment and refresh.", 409);
  try {
    const items = db.prepare("SELECT * FROM payout_items WHERE run_id = ? ORDER BY idx").all(runId) as ItemRow[];
    const resendable = (state: string) => state === "not_submitted" || state === "unknown";

    // 1) Saved counterparties -> ONE batch execution.
    const saved = items.filter((i) => i.kind === "saved");
    if (saved.length && resendable(runRow.batch_state)) {
      setBatchState(db, runId, "submitting", null);
      saved.forEach((i) => setItem(db, i, { submit_state: "submitting" }));
      try {
        const result = await client.executeTransferBatch(
          {
            sourceCustodyWalletId: sourceWalletId,
            token: runRow.token,
            externalId: runRow.external_id,
            recipients: saved.map((i) => ({ counterpartyAccountId: i.counterparty_account_id!, amount: i.amount, externalId: i.external_id })),
          },
          runRow.batch_idempotency_key,
        );
        db.prepare("UPDATE payout_runs SET batch_id = ? WHERE id = ?").run(result.batch.id, runId);
        setBatchState(db, runId, "submitted", null);
        applyBatchResult(db, runId, result);
      } catch (error) {
        const state = outcomeState(error);
        setBatchState(db, runId, state, errorText(error));
        saved.forEach((i) => setItem(db, i, { submit_state: state, error: errorText(error), status: state === "rejected" ? "failed" : "unknown" }));
      }
    }

    // 2) Raw wallet addresses -> one transfer per recipient (sequential), each with its own key.
    for (const item of items.filter((i) => i.kind === "raw" && resendable(i.submit_state))) {
      setItem(db, item, { submit_state: "submitting" });
      try {
        const { transfer } = await client.executeTransfer(
          { sourceCustodyWalletId: sourceWalletId, destination: item.destination!, token: runRow.token, amount: item.amount, memo: item.external_id },
          item.idempotency_key,
        );
        applyTransfer(db, item, transfer);
      } catch (error) {
        const state = outcomeState(error);
        setItem(db, item, { submit_state: state, status: state === "rejected" ? "failed" : "unknown", error: errorText(error) });
      }
    }

    recomputeRunStatus(db, runId);
    return getPayoutRun(db, runId)!;
  } finally {
    unlockRun(db, runId);
  }
}

/** Poll SDP for the latest batch/transfer status (no money moves here). */
export async function refreshPayoutRun(db: DatabaseSync, client: SdpClient, runId: string) {
  const runRow = db.prepare("SELECT * FROM payout_runs WHERE id = ?").get(runId) as RunRow | undefined;
  if (!runRow) throw new PayoutError("Payout run not found.", 404);
  if (runRow.batch_id) applyBatchResult(db, runId, await client.getTransferBatch(runRow.batch_id));
  const items = db.prepare("SELECT * FROM payout_items WHERE run_id = ? AND kind = 'raw' AND sdp_transfer_id IS NOT NULL").all(runId) as ItemRow[];
  for (const item of items) {
    if (FINAL_OK.has(item.status) || item.status === "failed") continue;
    applyTransfer(db, item, (await client.getTransfer(item.sdp_transfer_id!)).transfer);
  }
  recomputeRunStatus(db, runId);
  return getPayoutRun(db, runId)!;
}

function applyBatchResult(db: DatabaseSync, runId: string, result: SdpBatchResult) {
  const transfers = new Map(result.transfers.map((t) => [t.id, t]));
  const items = db.prepare("SELECT * FROM payout_items WHERE run_id = ? AND kind = 'saved'").all(runId) as ItemRow[];
  for (const item of items) {
    const r = result.recipients.find((x) => x.externalId === item.external_id) ??
      result.recipients.find((x) => x.counterpartyAccountId === item.counterparty_account_id);
    if (!r) continue;
    const chunk = r.transferId ? transfers.get(r.transferId) : undefined;
    setItem(db, item, {
      submit_state: "submitted",
      status: r.status,
      sdp_transfer_id: r.transferId ?? null,
      signature: chunk?.signature ?? null,
      destination: r.destination ?? item.destination,
      error: r.error ?? null,
    });
  }
}

function applyTransfer(db: DatabaseSync, item: ItemRow, transfer: SdpTransfer) {
  setItem(db, item, {
    submit_state: "submitted",
    status: transfer.status,
    sdp_transfer_id: transfer.id,
    signature: transfer.signature ?? null,
    error: transfer.error ?? null,
  });
}

function recomputeRunStatus(db: DatabaseSync, runId: string) {
  const items = db.prepare("SELECT status, submit_state FROM payout_items WHERE run_id = ?").all(runId) as Pick<ItemRow, "status" | "submit_state">[];
  let status: string;
  if (items.every((i) => FINAL_OK.has(i.status))) status = "completed";
  else if (items.some((i) => i.submit_state === "unknown")) status = "needs_retry";
  else if (items.some((i) => i.submit_state === "not_submitted")) status = "draft";
  else if (items.some((i) => ["pending", "processing", "submitting"].includes(i.status))) status = "processing";
  else if (items.some((i) => FINAL_OK.has(i.status))) status = "partially_failed";
  else status = "failed";
  db.prepare("UPDATE payout_runs SET status = ?, confirmed_at = CASE WHEN ? = 'completed' THEN ? ELSE confirmed_at END WHERE id = ?").run(
    status,
    status,
    nowIso(),
    runId,
  );
}

function setBatchState(db: DatabaseSync, runId: string, state: string, error: string | null) {
  db.prepare("UPDATE payout_runs SET batch_state = ?, last_error = ? WHERE id = ?").run(state, error, runId);
}

function setItem(db: DatabaseSync, item: ItemRow, patch: Partial<Pick<ItemRow, "submit_state" | "status" | "sdp_transfer_id" | "signature" | "error" | "destination">>) {
  const keys = Object.keys(patch) as (keyof typeof patch)[];
  db.prepare(`UPDATE payout_items SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE run_id = ? AND idx = ?`).run(
    ...keys.map((k) => patch[k] ?? null),
    item.run_id,
    item.idx,
  );
}

function outcomeState(error: unknown): "unknown" | "rejected" {
  if (error instanceof SdpNetworkError) return "unknown";
  if (error instanceof SdpApiError) return error.outcomeUnknown ? "unknown" : "rejected";
  return "unknown";
}

function errorText(error: unknown): string {
  if (error instanceof SdpApiError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}
