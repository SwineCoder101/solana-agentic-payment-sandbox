import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequired } from "@x402/core/types";
import { openDatabase } from "../db";
import { DEVNET_CAIP2, DEVNET_USDC_MINT } from "../constants";
import { acquireRunLock, ensureBudget, getBudget, listLog, reserve, setCap } from "./budget";
import { runAgentOnce, type RunnerDeps, AgentBusyError } from "./runner";

const PAY_TO = "AozNEeYTvnGASCAnTXpLJRwKZUaShuk5whM8YfEQf3CY";
const PRICE = 10_000n; // 0.01 USDC
const URL_ = "http://localhost:3000/api/agent/report";

let db: DatabaseSync;
beforeEach(() => {
  db = openDatabase(":memory:");
  ensureBudget(db, 20_000n); // cap 0.02 USDC = two reports
});

function requirements(over: Partial<PaymentRequired["accepts"][number]> = {}): PaymentRequired {
  return {
    x402Version: 2,
    resource: { url: URL_, description: "", mimeType: "application/json" },
    accepts: [{ scheme: "exact", network: DEVNET_CAIP2, asset: DEVNET_USDC_MINT, amount: PRICE.toString(), payTo: PAY_TO, maxTimeoutSeconds: 120, extra: {}, ...over }],
  };
}

/** Fake paid endpoint + fake signer. `signed` counts how many payloads were actually signed. */
function harness(opts: { offer?: PaymentRequired; settle?: "ok" | "rejected" | "network" } = {}) {
  let signed = 0;
  let sig = 0;
  const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const paid = new Headers(init?.headers).get("PAYMENT-SIGNATURE");
    if (!paid) return new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(opts.offer ?? requirements()) } });
    if (opts.settle === "network") throw new TypeError("socket hang up");
    if (opts.settle === "rejected") {
      return new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader({ ...requirements(), error: "insufficient_funds" }) } });
    }
    const settlement = { success: true, transaction: `SIG${++sig}`, network: DEVNET_CAIP2, payer: "payer" };
    return Response.json({ report: { ok: true } }, { headers: { "PAYMENT-RESPONSE": encodePaymentResponseHeader(settlement as never) } });
  });
  const deps: RunnerDeps = {
    db,
    fetch: fetchImpl as unknown as typeof fetch,
    reportUrl: URL_,
    expected: { scheme: "exact", network: DEVNET_CAIP2, asset: DEVNET_USDC_MINT, payTo: PAY_TO, amount: PRICE, path: "/api/agent/report" },
    // Mirrors x402Client: the hook runs before signing; an abort throws and nothing is signed.
    createPayload: async (pr, beforeSign) => {
      const r = await beforeSign(pr.accepts[0]!);
      if (r && "abort" in r) throw new Error(`Payment creation aborted: ${r.reason}`);
      signed++;
      return { x402Version: 2, accepted: pr.accepts[0]!, payload: { transaction: "base64tx" } } as PaymentPayload;
    },
  };
  return { deps, signed: () => signed, fetchImpl };
}

describe("x402 agent runner", () => {
  it("gets a 402 first, then pays and records the settlement signature", async () => {
    const h = harness();
    expect(await runAgentOnce(h.deps)).toMatchObject({ outcome: "paid" });
    const kinds = listLog(db).map((l) => l.kind).reverse();
    expect(kinds).toEqual(["request", "402", "signed", "paid"]);
    expect(listLog(db)[0]!.signature).toBe("SIG1");
    expect(getBudget(db)).toMatchObject({ spentUnits: PRICE, reservedUnits: 0n });
  });

  it("denies BEFORE signing once the cap would be exceeded", async () => {
    const h = harness();
    await runAgentOnce(h.deps);
    await runAgentOnce(h.deps);
    expect(h.signed()).toBe(2);
    const third = await runAgentOnce(h.deps);
    expect(third.outcome).toBe("denied");
    expect(h.signed()).toBe(2); // nothing signed
    expect(h.fetchImpl).toHaveBeenCalledTimes(5); // 2x(402+paid) + 1 unpaid probe; no paid retry
    expect(listLog(db)[0]!.message).toMatch(/Denied before signing: .*spending cap would be exceeded/);
    expect(getBudget(db).spentUnits).toBe(20_000n);
  });

  it("refuses offers that don't match the expected payment parameters", async () => {
    for (const offer of [
      requirements({ payTo: "46s3W6iDMxvAwT5sgVK7A7LNjveXGioFz24i2PBmGG3d" }),
      requirements({ amount: "10001" }),
      requirements({ asset: "So11111111111111111111111111111111111111112" }),
      requirements({ network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" }),
      { ...requirements(), resource: { url: "http://evil.example/other", description: "", mimeType: "" } },
    ]) {
      const h = harness({ offer });
      expect((await runAgentOnce(h.deps)).outcome).toBe("denied");
      expect(h.signed()).toBe(0);
    }
    expect(getBudget(db)).toMatchObject({ spentUnits: 0n, reservedUnits: 0n });
  });

  it("releases the reservation when the payment is definitely rejected", async () => {
    const h = harness({ settle: "rejected" });
    expect((await runAgentOnce(h.deps)).outcome).toBe("error");
    expect(getBudget(db)).toMatchObject({ spentUnits: 0n, reservedUnits: 0n });
  });

  it("keeps the reservation when the outcome is unknown, so retries can't exceed the cap", async () => {
    const lost = harness({ settle: "network" });
    await runAgentOnce(lost.deps);
    await runAgentOnce(lost.deps);
    expect(getBudget(db)).toMatchObject({ reservedUnits: 20_000n, remainingUnits: 0n });
    const ok = harness();
    expect((await runAgentOnce(ok.deps)).outcome).toBe("denied");
    expect(ok.signed()).toBe(0);
  });

  it("allows only one run at a time", async () => {
    expect(acquireRunLock(db)).toBe(true);
    await expect(runAgentOnce(harness().deps)).rejects.toBeInstanceOf(AgentBusyError);
  });
});

describe("budget reservation", () => {
  it("never lets concurrent reservations exceed the cap", () => {
    setCap(db, 25_000n);
    const results = Array.from({ length: 10 }, () => reserve(db, PRICE));
    expect(results.filter(Boolean)).toHaveLength(2);
    expect(getBudget(db)).toMatchObject({ reservedUnits: 20_000n, remainingUnits: 5_000n });
  });

  it("concurrent runs: the lock plus atomic reservation keep spending within the cap", async () => {
    setCap(db, 10_000n);
    const h = harness();
    const results = await Promise.allSettled([runAgentOnce(h.deps), runAgentOnce(h.deps), runAgentOnce(h.deps)]);
    const paid = results.filter((r) => r.status === "fulfilled" && r.value.outcome === "paid");
    expect(paid).toHaveLength(1);
    expect(h.signed()).toBe(1);
    expect(getBudget(db).spentUnits).toBe(10_000n);
  });
});
