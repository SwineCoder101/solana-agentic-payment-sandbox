import { beforeEach, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../db";
import { SdpClient } from "./sdp-client";
import { createPayoutRun, executePayoutRun, getPayoutRun } from "./service";

const A = "AozNEeYTvnGASCAnTXpLJRwKZUaShuk5whM8YfEQf3CY";
const B = "46s3W6iDMxvAwT5sgVK7A7LNjveXGioFz24i2PBmGG3d";

/**
 * A fake SDP that behaves like the documented API: it remembers responses per Idempotency-Key and
 * replays them, and counts how many payments it actually "sent". Failures can be scripted per call.
 */
function fakeSdp() {
  const replay = new Map<string, unknown>();
  const sent: { path: string; key: string; body: Record<string, unknown> }[] = [];
  const keysSeen: string[] = [];
  const failures: ("network" | "500" | "400")[] = [];
  let n = 0;

  const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const key = (init?.headers as Record<string, string>)["idempotency-key"];
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (key) keysSeen.push(key);
    const failure = failures.shift();
    if (failure === "network") throw new TypeError("fetch failed");
    if (failure === "400") return Response.json({ error: { code: "TRANSACTION_FAILED", message: "insufficient funds" } }, { status: 400 });

    let data: unknown;
    if (key && replay.has(key)) {
      data = replay.get(key);
    } else if (path.endsWith("/transfer-batches/execute")) {
      sent.push({ path, key: key!, body });
      const recipients = body.recipients as { externalId: string; counterpartyAccountId: string; amount: string }[];
      data = {
        batch: { id: `xbatch_${++n}`, status: "confirmed", externalId: body.externalId, transactionCount: recipients.length },
        // each recipient lands in its own chunk to show multiple transactions per batch
        recipients: recipients.map((r, i) => ({ id: `r${i}`, transferId: `xfr_b${i}`, externalId: r.externalId, counterpartyAccountId: r.counterpartyAccountId, amount: r.amount, status: "confirmed" })),
        transfers: recipients.map((_, i) => ({ id: `xfr_b${i}`, status: "confirmed", signature: `SIGBATCH${i}` })),
      };
    } else if (path.endsWith("/transfers/execute")) {
      sent.push({ path, key: key!, body });
      data = { transfer: { id: `xfr_${++n}`, status: "finalized", signature: `SIG${n}`, destination: body.destination } };
    } else {
      return Response.json({ error: { code: "NOT_FOUND", message: path } }, { status: 404 });
    }
    // The real API records the outcome before replying; a 5xx after recording is simulated here.
    if (key) replay.set(key, data);
    if (failure === "500") return Response.json({ error: { code: "INTERNAL", message: "boom" } }, { status: 500 });
    return Response.json({ data, meta: {} });
  };
  return { client: new SdpClient({ apiKey: "sf_test", baseUrl: "https://sdp-api-devnet.solana.com", fetch: fetchImpl as typeof fetch }), sent, keysSeen, failures };
}

let db: DatabaseSync;
beforeEach(() => {
  db = openDatabase(":memory:");
});

