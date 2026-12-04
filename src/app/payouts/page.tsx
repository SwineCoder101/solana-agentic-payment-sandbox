"use client";

import { useCallback, useEffect, useState } from "react";
import { api, shortSig } from "@/components/api";
import { explorerAddressUrl } from "@/lib/constants";
import type { PayoutRunDto } from "@/lib/payouts/service";

type Overview = {
  setupWallets: { id: string; address: string; label?: string; purpose?: string }[] | null;
  setupError: string | null;
  enabled: boolean; missing: string[]; baseUrl: string; token: string | null; runs: PayoutRunDto[] };
type Accounts = {
  wallet: { id: string; address: string; label?: string; balances: { token?: string; mint?: string; uiAmount?: string }[]; balanceError: string | null } | null;
  walletError: string | null;
  accounts: { id: string; counterpartyName: string; label?: string | null; details?: { address?: string } }[];
};
type Row = { kind: "saved" | "raw"; label: string; counterpartyAccountId: string; destination: string; amount: string };

const emptyRow = (n: number): Row => ({ kind: "saved", label: `Recipient ${n}`, counterpartyAccountId: "", destination: "", amount: "0.10" });

export default function PayoutsPage() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [accounts, setAccounts] = useState<Accounts | null>(null);
  const [rows, setRows] = useState<Row[]>([emptyRow(1), emptyRow(2)]);
  const [draft, setDraft] = useState<PayoutRunDto | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newCp, setNewCp] = useState({ displayName: "", address: "" });

  const loadAll = useCallback(async () => {
    const o = await api<Overview>("/api/payouts");
    setOverview(o);
    if (o.enabled) setAccounts(await api<Accounts>("/api/payouts/accounts"));
  }, []);

  useEffect(() => {
    api<Overview>("/api/payouts")
      .then(async (o) => {
        setOverview(o);
        if (o.enabled) setAccounts(await api<Accounts>("/api/payouts/accounts"));
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (!overview) return <p className="muted">{error ?? "Loading…"}</p>;
  if (!overview.enabled) return <SetupInstructions overview={overview} />;

  const update = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const hasRaw = rows.some((r) => r.kind === "raw");
  const hasSaved = rows.some((r) => r.kind === "saved");

  return (
    <>
      <h1>
        SDP payouts <span className="badge devnet">devnet sandbox</span>
      </h1>
      <p className="muted">
        Pay out devnet {overview.token} from your SDP transfer wallet. Saved counterparty accounts go out as one{" "}
        <code>transfer-batches/execute</code> call; raw wallet addresses are sent as one <code>transfers/execute</code> call per
        recipient.
      </p>
      {error && <p className="error">{error}</p>}

      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Source wallet</h2>
        {accounts?.walletError && <p className="error">{accounts.walletError}</p>}
        {accounts?.wallet ? (
          <dl className="kv">
            <dt>Wallet</dt>
            <dd className="mono">{accounts.wallet.id}</dd>
            <dt>Address</dt>
            <dd className="mono">
              <a href={explorerAddressUrl(accounts.wallet.address)} target="_blank" rel="noreferrer">
                {accounts.wallet.address}
              </a>
            </dd>
            <dt>Balances</dt>
            <dd>
              {accounts.wallet.balanceError
                ? accounts.wallet.balanceError
                : accounts.wallet.balances.map((b) => `${b.uiAmount} ${b.token ?? b.mint}`).join(" · ") || "empty: fund it (see README)"}
            </dd>
          </dl>
        ) : (
          !accounts?.walletError && <p className="muted">Loading wallet…</p>
        )}
      </div>

      <div className="panel">
        <h2 style={{ marginTop: 0 }}>1 · Recipients</h2>
        {rows.map((row, i) => (
          <div key={i} className="grid2" style={{ borderBottom: "1px solid var(--border)", paddingBottom: 12, marginBottom: 12 }}>
            <div>
              <label>Label (local only)</label>
              <input value={row.label} onChange={(e) => update(i, { label: e.target.value })} />
              <label>Type</label>
              <select value={row.kind} onChange={(e) => update(i, { kind: e.target.value as Row["kind"] })}>
                <option value="saved">Saved counterparty account (batch)</option>
                <option value="raw">Raw wallet address (separate transfer)</option>
              </select>
            </div>
            <div>
              {row.kind === "saved" ? (
                <>
                  <label>Counterparty account</label>
                  <select value={row.counterpartyAccountId} onChange={(e) => update(i, { counterpartyAccountId: e.target.value })}>
                    <option value="">Choose…</option>
                    {accounts?.accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.counterpartyName}: {a.details?.address?.slice(0, 6)}… ({a.id})
                      </option>
                    ))}
                  </select>
                </>
              ) : (
                <>
                  <label>Wallet address</label>
                  <input className="mono" value={row.destination} onChange={(e) => update(i, { destination: e.target.value })} />
                </>
              )}
              <label>Amount ({overview.token})</label>
              <input value={row.amount} inputMode="decimal" onChange={(e) => update(i, { amount: e.target.value })} />
            </div>
          </div>
        ))}
        <button
          disabled={busy !== null}
          onClick={() =>
            run("Preparing preview…", async () => {
              const { run: created } = await api<{ run: PayoutRunDto }>("/api/payouts", { body: { recipients: rows } });
              setDraft(created);
              setConfirmed(false);
            })
          }
        >
          Preview payout
        </button>
        <details style={{ marginTop: 12 }}>
          <summary className="muted">Save a wallet address as a counterparty account</summary>
          <div className="row" style={{ marginTop: 8 }}>
            <input placeholder="Display name" value={newCp.displayName} onChange={(e) => setNewCp({ ...newCp, displayName: e.target.value })} style={{ maxWidth: 200 }} />
            <input className="mono" placeholder="Wallet address" value={newCp.address} onChange={(e) => setNewCp({ ...newCp, address: e.target.value })} style={{ maxWidth: 420 }} />
            <button
              className="secondary"
              disabled={busy !== null}
              onClick={() =>
                run("Saving…", async () => {
                  await api("/api/payouts/accounts", { body: newCp });
                  setNewCp({ displayName: "", address: "" });
                  await loadAll();
                })
              }
            >
              Save
            </button>
          </div>
        </details>
      </div>

      {draft && draft.status === "draft" && (
        <div className="panel" style={{ borderColor: "var(--warn)" }}>
          <h2 style={{ marginTop: 0 }}>2 · Confirm</h2>
          <table>
            <thead>
              <tr>
                <th>Recipient</th>
                <th>Destination</th>
                <th>Amount</th>
                <th>Sent as</th>
              </tr>
            </thead>
            <tbody>
              {draft.items.map((item) => (
                <tr key={item.idx}>
                  <td>{item.label}</td>
                  <td className="mono">{item.kind === "saved" ? item.counterpartyAccountId : item.destination}</td>
                  <td>
                    {item.amount} {draft.token}
                  </td>
                  <td>{item.kind === "saved" ? "batch" : "own transfer"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            Total: <strong>{draft.total} {draft.token}</strong> from <span className="mono">{accounts?.wallet?.address ?? "your SDP wallet"}</span>.
          </p>
          {hasSaved && (
            <p className="muted" style={{ fontSize: 13 }}>
              Batch: SDP chunks recipients into Solana transactions, so a batch can produce several signatures. Each recipient shows the
              signature of the chunk that paid it.
            </p>
          )}
          {hasRaw && (
            <p className="muted" style={{ fontSize: 13 }}>
              Raw addresses: each is a separate SDP transfer and a separate Solana transaction. They succeed or fail independently, so one
              can be paid while another fails.
            </p>
          )}
          <label className="row" style={{ color: "var(--text)" }}>
            <input type="checkbox" style={{ width: "auto" }} checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />I want to
            send this live devnet payout now.
          </label>
          <button
            disabled={!confirmed || busy !== null}
            onClick={() =>
              run("Sending payout…", async () => {
                const { run: done } = await api<{ run: PayoutRunDto }>(`/api/payouts/${draft.id}/execute`, { body: { confirm: true } });
                setDraft(done);
                await loadAll();
              })
            }
          >
            {busy ?? "Send live devnet payout"}
          </button>
        </div>
      )}

      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Payout runs</h2>
        {overview.runs.length === 0 && <p className="muted">No payout runs yet.</p>}
        {overview.runs.map((r) => (
          <div key={r.id} style={{ borderBottom: "1px solid var(--border)", padding: "10px 0" }}>
            <div className="row">
              <span className="mono">{r.id}</span>
              <span className={`badge ${r.status}`}>{r.status}</span>
              <span>
                {r.total} {r.token}
              </span>
              {r.batchId && <span className="muted mono">batch {r.batchId}</span>}
              {r.status !== "draft" && (
                <button className="secondary" disabled={busy !== null} onClick={() => run("Refreshing…", async () => {
                  await api(`/api/payouts/${r.id}/refresh`, { method: "POST" });
                  await loadAll();
                })}>
                  Refresh status
                </button>
              )}
              {r.status === "needs_retry" && (
                <button disabled={busy !== null} onClick={() => run("Retrying…", async () => {
                  await api(`/api/payouts/${r.id}/execute`, { body: { confirm: true } });
                  await loadAll();
                })}>
                  Retry submission (same idempotency keys)
                </button>
              )}
            </div>
            {r.lastError && <p className="error">{r.lastError}</p>}
            <table>
              <tbody>
                {r.items.map((item) => (
                  <tr key={item.idx}>
                    <td>{item.label}</td>
                    <td>{item.kind === "saved" ? "batch" : "transfer"}</td>
                    <td>
                      {item.amount} {r.token}
                    </td>
                    <td>
                      <span className={`badge ${item.status}`}>{item.status}</span>
                    </td>
                    <td className="mono">
                      {item.explorerUrl ? (
                        <a href={item.explorerUrl} target="_blank" rel="noreferrer">
                          {shortSig(item.signature!)}
                        </a>
                      ) : (
                        <span className="muted">no signature yet</span>
                      )}
                    </td>
                    <td>{item.error}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </>
  );
}

function SetupInstructions({ overview }: { overview: Overview }) {
  return (
    <>
      <h1>
        SDP payouts <span className="badge">disabled</span>
      </h1>
      <p className="notice">This optional example is off because the server is missing: {overview.missing.join(", ")}.</p>
      {overview.setupError && <p className="error">SDP_API_KEY is set, but listing wallets failed: {overview.setupError}</p>}
      {overview.setupWallets && (
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Wallets visible to your API key</h2>
          {overview.setupWallets.length === 0 ? (
            <p className="muted">No wallets yet. Create one in the dashboard (step 2 below), and make sure the key&apos;s Access includes it.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>SDP_SOURCE_WALLET_ID</th>
                  <th>Label</th>
                  <th>Purpose</th>
                  <th>Address (fund this)</th>
                </tr>
              </thead>
              <tbody>
                {overview.setupWallets.map((w) => (
                  <tr key={w.id}>
                    <td className="mono">{w.id}</td>
                    <td>{w.label}</td>
                    <td>{w.purpose === "transfer" ? "transfer ✓" : w.purpose}</td>
                    <td className="mono">{w.address}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="muted" style={{ fontSize: 13 }}>Copy the id of a <em>transfer</em> wallet into SDP_SOURCE_WALLET_ID and restart the server.</p>
        </div>
      )}
      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Enable it (about 10 minutes, devnet sandbox)</h2>
        <ol className="steps">
          <li>
            Sign in to the sandbox dashboard at <a href="https://platform-devnet.solana.com">platform-devnet.solana.com</a> and create an
            organization (it comes with a devnet <em>Default Sandbox Project</em>).
          </li>
          <li>
            <strong>Initialise the custody provider:</strong> Wallets → Create wallet → provider <em>Privy</em> → “SDP&apos;s Privy account”
            → give it a label → Create. The first wallet in a provider account is your <em>transfer wallet</em>. Copy its id (
            <code>cwlt_…</code>) and address.
          </li>
          <li>
            <strong>Fund it on devnet:</strong> send devnet USDC to the wallet address from{" "}
            <a href="https://faucet.circle.com">faucet.circle.com</a> (Solana Devnet). SDP sponsors network fees and new token-account rent
            for Privy wallets, so it only needs the tokens it sends.
          </li>
          <li>
            <strong>Create an API key</strong> (API keys → Create new API key) with <code>transfer_batches.execute</code>,{" "}
            <code>transfers.execute</code>, <code>counterparties.execute</code> (includes read), <code>counterparties.manage</code> and{" "}
            <code>wallets.read</code>. Under Access, select your transfer wallet (or All wallets).
          </li>
          <li>
            Put these in <code>.env.local</code> and restart <code>npm run dev</code>:
            <pre className="mono">{`SDP_API_KEY=sf_...
SDP_SOURCE_WALLET_ID=cwlt_...
# optional
SDP_API_BASE_URL=https://sdp-api-devnet.solana.com
SDP_TOKEN=USDC`}</pre>
          </li>
        </ol>
        <p className="muted">
          Docs: <a href="https://platform.solana.com/docs/payments/send-payouts">Send payouts</a> ·{" "}
          <a href="https://platform.solana.com/docs/developing-with-sdp/idempotency">Idempotency</a> ·{" "}
          <a href="https://platform.solana.com/docs/guides/setup-wallets">Set up wallets</a>
        </p>
      </div>
    </>
  );
}
