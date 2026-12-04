"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, shortSig } from "@/components/api";
import { explorerTxUrl } from "@/lib/constants";

type InvoiceSummary = {
  id: string;
  description: string;
  recipient: string;
  amount: string;
  status: "pending" | "paid";
  createdAt: string;
  signature: string | null;
};
type Status = {
  rpcHost: string;
  rpc: { ok: boolean; error?: string };
  commitment: string;
  usdcMint: string;
  defaultRecipient: string | null;
};

export default function HomePage() {
  const router = useRouter();
  const [invoices, setInvoices] = useState<InvoiceSummary[] | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ description: "", recipient: "", amount: "1.00" });
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api<{ invoices: InvoiceSummary[] }>("/api/invoices");
      setInvoices(data.invoices);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    api<{ invoices: InvoiceSummary[] }>("/api/invoices")
      .then((d) => setInvoices(d.invoices))
      .catch((e: Error) => setError(e.message));
    api<Status>("/api/status")
      .then((s) => {
        setStatus(s);
        if (s.defaultRecipient) setForm((f) => (f.recipient ? f : { ...f, recipient: s.defaultRecipient! }));
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const { invoice } = await api<{ invoice: { id: string } }>("/api/invoices", { body: form });
      router.push(`/invoices/${invoice.id}`);
    } catch (e) {
      setError((e as Error).message);
      setCreating(false);
    }
  }

  return (
    <>
      <h1>Invoices</h1>
      <p className="muted">
        Create an invoice in devnet USDC, pay it with a browser wallet or a Solana Pay QR code, and watch the server verify the
        payment on-chain before the ledger marks it paid.
      </p>

      {status && !status.rpc.ok && (
        <div className="error">
          Devnet RPC problem ({status.rpcHost}): {status.rpc.error}
          {"\n"}Check SOLANA_RPC_URL in .env.local. The default is https://api.devnet.solana.com.
        </div>
      )}
      {error && <div className="error">{error}</div>}

      <div className="grid2">
        <form className="panel" onSubmit={create}>
          <h2 style={{ marginTop: 0 }}>New invoice</h2>
          <label htmlFor="description">Description (stored only in the local database)</label>
          <input
            id="description"
            required
            maxLength={140}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder="Logo design, March"
          />
          <label htmlFor="recipient">Recipient wallet address (devnet)</label>
          <input
            id="recipient"
            required
            className="mono"
            value={form.recipient}
            onChange={(e) => setForm({ ...form, recipient: e.target.value })}
            placeholder="Your merchant wallet address"
          />
          <label htmlFor="amount">Amount (devnet USDC, up to 6 decimals)</label>
          <input
            id="amount"
            required
            inputMode="decimal"
            pattern="^(0|[1-9]\d*)(\.\d{1,6})?$"
            value={form.amount}
            onChange={(e) => setForm({ ...form, amount: e.target.value })}
          />
          <div className="row" style={{ marginTop: 14 }}>
            <button type="submit" disabled={creating}>
              {creating ? "Creating…" : "Create invoice"}
            </button>
          </div>
        </form>

        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Network</h2>
          {status ? (
            <dl className="kv">
              <dt>Cluster</dt>
              <dd>
                <span className="badge devnet">devnet</span>
              </dd>
              <dt>RPC</dt>
              <dd>
                {status.rpcHost} {status.rpc.ok ? "✓" : "✗"}
              </dd>
              <dt>Commitment</dt>
              <dd>{status.commitment}</dd>
              <dt>USDC mint</dt>
              <dd className="mono">{status.usdcMint}</dd>
            </dl>
          ) : (
            <p className="muted">Loading…</p>
          )}
          <p className="muted" style={{ fontSize: 13 }}>
            Need test funds? Devnet SOL: <a href="https://faucet.solana.com">faucet.solana.com</a> · Devnet USDC:{" "}
            <a href="https://faucet.circle.com">faucet.circle.com</a> (pick Solana Devnet).
          </p>
        </div>
      </div>

      <div className="panel">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2 style={{ margin: 0 }}>Ledger</h2>
          <button className="secondary" onClick={() => void load()}>
            Refresh
          </button>
        </div>
        {invoices === null ? (
          <p className="muted">Loading…</p>
        ) : invoices.length === 0 ? (
          <p className="muted">No invoices yet. Create one above.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Description</th>
                <th>Amount</th>
                <th>Status</th>
                <th>Settlement</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((inv) => (
                <tr key={inv.id}>
                  <td>
                    <Link href={`/invoices/${inv.id}`} className="mono">
                      {inv.id}
                    </Link>
                  </td>
                  <td>{inv.description}</td>
                  <td>{inv.amount} USDC</td>
                  <td>
                    <span className={`badge ${inv.status}`}>{inv.status}</span>
                  </td>
                  <td>
                    {inv.signature ? (
                      <a className="mono" href={explorerTxUrl(inv.signature)} target="_blank" rel="noreferrer">
                        {shortSig(inv.signature)}
                      </a>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
