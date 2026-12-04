import type { DatabaseSync } from "node:sqlite";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { formatBaseUnits } from "../amount";
import { USDC_DECIMALS } from "../constants";
import { acquireRunLock, commit, getBudget, log, release, releaseRunLock, reserve } from "./budget";

// A deterministic, scripted "agent" (no LLM). One run = one attempt to buy the report:
//   1. GET the report without payment          -> expect HTTP 402 + PAYMENT-REQUIRED
//   2. check the requirements match exactly what this demo expects (endpoint, network, scheme, asset, payTo, amount)
//   3. reserve budget server-side BEFORE signing -> deny if the cap would be exceeded
//   4. sign the payment (x402 exact scheme) and retry with PAYMENT-SIGNATURE
//   5. read PAYMENT-RESPONSE: commit the reservation on success, release it if definitely unpaid

export type BeforeSignHook = (selected: PaymentRequirements) => Promise<void | { abort: true; reason: string }>;

export type RunnerDeps = {
  db: DatabaseSync;
  fetch: typeof fetch;
  reportUrl: string;
  expected: { network: string; scheme: "exact"; asset: string; payTo: string; amount: bigint; path: string };
  createPayload: (paymentRequired: PaymentRequired, beforeSign: BeforeSignHook) => Promise<PaymentPayload>;
};

export class AgentBusyError extends Error {
  name = "AgentBusyError";
}

export type RunOutcome = "paid" | "denied" | "error" | "unexpected";

export async function runAgentOnce(deps: RunnerDeps): Promise<{ runId: string; outcome: RunOutcome }> {
  const { db, expected } = deps;
  if (!acquireRunLock(db)) throw new AgentBusyError("The agent is already running. Wait for the current run to finish.");
  const runId = `run_${Date.now().toString(36)}`;
  const usdc = (v: bigint) => `${formatBaseUnits(v, USDC_DECIMALS)} USDC`;
  try {
    // 1) unpaid request
    log(db, runId, { kind: "request", message: `GET ${expected.path} (no payment)` });
    const first = await deps.fetch(deps.reportUrl, { cache: "no-store" });
    if (first.status !== 402) {
      log(db, runId, { kind: "error", httpStatus: first.status, message: `Expected HTTP 402, got ${first.status}.`, details: await safeBody(first) });
      return { runId, outcome: "unexpected" };
    }
    const header = first.headers.get("PAYMENT-REQUIRED");
    if (!header) {
      log(db, runId, { kind: "error", httpStatus: 402, message: "402 response had no PAYMENT-REQUIRED header." });
      return { runId, outcome: "unexpected" };
    }
    const paymentRequired = decodePaymentRequiredHeader(header);
    const offered = paymentRequired.accepts.map((a) => ({ scheme: a.scheme, network: a.network, asset: a.asset, amount: a.amount, payTo: a.payTo }));
    log(db, runId, { kind: "402", httpStatus: 402, message: `Payment required (x402 v${paymentRequired.x402Version}).`, details: offered });

    // 2) restrict to the demo endpoint and the expected payment parameters
    const problem = describeMismatch(paymentRequired, deps);
    if (problem) {
      log(db, runId, { kind: "denied", message: `Refusing to pay: ${problem}` });
      return { runId, outcome: "denied" };
    }
    const accepted = paymentRequired.accepts.filter((a) => matches(a, expected));

    // 3 + 4) reserve then sign; the hook runs inside the x402 client right before signing
    let reserved = false;
    let payload: PaymentPayload;
    try {
      payload = await deps.createPayload({ ...paymentRequired, accepts: accepted }, async (selected) => {
        if (!matches(selected, expected)) return { abort: true, reason: "selected requirements differ from the expected ones" };
        const amount = BigInt(selected.amount);
        if (!reserve(db, amount)) {
          const b = getBudget(db);
          return {
            abort: true,
            reason: `spending cap would be exceeded (cap ${usdc(b.capUnits)}, spent ${usdc(b.spentUnits)}, reserved ${usdc(b.reservedUnits)}, this request ${usdc(amount)})`,
          };
        }
        reserved = true;
      });
    } catch (error) {
      if (reserved) release(db, expected.amount);
      const message = (error as Error).message;
      const aborted = /aborted/i.test(message) || /rejected by spendControls/i.test(message);
      log(db, runId, { kind: aborted ? "denied" : "error", message: aborted ? `Denied before signing: ${message}` : `Could not create payment: ${message}` });
      return { runId, outcome: aborted ? "denied" : "error" };
    }
    log(db, runId, { kind: "signed", amountUnits: expected.amount, message: `Signed ${usdc(expected.amount)} payment; retrying with PAYMENT-SIGNATURE.` });

    // 5) paid retry
    let second: Response;
    try {
      second = await deps.fetch(deps.reportUrl, { headers: encodeHeader(payload), cache: "no-store" });
    } catch (error) {
      // We don't know whether the server settled it, so the reservation stays and keeps counting.
      log(db, runId, { kind: "error", message: `Paid request failed: ${(error as Error).message}. Outcome unknown; ${usdc(expected.amount)} stays reserved.` });
      return { runId, outcome: "error" };
    }
    const settlementHeader = second.headers.get("PAYMENT-RESPONSE");
    const settlement = settlementHeader ? safeDecodeSettlement(settlementHeader) : null;
    const body = await safeBody(second);

    if (second.ok && settlement?.success && settlement.transaction) {
      commit(db, expected.amount);
      log(db, runId, {
        kind: "paid",
        httpStatus: second.status,
        amountUnits: expected.amount,
        signature: settlement.transaction,
        message: `Report received. Settled ${usdc(expected.amount)} on ${settlement.network}.`,
        details: body,
      });
      return { runId, outcome: "paid" };
    }
    if (second.status === 402) {
      release(db, expected.amount);
      log(db, runId, {
        kind: "error",
        httpStatus: 402,
        message: `Payment was not accepted: ${settlement?.errorReason ?? describe402(second)}. Reservation released.`,
        details: body,
      });
      return { runId, outcome: "error" };
    }
    log(db, runId, {
      kind: "error",
      httpStatus: second.status,
      message: `Unexpected response after paying (HTTP ${second.status}). Outcome unclear; ${usdc(expected.amount)} stays reserved.`,
      details: { body, settlement },
    });
    return { runId, outcome: "error" };
  } catch (error) {
    log(db, runId, { kind: "error", message: (error as Error).message });
    return { runId, outcome: "error" };
  } finally {
    releaseRunLock(db);
  }
}

