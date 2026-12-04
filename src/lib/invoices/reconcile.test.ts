import { beforeEach, describe, expect, it, vi } from "vitest";
import { address, type Address } from "@solana/kit";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../db";
import { createInvoice } from "./service";
import { getInvoice, getSettlement, listChecks } from "./repo";
import { reconcileInvoice, type ReconcileDeps } from "./reconcile";
import { RpcUnavailableError } from "../solana/rpc";
import { makeTransferTx } from "../../../test/fixtures";
import type { RpcTransactionResponse } from "../solana/verify";

const RECIPIENT = "AozNEeYTvnGASCAnTXpLJRwKZUaShuk5whM8YfEQf3CY";
const SIG_A = "5".repeat(87) + "1"; // syntactically valid base58 signatures for the fake RPC
const SIG_B = "4".repeat(87) + "1";

let db: DatabaseSync;
let chain: Map<string, { refs: string[]; tx: RpcTransactionResponse }>;

function deps(overrides: Partial<ReconcileDeps> = {}): ReconcileDeps {
  return {
    db,
    commitment: "confirmed",
    fetchSignatures: vi.fn(async (reference: Address) =>
      [...chain.entries()].filter(([, v]) => v.refs.includes(reference)).map(([signature]) => ({ signature, err: null })),
    ),
    fetchTransaction: vi.fn(async (sig: string) => chain.get(sig)?.tx ?? null),
    ...overrides,
  };
}

async function payInvoice(sig: string, invoiceId: string, opts: { amount?: bigint } = {}) {
  const inv = getInvoice(db, invoiceId)!;
  const tx = await makeTransferTx({
    recipient: address(inv.recipient),
    mint: address(inv.mint),
    amount: opts.amount ?? BigInt(inv.amount_base_units),
    reference: address(inv.reference),
  });
  chain.set(sig, { refs: [inv.reference], tx });
}

beforeEach(() => {
  db = openDatabase(":memory:");
  chain = new Map();
});

describe("reconcileInvoice", () => {
  it("stays pending when nothing references the invoice", async () => {
    const inv = createInvoice(db, { description: "t", recipient: RECIPIENT, amount: "1.5" });
    expect(await reconcileInvoice(deps(), inv.id)).toMatchObject({ status: "pending", checked: 0 });
    expect(getInvoice(db, inv.id)!.status).toBe("pending");
  });

  it("settles a valid payment found via the reference and is idempotent afterwards", async () => {
    const inv = createInvoice(db, { description: "t", recipient: RECIPIENT, amount: "1.5" });
    await payInvoice(SIG_A, inv.id);
    expect(await reconcileInvoice(deps(), inv.id)).toEqual({ status: "paid", signature: SIG_A, alreadyPaid: false });
    expect(getSettlement(db, inv.id)!.signature).toBe(SIG_A);

    const again = deps();
    expect(await reconcileInvoice(again, inv.id)).toMatchObject({ status: "paid", signature: SIG_A, alreadyPaid: true });
    expect(again.fetchSignatures).not.toHaveBeenCalled();
  });

  it("records why a wrong-amount candidate was rejected and keeps the invoice pending", async () => {
    const inv = createInvoice(db, { description: "t", recipient: RECIPIENT, amount: "1.5" });
    await payInvoice(SIG_A, inv.id, { amount: 1_000_000n });
    expect(await reconcileInvoice(deps(), inv.id)).toMatchObject({ status: "pending", checked: 1 });
    expect(listChecks(db, inv.id)[0]).toMatchObject({ signature: SIG_A, outcome: "rejected" });
    expect(listChecks(db, inv.id)[0]!.reason).toMatch(/expected exactly 1500000/);
  });

  it("treats a client signature only as a hint: a payment for invoice A cannot settle invoice B", async () => {
    const a = createInvoice(db, { description: "a", recipient: RECIPIENT, amount: "1" });
    const b = createInvoice(db, { description: "b", recipient: RECIPIENT, amount: "1" });
    await payInvoice(SIG_A, a.id);
    const result = await reconcileInvoice(deps(), b.id, SIG_A);
    expect(result.status).toBe("pending");
    expect(listChecks(db, b.id)[0]!.reason).toMatch(/references/);
  });

  it("never lets one signature settle two invoices (DB uniqueness), even if verification passed", async () => {
    const a = createInvoice(db, { description: "a", recipient: RECIPIENT, amount: "1" });
    const b = createInvoice(db, { description: "b", recipient: RECIPIENT, amount: "1" });
    await payInvoice(SIG_A, a.id);
    await reconcileInvoice(deps(), a.id);
    // Simulate a malicious/buggy RPC returning a B-valid transaction under A's signature.
    await payInvoice(SIG_A, b.id);
    const result = await reconcileInvoice(deps(), b.id, SIG_A);
    expect(result.status).toBe("pending");
    expect(listChecks(db, b.id)[0]!.reason).toMatch(/already settled invoice/);
    expect(getInvoice(db, b.id)!.status).toBe("pending");
  });

  it("settles exactly once under concurrent reconciliation", async () => {
    const inv = createInvoice(db, { description: "t", recipient: RECIPIENT, amount: "2" });
    await payInvoice(SIG_A, inv.id);
    await payInvoice(SIG_B, inv.id); // a second valid payment (customer paid twice)
    const results = await Promise.all([reconcileInvoice(deps(), inv.id), reconcileInvoice(deps(), inv.id), reconcileInvoice(deps(), inv.id)]);
    expect(results.every((r) => r.status === "paid")).toBe(true);
    const rows = db.prepare("SELECT COUNT(*) AS n FROM settlements WHERE invoice_id = ?").get(inv.id) as { n: number };
    expect(rows.n).toBe(1);
  });

  it("keeps the invoice pending and surfaces a retryable error when RPC is down", async () => {
    const inv = createInvoice(db, { description: "t", recipient: RECIPIENT, amount: "1" });
    const down = deps({
      fetchSignatures: async () => {
        throw new RpcUnavailableError("fetch failed");
      },
    });
    await expect(reconcileInvoice(down, inv.id)).rejects.toBeInstanceOf(RpcUnavailableError);
    expect(getInvoice(db, inv.id)!.status).toBe("pending");
  });

  it("ignores malformed hint signatures", async () => {
    const inv = createInvoice(db, { description: "t", recipient: RECIPIENT, amount: "1" });
    const d = deps();
    await reconcileInvoice(d, inv.id, "not-a-signature");
    expect(d.fetchTransaction).not.toHaveBeenCalled();
  });
});

describe("createInvoice", () => {
  it("stores exact base units and a unique reference", () => {
    const a = createInvoice(db, { description: "x", recipient: RECIPIENT, amount: "0.000001" });
    const b = createInvoice(db, { description: "x", recipient: RECIPIENT, amount: "0.000001" });
    expect(a.amount_base_units).toBe("1");
    expect(a.reference).not.toBe(b.reference);
  });

  it.each([
    [{ description: "", recipient: RECIPIENT, amount: "1" }, /Description/],
    [{ description: "x", recipient: "nope", amount: "1" }, /Recipient/],
    [{ description: "x", recipient: RECIPIENT, amount: "0" }, /greater than zero/],
    [{ description: "x", recipient: RECIPIENT, amount: "1.1234567" }, /decimal places/],
  ])("rejects invalid input %#", (input, message) => {
    expect(() => createInvoice(db, input)).toThrow(message);
  });
});
