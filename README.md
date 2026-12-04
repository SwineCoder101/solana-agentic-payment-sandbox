# Solana Payments Starter (devnet)

A full-stack TypeScript starter for the **Payments & Money Movement on Solana** hackathon track.

| Demo | Route | Needs |
|---|---|---|
| **Invoice payment + reconciliation** (main) | `/` and `/invoices/:id` | Nothing beyond `npm install`. A devnet wallet with test USDC to actually pay. |
| SDP payouts (optional) | `/payouts` | A Solana Developer Platform sandbox API key + funded transfer wallet |
| x402 agent payments (optional) | `/agent` | A disposable devnet keypair with test USDC |

Everything runs on **Solana devnet**. Devnet tokens have no value. No paid RPC, LLM key, SDP key or deployment is needed for the main demo.

Stack: Next.js 16 (App Router, Node route handlers), TypeScript strict, [`@solana/kit`](https://github.com/anza-xyz/kit) 8, `@solana-program/token`, Wallet Standard (`@wallet-standard/react` + `@solana/react`), Node's built-in `node:sqlite`, Vitest, `@x402/*` 2.33.

---

## Quick start

Requires **Node.js ≥ 22.13** (Node 24 LTS recommended; `.nvmrc` provided). `node:sqlite` is built into these versions. Node prints one harmless `ExperimentalWarning: SQLite` line.

```bash
nvm use            # or install Node 24
npm install
cp .env.example .env.local     # optional: defaults already work for the invoice demo
npm run dev                    # http://localhost:3000
```

Other commands:

```bash
npm run lint         # ESLint (next core-web-vitals + typescript)
npm run typecheck    # tsc --noEmit (strict)
npm test             # Vitest unit tests (mocked RPC/SDP/facilitator, no network)
npm run build && npm start   # production build
npm run wallet:create -- <name>            # disposable devnet keypair in .keys/<name>.json (gitignored)
npm run pay:invoice -- <invoiceId> [keypair]  # pay an invoice from the CLI (same server path as the wallet)
```

## Get devnet funds

| What | Where |
|---|---|
| Devnet SOL (fees) | https://faucet.solana.com (choose *devnet*) or `solana airdrop 1 <ADDRESS> -u devnet` |
| Devnet USDC | https://faucet.circle.com (choose **Solana Devnet**) |

Devnet USDC mint (from [Circle's docs](https://developers.circle.com/stablecoins/usdc-contract-addresses)): `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (classic SPL Token program, 6 decimals).

## Put your wallet and Explorer on devnet

- **Explorer**: every link this app generates already has `?cluster=devnet`. If you navigate manually, use the cluster selector (top right of https://explorer.solana.com) → *Devnet*.
- **Browser wallet**: switch the wallet's Solana network to **Devnet**. In Phantom it's under Settings → Developer Settings → *Testnet Mode* (then pick Solana Devnet). In Solflare and Backpack, look for the network / RPC setting. Menu names change between wallet versions, so check your wallet's help if you can't find it.
- The in-browser *Pay with wallet* button asks the wallet only to **sign**; the server sends the signed transaction to **devnet** itself. Even so, set the wallet to devnet so it shows your devnet USDC balance and a sensible preview.
- Mobile wallets scanning the QR code send the transaction themselves, so they **must** be on devnet.

---

## 1. Main demo: invoice payment and reconciliation

### Judge walkthrough (about 3 minutes)

1. `npm install && npm run dev`, open http://localhost:3000.
2. Fund a browser wallet on devnet (SOL + USDC, links above) and switch it to devnet.
3. **New invoice**: description, your *merchant* address as recipient (any devnet address; it may be a second wallet account), amount e.g. `1.25`. Click *Create invoice*.
4. On the invoice page you see the amount, recipient, devnet USDC mint, the unique **reference**, the Solana Pay **QR code/link** and a **devnet** label.
5. Click **Connect \<your wallet\>**, then **Pay with wallet (devnet)** and approve.
6. Within a few seconds the server verifies the transaction and the invoice flips to **paid**. (Or press **Check payment**.)
7. The settlement panel shows the verified **signature** with a link to **Solana Explorer (devnet)**. The **Ledger** on the home page shows the status and signature.

No browser wallet? Run `npm run wallet:create -- payer`, fund that address with the faucets, then `npm run pay:invoice -- <invoiceId> .keys/payer.json`. That uses the same server build→sign→submit→reconcile path; only the signing step is local.

### How it works

```
Browser                         Next.js server (Node)                          Solana devnet
create form ── POST /api/invoices ──► amount → integer base units (exact decimal parse)
                                     random 32-byte reference, insert into SQLite
QR / link  ◄── GET /api/invoices/:id  solana:<recipient>?amount=…&spl-token=<USDC>&reference=<ref>
wallet pay ── POST …/transaction ──►  preflight (SOL? USDC account? balance?) and build an unsigned v0 tx:
                                     [create recipient ATA (idempotent), TransferChecked(+reference key)]
wallet signs (solana:signTransaction)
           ── POST …/submit ───────►  relay only if the tx references this invoice ──────► sendTransaction
           ── POST …/reconcile {signature: hint}
                                     getSignaturesForAddress(reference) + the hint  ◄──── candidates
                                     getTransaction(sig, commitment) and verify    ◄──── tx + meta
                                     settle in one SQLite tx (UNIQUE signature, UNIQUE invoice)
```

**Verification** (`src/lib/solana/verify.ts`) follows the [Solana Pay spec](https://github.com/solana-foundation/pay/blob/main/typescript/packages/solana-pay/spec/SPEC.md) and is stricter for invoicing. A candidate settles an invoice only if **all** of these hold:

- it was fetched at the required **commitment** (`PAYMENT_COMMITMENT`, default `confirmed`) and `meta.err` is null;
- the **last instruction** is an SPL Token `TransferChecked`/`Transfer` (classic Token program);
- its destination is the **recipient's associated token account** for the devnet USDC **mint**, and `TransferChecked` declares that mint and 6 decimals;
- its trailing read-only accounts are exactly `[invoice reference]`;
- the instruction amount equals the invoice amount **exactly**, and the recipient token balance (owner + mint checked) changed by exactly that amount. Over- and under-payments are rejected.

**Safety properties**
- Amounts are integer base units (`bigint`, stored as TEXT). Decimal input is parsed exactly; no floats anywhere.
- A client-provided signature is only a **lookup hint**. It goes through the same verification, and its reference must match.
- **Replay protection**: `settlements.signature` and `settlements.invoice_id` are both `UNIQUE`. One transaction can settle at most one invoice; an invoice settles at most once. The tests cover concurrent reconciliation.
- **Idempotent** reconciliation: a paid invoice returns its settlement without touching RPC.
- **RPC down** → HTTP 503 `RPC_UNAVAILABLE` with `retryable: true`; the invoice stays pending.
- **Rejected candidates** are stored with a reason (e.g. *"Transfer amount is 1000000 base units, expected exactly 1500000"*) and shown on the invoice page for debugging.
- Customer data (description) stays in the local DB. The only on-chain identifier is the random reference. No memo is used; if you add one, keep it an opaque id.
- Polling is modest: reconcile is throttled server-side to one RPC check per invoice every 2.5 s, the page auto-checks every 10 s only while visible (toggleable), and a few spaced checks run after submitting.

### Which wallet was verified

Verified live on devnet: (1) the CLI keypair payer (`npm run pay:invoice`), and (2) the real browser UI with a Wallet Standard **test wallet** in headless Chromium (connect → `solana:signTransaction` → relay → reconcile). A commercial extension wallet (Phantom/Solflare/Backpack) has **not** been driven yet; see *Verification status*. Any wallet that implements the Wallet Standard `solana:signTransaction` feature should work.

---

## 2. Optional: SDP payouts (`/payouts`)

Uses the [Solana Developer Platform](https://platform.solana.com/docs) **sandbox** (devnet) REST API. The page is disabled, and shows setup steps, until `SDP_API_KEY` and `SDP_SOURCE_WALLET_ID` are set. The API key is only read on the server.

### Setup

1. Sign in at https://platform-devnet.solana.com and create an organization (it includes a devnet *Default Sandbox Project*).
2. **Initialise the custody provider**: *Wallets → Create wallet* → provider **Privy** → *SDP's Privy account* → label → *Create wallet*. The first wallet in a provider account is your **transfer wallet**. ([Set up wallets](https://platform.solana.com/docs/guides/setup-wallets))
   - You need SDP's wallet **`id` (`cwlt_…`)**, *not* the Privy provider id (`privy_…`). Easiest route: set only `SDP_API_KEY`, restart, and open `/payouts`. The page lists every wallet your key can see, with its `cwlt_` id, purpose and address. If you paste the `privy_…` id by mistake, the page tells you the matching `cwlt_` id.
3. **Fund it**: send devnet USDC from https://faucet.circle.com to the wallet address. SDP sponsors network fees and new token-account rent for Privy wallets, so only the tokens being sent are needed.
4. **API key**: *API keys → Create new API key* with permissions `transfer_batches.execute`, `transfers.execute`, `counterparties.manage`, `counterparties.execute` and `wallets.read`. Under *Access*, choose your transfer wallet (or All wallets). ([Manage API keys](https://platform.solana.com/docs/developing-with-sdp/manage-api-keys))
5. Set `SDP_API_KEY` and `SDP_SOURCE_WALLET_ID` in `.env.local`, then restart.
6. Save recipients as **counterparty accounts**, either in the dashboard or with the *"Save a wallet address as a counterparty account"* helper on `/payouts` (`POST /v1/counterparties` + `POST /v1/counterparties/{id}/accounts`).

### Behaviour

- Two configurable recipient rows → **Preview payout** creates a *draft* run in SQLite (nothing is sent) → tick the confirmation box → **Send live devnet payout**. The server refuses to execute without `{ confirm: true }`.
- Saved counterparties → one [`POST /v1/payments/transfer-batches/execute`](https://platform.solana.com/docs/payments/send-payouts) call. SDP chunks a batch into several Solana transactions, so each recipient shows the signature of the chunk that paid it.
- Raw wallet addresses → one [`POST /v1/payments/transfers/execute`](https://platform.solana.com/docs/payments/send-basic-payment) **per recipient**. Each is independent, so one can succeed while another fails; the UI says so.
- **Idempotency**: every outbound call uses an `Idempotency-Key` that is generated once and stored with the run (`<run>:batch`, `<run>:item:<n>`), and the batch `externalId` is derived from the run id. If a call times out or returns 5xx, the part is marked `unknown` and **Retry submission** resends it with the *same* key, so SDP replays the original result rather than paying twice ([Idempotency](https://platform.solana.com/docs/developing-with-sdp/idempotency)). Parts SDP definitively rejected (4xx) are not resent. A DB lock stops double-clicks from submitting concurrently.
- **Refresh status** polls `GET /v1/payments/transfer-batches/{id}` and `GET /v1/payments/transfers/{id}`. There is never a simulated result: rows only show what SDP returned.
- Not implemented: SDP's `transfer-batches/{id}/retry` for failed batch recipients. Use the SDP dashboard for that.

---

## 3. Optional: x402 agent payments (`/agent`)

A deterministic scripted agent (no LLM) buys `GET /api/agent/report` using **x402 V2**, the `exact` scheme on Solana devnet (`solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`), devnet USDC and the public facilitator `https://x402.org/facilitator`. Packages: `@x402/next` (`withX402`), `@x402/core`, `@x402/svm`.

### Setup

```bash
npm run wallet:create -- agent-payer      # writes .keys/agent-payer.json and prints its address
# fund that address with devnet USDC (https://faucet.circle.com → Solana Devnet).
# SOL is not needed: the facilitator is the fee payer for the exact scheme.
```

In `.env.local`: `X402_PAY_TO=<a devnet address you control>`, `X402_PAYER_KEYPAIR_PATH=./.keys/agent-payer.json` (defaults: price `0.01` USDC, cap `0.02`).

### Behaviour

1. Before enabling, the server calls the facilitator's `GET /supported` and requires an entry with `x402Version: 2`, `scheme: "exact"` and the Solana devnet network. It also checks that the payer key loads and holds enough devnet USDC. Missing prerequisites are listed on the page.
2. **Run agent** (server-side, `POST /api/agent/run`, no request body):
   - unpaid `GET /api/agent/report` → **HTTP 402** with a `PAYMENT-REQUIRED` header (logged and decoded);
   - the runner refuses anything except the demo endpoint and the exact expected scheme, network, asset, `payTo` and amount;
   - inside the x402 client's `onBeforePaymentCreation` hook (before signing) it **reserves** the price against the cap with one atomic SQL `UPDATE … WHERE spent + reserved + price <= cap`;
   - it signs, retries with `PAYMENT-SIGNATURE`, and reads `PAYMENT-RESPONSE` for the **settlement signature** (Explorer link in the log).
3. With the default cap (0.02) and price (0.01), the third run is **denied before signing**.
4. Concurrency and retries: one run at a time (DB lock with expiry), atomic reservations, and a payment whose outcome is unknown (network error after sending) **stays reserved**, so retries can't exceed the cap. A definite rejection releases the reservation.
5. The cap is an **application control** stored in this server's database. It limits what this app will sign. It is not on-chain and does not restrict the keypair if used elsewhere.

`withX402` settles only after the handler succeeds (status < 400), so if the report fails to generate, the agent is not charged.

---

## Configuration

See [`.env.example`](.env.example). Variables are grouped by feature, and everything except the core block is optional. Secrets are read only in server code (`src/lib/config.ts` imports `server-only`). Nothing uses a `NEXT_PUBLIC_` prefix. `.env*`, `.keys/` and `data/` are gitignored.

## Project layout

```
src/lib/amount.ts              exact decimal <-> base units
src/lib/db.ts                  node:sqlite ledger + schema (UNIQUE constraints)
src/lib/solana/verify.ts       pure Solana Pay transfer verifier
src/lib/solana/transfer-tx.ts  builds the referenced TransferChecked transaction
src/lib/invoices/reconcile.ts  candidate discovery + settle-once logic
src/lib/payouts/*              SDP REST client + idempotent payout runs
src/lib/agent/*                x402 server/client wiring, budget ledger, scripted runner
src/app/api/**                 route handlers (Node runtime)
src/app/**/page.tsx            UI (client components)
scripts/*.mts                  wallet creation, CLI invoice payer
```

## Official documentation

- Solana Pay spec: https://github.com/solana-foundation/pay/blob/main/typescript/packages/solana-pay/spec/SPEC.md
- `@solana/kit`: https://github.com/anza-xyz/kit · Solana docs: https://solana.com/docs
- Wallet Standard: https://github.com/wallet-standard/wallet-standard · `@solana/react`: https://github.com/anza-xyz/kit/tree/main/packages/react
- Circle USDC addresses: https://developers.circle.com/stablecoins/usdc-contract-addresses · Faucet: https://faucet.circle.com
- Solana Developer Platform (SDP): https://platform.solana.com/docs · OpenAPI (devnet): https://sdp-api-devnet.solana.com/openapi.json
- x402: https://docs.x402.org · https://github.com/coinbase/x402 (V2 specs in `specs/`) · Facilitator capabilities: https://x402.org/facilitator/supported
- Next.js route handlers: https://nextjs.org/docs/app/api-reference/file-conventions/route

## Verification status

Run on 2026-12-03 (Node 24.13, Next 16.5.0, `@solana/kit` 8.6.0, `@x402/*` 2.33.0).

### Automated (mocked, no network): `npm run lint && npm run typecheck && npm test && npm run build`

All pass: ESLint clean, `tsc` strict clean, **52 Vitest tests**, production build OK.

- `src/lib/solana/verify.test.ts`: verifier against **real Kit-compiled v0 and v1 transactions**. Accepts an exact referenced transfer. Rejects: not found, failed tx, under/over-payment, balance-delta mismatch, wrong recipient, wrong mint, wrong decimals, wrong or missing reference, transfer not last.
- `src/lib/invoices/reconcile.test.ts`: discovery via reference, idempotent re-reconcile (no RPC once paid), rejection reasons stored, a hint signature for invoice A cannot settle invoice B, DB uniqueness blocks one signature settling two invoices, concurrent reconciles settle once, RPC failure leaves the invoice pending, malformed hints ignored.
- `src/lib/payouts/service.test.ts`: against a fake SDP that replays per `Idempotency-Key`. One batch for saved counterparties with per-recipient chunk signatures; retry after 5xx reuses the same key and pays once; raw transfers retry only the unknown one; 4xx-rejected parts are not resent; concurrent execute blocked; input validation.
- `src/lib/agent/runner.test.ts`: 402 → sign → paid; denial **before signing** once the cap is reached; refuses wrong payTo / amount / asset / network / resource; releases on definite rejection; keeps the reservation on unknown outcome; one run at a time; concurrent reservations never exceed the cap.
- `src/lib/amount.test.ts`: exact decimal parsing and formatting.

### Live on Solana devnet (real transactions)

| Flow | Result | Signature |
|---|---|---|
| Invoice paid via `npm run pay:invoice` (server build → local keypair sign → server submit → reconcile), 0.15 USDC | settled, `confirmed`; independently re-checked on-chain (TransferChecked 150000, reference key present) | [`3GfF1u32…G15qF1D`](https://explorer.solana.com/tx/3GfF1u32PKWQVGvpC1gHq46fWjZrTY4TEsx5jtPufKDMvdGeeXo65UMHUifjVaa1SvT6r1mWBZLPTnxwJG15qF1D?cluster=devnet) |
| Replay: same signature offered as hint to a second identical invoice | rejected: *"Transaction already settled invoice inv_5d33…"*; invoice stayed pending | (same as above) |
| Second invoice then paid normally | settled | [`2119dwsf…NS6D1g`](https://explorer.solana.com/tx/2119dwsfqUwsjmD3wQDm4aEhVSguhn23CBQbTj5oDEr3hCUdeZxbd4MoyxvqoUvniFeuKHQVZVMq7FfNYzNS6D1g?cluster=devnet) |
| **Browser wallet path**: real app UI in headless Chromium, a Wallet Standard test wallet (keypair-backed, registered via `wallet-standard:register-wallet`) → Connect → *Pay with wallet* → `solana:signTransaction` → server relay → auto-reconcile → ledger shows *paid* | settled, 0.05 USDC | [`3y8gdtnv…R6zQVVLQ`](https://explorer.solana.com/tx/3y8gdtnvBWNa5jxuQoUFeKXXnNgoVMAwXNjGpyc1m8PytKEhuZt5YDdWaFH8h6uj5YDTPugrGR5kY9qJR6zQVVLQ?cluster=devnet) |
| RPC unavailable (`SOLANA_RPC_URL` pointed at a dead port) | `POST /reconcile` → HTTP 503 `RPC_UNAVAILABLE`, `retryable: true`; invoice stays pending | n/a |
| x402: unpaid `GET /api/agent/report` | HTTP 402 with `PAYMENT-REQUIRED` (x402Version 2, `exact`, `solana:EtWT…`, USDC, amount 10000, facilitator `feePayer`) | n/a |
| x402 agent run 1 (cap 0.02) | 402 → signed → 200 report, settled 0.01 USDC | [`2BbhrRgc…bV19aj`](https://explorer.solana.com/tx/2BbhrRgcNrDf2qBJ7QvcGiW16Xs7mX73vfPZZq2RTfrohAtHqMLKu1SPfma11b12yrAA24sJaE2g2VcCs2bV19aj?cluster=devnet) |
| x402 agent run 2 | settled 0.01 USDC (fee paid by facilitator `CKPKJWNd…`, v1 transaction) | [`4WWDYv2B…J7CobMJ`](https://explorer.solana.com/tx/4WWDYv2BUCAJP4D2bywHnVjqumNfTu8y6rEiFys4HfS9Du1ca4WX5zEahXGEJCvAeR11wWkvCKhwfV4CJB7CobMJ?cluster=devnet) |
| x402 agent run 3 | **denied before signing**: *"spending cap would be exceeded (cap 0.02, spent 0.02 …)"*; no paid request sent | n/a |
| SDP: execute without `confirm` | HTTP 400 `CONFIRMATION_REQUIRED` | n/a |
| SDP payout: saved counterparty via `transfer-batches/execute` (0.10 USDC) | batch `xbatch_0595…`, recipient `confirmed` | [`2KMWh3HU…L816ec`](https://explorer.solana.com/tx/2KMWh3HUwAFHCsAjznCTxAihBYxGeksoFS1m3BzjdgsYwxb1DEzQ5LoV8Rg3C1YB4UHKMHL4EQVbXUGgFKL816ec?cluster=devnet) |
| SDP payout: raw address via `transfers/execute` (0.10 USDC), same run | `finalized` | [`3YjPSYVT…dcGKfH8tc`](https://explorer.solana.com/tx/3YjPSYVTiPeRx4hzQDaFTs64m9FyZkUh9Xapx2njWxDpjHH8gVEQxnxLtfRHAxRFZvHijEdmnpV3LdodcGKfH8tc?cluster=devnet) |
| SDP: execute the completed run again | no new SDP calls; same signatures | n/a |

### Known issues

- `npm audit` reports 5 high-severity advisories, all transitive through `@x402/next@2.33.0` → `@x402/extensions` → `viem` → `ws` (memory-exhaustion DoS). This app does not use those EVM/extension code paths. npm's suggested fix is a *downgrade* to `@x402/next@2.2.0`, so it was not applied. Upgrade `@x402/*` when a patched release ships.
- `data/ledger.sqlite` is a local demo database. Delete it to start fresh.

### Not verified live

- **A real browser-extension wallet (Phantom / Solflare / Backpack) was not driven in this run.** The browser path was verified with a Wallet Standard test wallet in headless Chromium, which exercises the same app code (`useWallets`, `useConnect`, `useSignTransaction`). Extensions implement the same `solana:signTransaction` feature, but a quick manual check with your wallet is still worthwhile. If it works, record the wallet name and version here.
- Mobile-wallet QR scanning (the QR encodes a spec-conformant transfer request URL).
- `PAYMENT_COMMITMENT=finalized` (covered by the same code path; only the commitment parameter changes).
- SDP: the retry-with-same-key path against the live API (covered by mocked tests), and batches large enough to split into several chunk transactions (a 1-recipient batch produced one chunk).