function matches(a: PaymentRequirements, e: RunnerDeps["expected"]): boolean {
  return a.scheme === e.scheme && a.network === e.network && a.asset === e.asset && a.payTo === e.payTo && safeBigInt(a.amount) === e.amount;
}

function describeMismatch(pr: PaymentRequired, deps: RunnerDeps): string | null {
  if (pr.x402Version !== 2) return `unsupported x402 version ${pr.x402Version}`;
  const resourcePath = safePath(pr.resource?.url);
  if (resourcePath !== null && resourcePath !== deps.expected.path) return `resource ${pr.resource.url} is not the demo endpoint`;
  if (!pr.accepts.some((a) => matches(a, deps.expected))) {
    const e = deps.expected;
    return `no offer matches ${e.scheme}/${e.network}/${e.asset} ${e.amount} base units to ${e.payTo}`;
  }
  return null;
}

function encodeHeader(payload: PaymentPayload): Record<string, string> {
  return { "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(payload) };
}

function safeDecodeSettlement(h: string) {
  try {
    return decodePaymentResponseHeader(h);
  } catch {
    return null;
  }
}

function describe402(res: Response): string {
  const h = res.headers.get("PAYMENT-REQUIRED");
  if (!h) return "HTTP 402";
  try {
    return decodePaymentRequiredHeader(h).error ?? "HTTP 402";
  } catch {
    return "HTTP 402";
  }
}

async function safeBody(res: Response): Promise<unknown> {
  const text = await res.text().catch(() => "");
  try {
    return JSON.parse(text);
  } catch {
    return text.slice(0, 500);
  }
}

function safeBigInt(v: string): bigint | null {
  try {
    return BigInt(v);
  } catch {
    return null;
  }
}

function safePath(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).pathname;
  } catch {
    return null;
  }
}
