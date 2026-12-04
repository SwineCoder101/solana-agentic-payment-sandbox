"use client";

import { useState } from "react";
import { useWallets, useConnect, type UiWallet, type UiWalletAccount } from "@wallet-standard/react";
import { useSignTransaction } from "@solana/react";
import { getBase64Decoder, getBase64Encoder } from "@solana/kit";
import { api } from "./api";
import { DEVNET_WALLET_CHAIN } from "@/lib/constants";

// Browser-wallet payment through the Wallet Standard (Phantom, Solflare, Backpack, ... any
// wallet that registers `solana:signTransaction`).
//
// Flow: server builds the unsigned devnet transaction -> wallet signs it -> server relays it to
// devnet -> the returned signature is passed to /reconcile as a lookup hint.
// We ask the wallet only to SIGN (not send) so the transaction always goes to devnet through
// our RPC, even if the wallet itself is set to mainnet.

const SIGN_FEATURE = "solana:signTransaction";

export function WalletPay({ invoiceId, onSubmitted }: { invoiceId: string; onSubmitted: (signature: string) => void }) {
  const wallets = useWallets().filter((w) => w.features.includes(SIGN_FEATURE));
  const [selected, setSelected] = useState<{ wallet: UiWallet; account: UiWalletAccount } | null>(null);

  if (selected) {
    return (
      <PayWithAccount
        invoiceId={invoiceId}
        wallet={selected.wallet}
        account={selected.account}
        onSubmitted={onSubmitted}
        onDisconnect={() => setSelected(null)}
      />
    );
  }
  if (wallets.length === 0) {
    return (
      <p className="notice">
        No Solana browser wallet detected. Install one that supports the Wallet Standard (e.g. Phantom or Solflare), then reload.
        Or scan the QR code with a mobile wallet, or use <code>npm run pay:invoice</code>.
      </p>
    );
  }
  return (
    <div className="row">
      {wallets.map((wallet) => (
        <ConnectButton key={wallet.name} wallet={wallet} onConnected={(account) => setSelected({ wallet, account })} />
      ))}
    </div>
  );
}

function ConnectButton({ wallet, onConnected }: { wallet: UiWallet; onConnected: (a: UiWalletAccount) => void }) {
  const [isConnecting, connect] = useConnect(wallet);
  const [error, setError] = useState<string | null>(null);
  return (
    <span>
      <button
        className="secondary"
        disabled={isConnecting}
        onClick={async () => {
          setError(null);
          try {
            const accounts = await connect();
            const account = accounts[0] ?? wallet.accounts[0];
            if (!account) throw new Error("Wallet returned no accounts.");
            onConnected(account);
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- wallet icons are data: URIs */}
        {wallet.icon && <img src={wallet.icon} alt="" width={16} height={16} style={{ verticalAlign: "middle", marginRight: 6 }} />}
        Connect {wallet.name}
      </button>
      {error && <span className="error">{error}</span>}
    </span>
  );
}

function PayWithAccount({
  invoiceId,
  wallet,
  account,
  onSubmitted,
  onDisconnect,
}: {
  invoiceId: string;
  wallet: UiWallet;
  account: UiWalletAccount;
  onSubmitted: (signature: string) => void;
  onDisconnect: () => void;
}) {
  const signTransaction = useSignTransaction(account, DEVNET_WALLET_CHAIN);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const supportsDevnet = account.chains.includes(DEVNET_WALLET_CHAIN);

  async function pay() {
    setError(null);
    try {
      setBusy("Building devnet transaction…");
      const { transaction } = await api<{ transaction: string }>(`/api/invoices/${invoiceId}/transaction`, {
        body: { account: account.address },
      });
      setBusy(`Approve the transaction in ${wallet.name}…`);
      const { signedTransaction } = await signTransaction({
        transaction: new Uint8Array(getBase64Encoder().encode(transaction)),
      });
      setBusy("Sending to devnet…");
      const { signature } = await api<{ signature: string }>(`/api/invoices/${invoiceId}/submit`, {
        body: { transaction: getBase64Decoder().decode(signedTransaction) },
      });
      onSubmitted(signature);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <p className="muted" style={{ margin: "4px 0" }}>
        Connected: {wallet.name} · <span className="mono">{account.address}</span>{" "}
        <button className="secondary" onClick={onDisconnect} style={{ padding: "2px 8px" }}>
          change
        </button>
      </p>
      {!supportsDevnet && (
        <p className="notice">This wallet account does not advertise {DEVNET_WALLET_CHAIN}; signing may fail.</p>
      )}
      <button onClick={pay} disabled={busy !== null}>
        {busy ?? "Pay with wallet (devnet)"}
      </button>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
