"use client";

import { useCallback, useEffect, useState } from "react";
import { api, shortSig } from "@/components/api";
import { explorerAddressUrl, explorerTxUrl } from "@/lib/constants";

type LogRow = {
  id: number;
  runId: string;
  at: string;
  kind: string;
  message: string;
  httpStatus: number | null;
  amount: string | null;
  signature: string | null;
  details: unknown;
};
type Status = {
  ready: boolean;
  prerequisites: string[];
  facilitatorUrl: string;
  facilitator: { ok: boolean; feePayer?: string; error?: string };
  payTo: string | null;
  price: string;
  payer: { address: string; usdc: string | null } | null;
  budget: { cap: string; spent: string; reserved: string; remaining: string };
  log: LogRow[];
};

const KIND_BADGE: Record<string, string> = { "402": "pending", denied: "denied", paid: "paid", error: "failed", signed: "processing", request: "", info: "" };

export default function AgentPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const [cap, setCap] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const s = await api<Status>("/api/agent/status");
    setStatus(s);
    return s;
  }, []);

  useEffect(() => {
    api<Status>("/api/agent/status")
      .then((s) => {
        setStatus(s);
        setCap(s.budget.cap);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  async function act(label: string, fn: () => Promise<unknown>) {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
      await refresh().catch(() => undefined);
    }
  }

  if (!status) return <p className="muted">{error ?? "Checking facilitator and payer…"}</p>;

  return (
    <>
      <h1>
        x402 agent payments <span className="badge devnet">devnet</span>
      </h1>
      <p className="muted">
        A scripted agent (no LLM) buys <code>GET /api/agent/report</code> for {status.price} devnet USDC using x402 V2, the{" "}
        <code>exact</code> scheme and the public facilitator. The spending cap is checked and reserved <em>on the server before signing</em>.
      </p>
      {error && <p className="error">{error}</p>}
      {!status.ready && (
        <div className="notice">
          <strong>Live demo not ready:</strong>
          <ul>
            {status.prerequisites.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          See README → x402 agent for setup.
        </div>
      )}

      <div className="grid2">
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Setup</h2>
          <dl className="kv">
            <dt>Facilitator</dt>
            <dd>
              {status.facilitatorUrl} {status.facilitator.ok ? "✓ v2 exact solana-devnet" : "✗"}
            </dd>
            <dt>Agent payer</dt>
            <dd className="mono">
              {status.payer ? (
                <>
                  <a href={explorerAddressUrl(status.payer.address)} target="_blank" rel="noreferrer">
                    {shortSig(status.payer.address, 6)}
                  </a>{" "}
                  · {status.payer.usdc} USDC
                </>
              ) : (
                "not configured"
              )}
            </dd>
            <dt>Pays to</dt>
            <dd className="mono">{status.payTo ?? "not configured"}</dd>
            <dt>Price</dt>
            <dd>{status.price} USDC per report</dd>
          </dl>
        </div>
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Spending cap</h2>
          <dl className="kv">
            <dt>Cap</dt>
            <dd>{status.budget.cap} USDC</dd>
            <dt>Spent</dt>
            <dd>{status.budget.spent} USDC</dd>
            <dt>Reserved</dt>
            <dd>{status.budget.reserved} USDC</dd>
            <dt>Remaining</dt>
            <dd>{status.budget.remaining} USDC</dd>
          </dl>
          <div className="row" style={{ marginTop: 10 }}>
            <input value={cap} onChange={(e) => setCap(e.target.value)} style={{ maxWidth: 120 }} inputMode="decimal" />
            <button className="secondary" disabled={busy !== null} onClick={() => act("Saving…", () => api("/api/agent/budget", { body: { capUsdc: cap } }))}>
              Set cap
            </button>
            <button className="secondary" disabled={busy !== null} onClick={() => act("Resetting…", () => api("/api/agent/budget", { body: { resetSpend: true } }))}>
              Reset spent
            </button>
          </div>
          <p className="muted" style={{ fontSize: 12 }}>
            An application-level control in this server&apos;s database: it limits what this app will sign, not what the keypair can do
            on-chain.
          </p>
        </div>
      </div>

      <div className="row">
        <button disabled={!status.ready || busy !== null} onClick={() => act("Agent running…", () => api("/api/agent/run", { method: "POST" }))}>
          {busy === "Agent running…" ? busy : "Run agent (buy one report)"}
        </button>
        <button className="secondary" onClick={() => act("Refreshing…", refresh)} disabled={busy !== null}>
          Refresh
        </button>
      </div>

      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Request log</h2>
        {status.log.length === 0 && <p className="muted">No runs yet.</p>}
        <table>
          <tbody>
            {status.log.map((row) => (
              <tr key={row.id}>
                <td className="muted mono" style={{ whiteSpace: "nowrap" }}>
                  {row.at.slice(11, 19)}
                </td>
                <td>
                  <span className={`badge ${KIND_BADGE[row.kind] ?? ""}`}>{row.httpStatus ?? row.kind}</span>
                </td>
                <td>
                  {row.message}
                  {row.signature && (
                    <div className="mono">
                      settlement:{" "}
                      <a href={explorerTxUrl(row.signature)} target="_blank" rel="noreferrer">
                        {row.signature}
                      </a>
                    </div>
                  )}
                  {row.details !== null && (
                    <details>
                      <summary className="muted">details</summary>
                      <pre className="mono" style={{ whiteSpace: "pre-wrap" }}>
                        {JSON.stringify(row.details, null, 2)}
                      </pre>
                    </details>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
