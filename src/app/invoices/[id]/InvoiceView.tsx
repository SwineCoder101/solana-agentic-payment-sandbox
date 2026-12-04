"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { api, ApiError, shortSig } from "@/components/api";
import { WalletPay } from "@/components/WalletPay";
import { explorerAddressUrl, explorerTxUrl } from "@/lib/constants";
import type { InvoiceDto } from "@/lib/invoices/repo";

type Detail = {
  invoice: InvoiceDto;
  payUrl: string;
  commitment: string;
  checks: { signature: string; outcome: string; reason: string; checkedAt: string }[];
};
type ReconcileResult = { status: "paid" | "pending"; message?: string; signature?: string };

const POLL_MS = 10_000; // modest polling while the page is open and the invoice is pending

export default function InvoiceView() {
  const { id } = useParams<{ id: string }>();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "notice" | "success"; text: string } | null>(null);
  const [autoPoll, setAutoPoll] = useState(true);
  const hint = useRef<string | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      const data = await api<Detail>(`/api/invoices/${id}`);
      setDetail(data);
      return data;
    } catch (e) {
      setMessage({ kind: "error", text: (e as Error).message });
      return null;
    }
  }, [id]);

  const check = useCallback(
    async (quiet = false) => {
      setChecking(true);
      try {
        const { result } = await api<{ result: ReconcileResult }>(`/api/invoices/${id}/reconcile`, {
          body: { signature: hint.current },
        });
        if (result.status === "paid") setMessage({ kind: "success", text: "Payment verified on devnet. Invoice is paid." });
        else if (!quiet) setMessage({ kind: "notice", text: result.message ?? "Still pending." });
      } catch (e) {
        const err = e as ApiError;
        if (!(quiet && err.status === 429)) {
          setMessage({ kind: err.retryable ? "notice" : "error", text: `${err.message}${err.retryable ? " (retryable)" : ""}` });
        }
      } finally {
        setChecking(false);
        await load();
      }
    },
    [id, load],
  );

  useEffect(() => {
    api<Detail>(`/api/invoices/${id}`)
      .then(async (d) => {
        setDetail(d);
        setQr(await QRCode.toDataURL(d.payUrl, { margin: 1, width: 216 }));
      })
      .catch((e: Error) => setMessage({ kind: "error", text: e.message }));
  }, [id]);

  const pending = detail?.invoice.status === "pending";
  useEffect(() => {
    if (!pending || !autoPoll) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void check(true);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [pending, autoPoll, check]);

  if (!detail) {
    return <p className="muted">{message?.text ?? "Loading invoice…"}</p>;
  }
  const { invoice } = detail;

  return (
    <>
      <p>
        <Link href="/">← All invoices</Link>
      </p>
      <h1 className="row">
        {invoice.description} <span className={`badge ${invoice.status}`}>{invoice.status}</span>{" "}
        <span className="badge devnet">devnet</span>
      </h1>

      {message && <p className={message.kind}>{message.text}</p>}

      <div className="grid2">
        <div className="panel">
          <dl className="kv">
            <dt>Invoice</dt>
            <dd className="mono">{invoice.id}</dd>
            <dt>Amount</dt>
            <dd>
              <strong>{invoice.amount} USDC</strong> <span className="muted">({invoice.amountBaseUnits} base units)</span>
            </dd>
            <dt>Recipient</dt>
            <dd className="mono">
              <a href={explorerAddressUrl(invoice.recipient)} target="_blank" rel="noreferrer">
                {invoice.recipient}
              </a>
            </dd>
            <dt>Token</dt>
            <dd className="mono">devnet USDC · {invoice.mint}</dd>
            <dt>Reference</dt>
            <dd className="mono">{invoice.reference}</dd>
            <dt>Commitment</dt>
            <dd>{detail.commitment}</dd>
          </dl>
        </div>
        <div className="panel" style={{ textAlign: "center" }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- local data: URI, nothing to optimise */}
          {qr ? <img className="qr" src={qr} alt="Solana Pay QR code" /> : <div className="qr" />}
          <p className="muted" style={{ fontSize: 13 }}>
            Scan with a mobile wallet set to <strong>devnet</strong>.
          </p>
          <details>
            <summary className="muted">Solana Pay link</summary>
            <p className="mono" style={{ textAlign: "left" }}>
              <a href={detail.payUrl}>{detail.payUrl}</a>
            </p>
          </details>
        </div>
      </div>

      {invoice.settlement ? (
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Settlement (verified)</h2>
          <dl className="kv">
            <dt>Signature</dt>
            <dd className="mono">
              <a href={invoice.settlement.explorerUrl} target="_blank" rel="noreferrer">
                {invoice.settlement.signature}
              </a>
            </dd>
            <dt>Payer</dt>
            <dd className="mono">{invoice.settlement.payer}</dd>
            <dt>Slot</dt>
            <dd>{invoice.settlement.slot}</dd>
            <dt>Verified at</dt>
            <dd>
              {invoice.settlement.verifiedAt} ({invoice.settlement.commitment})
            </dd>
          </dl>
          <p>
            <a href={invoice.settlement.explorerUrl} target="_blank" rel="noreferrer">
              Open in Solana Explorer (devnet) ↗
            </a>
          </p>
        </div>
      ) : (
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Pay</h2>
          <WalletPay
            invoiceId={invoice.id}
            onSubmitted={(signature) => {
              hint.current = signature;
              setMessage({ kind: "notice", text: `Sent ${shortSig(signature)}. Waiting for ${detail.commitment} confirmation…` });
              // A few spaced-out checks; verification happens on the server.
              [2500, 7000, 15000].forEach((ms) => setTimeout(() => void check(true), ms));
            }}
          />
          <hr style={{ borderColor: "var(--border)", margin: "16px 0" }} />
          <div className="row">
            <button onClick={() => void check()} disabled={checking}>
              {checking ? "Checking…" : "Check payment"}
            </button>
            <label className="row" style={{ margin: 0 }}>
              <input type="checkbox" style={{ width: "auto" }} checked={autoPoll} onChange={(e) => setAutoPoll(e.target.checked)} />
              auto-check every {POLL_MS / 1000}s while this tab is visible
            </label>
          </div>
        </div>
      )}

      {detail.checks.length > 0 && (
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Candidate transactions that did not settle</h2>
          <p className="muted" style={{ fontSize: 13 }}>
            These transactions referenced this invoice (or were offered as hints) but failed verification. Useful when debugging.
          </p>
          <table>
            <thead>
              <tr>
                <th>Signature</th>
                <th>Outcome</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {detail.checks.map((c) => (
                <tr key={c.signature}>
                  <td className="mono">
                    <a href={explorerTxUrl(c.signature)} target="_blank" rel="noreferrer">
                      {shortSig(c.signature)}
                    </a>
                  </td>
                  <td>
                    <span className={`badge ${c.outcome === "waiting" ? "pending" : "rejected"}`}>{c.outcome}</span>
                  </td>
                  <td>{c.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
