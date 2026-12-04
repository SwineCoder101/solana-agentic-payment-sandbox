import { connection } from "next/server";
import { isAddress } from "@solana/kit";
import { jsonError, readJson } from "@/lib/http";
import { getSdp, payoutErrorResponse, sdpDisabledResponse } from "@/lib/payouts/server";
import type { SdpCounterpartyAccount } from "@/lib/payouts/sdp-client";

// GET: source wallet info + saved counterparty accounts (for the recipient pickers).
export async function GET() {
  await connection();
  const { config, client } = getSdp();
  if (!config.enabled || !client) return sdpDisabledResponse(config.enabled ? [] : config.missing);
  try {
    const { wallets } = await client.listWallets();
    const wallet = wallets.find((w) => w.id === config.sourceWalletId) ?? null;
    // A common mix-up: pasting the custody provider's wallet id (privy_...) instead of SDP's id (cwlt_...).
    const providerMatch = wallet ? null : wallets.find((w) => w.walletId === config.sourceWalletId || w.publicKey === config.sourceWalletId);
    let balances: { token?: string; mint?: string; uiAmount?: string }[] = [];
    let balanceError: string | null = null;
    if (wallet) {
      try {
        // Note: this route takes the PROVIDER wallet id (`walletId`, e.g. privy_...), not SDP's `id` (cwlt_...).
        balances = (await client.getWalletBalances(wallet.walletId ?? wallet.id)).walletBalances.balances;
      } catch (error) {
        balanceError = (error as Error).message;
      }
    }
    const { counterparties } = await client.listCounterparties();
    const accounts: (SdpCounterpartyAccount & { counterpartyName: string })[] = [];
    for (const cp of counterparties.slice(0, 25)) {
      const res = await client.listCounterpartyAccounts(cp.id);
      for (const a of res.accounts) if (a.status !== "archived") accounts.push({ ...a, counterpartyName: cp.displayName });
    }
    return Response.json({
      wallet: wallet ? { id: wallet.id, address: wallet.publicKey, label: wallet.label, purpose: wallet.purpose, balances, balanceError } : null,
      walletError: wallet
        ? wallet.purpose && wallet.purpose !== "transfer"
          ? `Wallet ${wallet.id} has purpose "${wallet.purpose}"; only transfer wallets can send payouts.`
          : null
        : providerMatch
          ? `SDP_SOURCE_WALLET_ID is the provider id/address of a wallet. Use SDP's wallet id instead: SDP_SOURCE_WALLET_ID=${providerMatch.id}`
          : `SDP_SOURCE_WALLET_ID ${config.sourceWalletId} was not found among this key's wallets (${wallets.map((w) => w.id).join(", ") || "none"}).`,
      accounts,
    });
  } catch (error) {
    return payoutErrorResponse(error);
  }
}

// POST { displayName, address }: setup helper that saves a counterparty + crypto_wallet account.
// Needs counterparties.manage and counterparties.execute on the API key.
export async function POST(request: Request) {
  const { config, client } = getSdp();
  if (!config.enabled || !client) return sdpDisabledResponse(config.enabled ? [] : config.missing);
  const body = await readJson(request);
  const displayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
  const address = typeof body.address === "string" ? body.address.trim() : "";
  if (!displayName) return jsonError(400, "VALIDATION_ERROR", "displayName is required.");
  if (!isAddress(address)) return jsonError(400, "VALIDATION_ERROR", "address must be a Solana wallet address.");
  try {
    const key = `cp:${address}`;
    const { counterparty } = await client.createCounterparty({ displayName, entityType: "individual" }, key);
    const { account } = await client.createCounterpartyAccount(counterparty.id, address, `${displayName} wallet`, `${key}:acct`);
    return Response.json({ account }, { status: 201 });
  } catch (error) {
    return payoutErrorResponse(error);
  }
}