describe("SDP payout runs", () => {
  it("sends saved counterparties as ONE batch and maps per-recipient signatures from multiple chunks", async () => {
    const sdp = fakeSdp();
    const run = createPayoutRun(db, {
      token: "USDC",
      recipients: [
        { kind: "saved", label: "Ana", counterpartyAccountId: "cpacct_1", amount: "0.10" },
        { kind: "saved", label: "Bo", counterpartyAccountId: "cpacct_2", amount: "0.25" },
      ],
    });
    expect(run.total).toBe("0.35");
    const done = await executePayoutRun(db, sdp.client, run.id, "cwlt_1");
    expect(sdp.sent).toHaveLength(1);
    expect(sdp.sent[0]!.body).toMatchObject({ sourceCustodyWalletId: "cwlt_1", token: "USDC", externalId: `run_${run.id}` });
    expect(done.status).toBe("completed");
    expect(done.items.map((i) => i.signature)).toEqual(["SIGBATCH0", "SIGBATCH1"]);
  });

  it("retries a batch after a network error with the SAME idempotency key and never pays twice", async () => {
    const sdp = fakeSdp();
    const run = createPayoutRun(db, { token: "USDC", recipients: [{ kind: "saved", label: "Ana", counterpartyAccountId: "cpacct_1", amount: "1" }] });
    sdp.failures.push("500"); // SDP executed it but the reply was lost
    const first = await executePayoutRun(db, sdp.client, run.id, "cwlt_1");
    expect(first.status).toBe("needs_retry");
    expect(first.canSubmit).toBe(true);

    const second = await executePayoutRun(db, sdp.client, run.id, "cwlt_1");
    expect(second.status).toBe("completed");
    expect(new Set(sdp.keysSeen)).toEqual(new Set([`${run.id}:batch`]));
    expect(sdp.sent).toHaveLength(1); // only one real payment

    // Calling execute again is a no-op.
    await executePayoutRun(db, sdp.client, run.id, "cwlt_1");
    expect(sdp.keysSeen).toHaveLength(2);
  });

  it("sends raw addresses as one transfer each and retries only the unknown one", async () => {
    const sdp = fakeSdp();
    const run = createPayoutRun(db, {
      token: "USDC",
      recipients: [
        { kind: "raw", label: "A", destination: A, amount: "0.5" },
        { kind: "raw", label: "B", destination: B, amount: "0.5" },
      ],
    });
    // first transfer succeeds, second hits a network error (outcome unknown)
    sdp.failures.push(undefined as never, "network");
    const first = await executePayoutRun(db, sdp.client, run.id, "cwlt_1");
    expect(first.items.map((i) => i.submitState)).toEqual(["submitted", "unknown"]);
    expect(first.status).toBe("needs_retry");

    const second = await executePayoutRun(db, sdp.client, run.id, "cwlt_1");
    expect(second.status).toBe("completed");
    expect(sdp.keysSeen).toEqual([`${run.id}:item:0`, `${run.id}:item:1`, `${run.id}:item:1`]);
    expect(sdp.sent).toHaveLength(2);
    expect(second.items.every((i) => i.signature)).toBe(true);
  });

  it("does not resend a recipient that SDP definitively rejected", async () => {
    const sdp = fakeSdp();
    const run = createPayoutRun(db, { token: "USDC", recipients: [{ kind: "raw", label: "A", destination: A, amount: "1" }] });
    sdp.failures.push("400");
    const first = await executePayoutRun(db, sdp.client, run.id, "cwlt_1");
    expect(first.status).toBe("failed");
    expect(first.canSubmit).toBe(false);
    await executePayoutRun(db, sdp.client, run.id, "cwlt_1");
    expect(sdp.keysSeen).toHaveLength(1);
  });

  it("blocks concurrent execution of the same run", async () => {
    const sdp = fakeSdp();
    const run = createPayoutRun(db, { token: "USDC", recipients: [{ kind: "raw", label: "A", destination: A, amount: "1" }] });
    const results = await Promise.allSettled([
      executePayoutRun(db, sdp.client, run.id, "cwlt_1"),
      executePayoutRun(db, sdp.client, run.id, "cwlt_1"),
    ]);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(sdp.sent).toHaveLength(1);
    expect(getPayoutRun(db, run.id)!.status).toBe("completed");
  });

  it.each([
    [{ token: "USDC", recipients: [] }, /1 to 2 recipients/],
    [{ token: "USDC", recipients: [{ kind: "raw", label: "x", destination: "bad", amount: "1" }] }, /valid Solana wallet/],
    [{ token: "USDC", recipients: [{ kind: "raw", label: "x", destination: A, amount: "1.0000001" }] }, /invalid amount/],
    [{ token: "USDC", recipients: [{ kind: "saved", label: "x", amount: "1" }] }, /saved counterparty/],
  ])("validates input %#", (input, message) => {
    expect(() => createPayoutRun(db, input)).toThrow(message);
  });
});
