import "server-only";
import { isAddress } from "@solana/kit";
import { parseDecimalToBaseUnits } from "./amount";
import { USDC_DECIMALS } from "./constants";

// Server-only configuration. Values come from .env.local (see .env.example).
// Nothing here is exposed to the browser unless a route handler returns it explicitly.

export type Commitment = "confirmed" | "finalized";

function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

export function getCoreConfig() {
  const commitment = (env("PAYMENT_COMMITMENT") ?? "confirmed") as Commitment;
  if (commitment !== "confirmed" && commitment !== "finalized") {
    throw new Error(`PAYMENT_COMMITMENT must be "confirmed" or "finalized", got "${commitment}".`);
  }
  const rpcUrl = env("SOLANA_RPC_URL") ?? "https://api.devnet.solana.com";
  if (/mainnet/i.test(rpcUrl)) {
    throw new Error("SOLANA_RPC_URL looks like a mainnet endpoint. This starter only runs on devnet.");
  }
  return {
    rpcUrl,
    commitment,
    databasePath: env("DATABASE_PATH") ?? "./data/ledger.sqlite",
    /** Optional: pre-fills the recipient field on the create-invoice form. */
    defaultRecipient: env("DEFAULT_INVOICE_RECIPIENT"),
  };
}

// ---------------------------------------------------------------- SDP payouts

export type SdpConfig =
  | { enabled: true; apiKey: string; baseUrl: string; sourceWalletId: string; token: string }
  | { enabled: false; missing: string[]; baseUrl: string; apiKey?: string };

export function getSdpConfig(): SdpConfig {
  const baseUrl = env("SDP_API_BASE_URL") ?? "https://sdp-api-devnet.solana.com";
  const apiKey = env("SDP_API_KEY");
  const sourceWalletId = env("SDP_SOURCE_WALLET_ID");
  const missing: string[] = [];
  if (!apiKey) missing.push("SDP_API_KEY");
  if (!sourceWalletId) missing.push("SDP_SOURCE_WALLET_ID");
  if (!/sdp-api-devnet\./.test(baseUrl)) {
    missing.push("SDP_API_BASE_URL must point at the devnet sandbox (https://sdp-api-devnet.solana.com)");
  }
  if (missing.length || !apiKey || !sourceWalletId) return { enabled: false, missing, baseUrl, apiKey };
  return { enabled: true, apiKey, baseUrl, sourceWalletId, token: env("SDP_TOKEN") ?? "USDC" };
}

// ---------------------------------------------------------------- x402 agent

export type X402Config = {
  facilitatorUrl: string;
  payTo?: string;
  priceBaseUnits: bigint;
  appBaseUrl: string;
  payerKeypairPath?: string;
  payerSecretKey?: string;
  defaultCapBaseUnits: bigint;
  missing: string[];
};

export function getX402Config(): X402Config {
  const missing: string[] = [];
  const payTo = env("X402_PAY_TO");
  if (!payTo) missing.push("X402_PAY_TO");
  else if (!isAddress(payTo)) missing.push("X402_PAY_TO (not a valid Solana address)");
  const payerKeypairPath = env("X402_PAYER_KEYPAIR_PATH");
  const payerSecretKey = env("X402_PAYER_SECRET_KEY");
  if (!payerKeypairPath && !payerSecretKey) missing.push("X402_PAYER_KEYPAIR_PATH or X402_PAYER_SECRET_KEY");
  return {
    facilitatorUrl: env("X402_FACILITATOR_URL") ?? "https://x402.org/facilitator",
    payTo,
    priceBaseUnits: parseDecimalToBaseUnits(env("X402_PRICE_USDC") ?? "0.01", USDC_DECIMALS),
    appBaseUrl: (env("APP_BASE_URL") ?? `http://localhost:${env("PORT") ?? "3000"}`).replace(/\/$/, ""),
    payerKeypairPath,
    payerSecretKey,
    defaultCapBaseUnits: parseDecimalToBaseUnits(env("AGENT_DEFAULT_CAP_USDC") ?? "0.02", USDC_DECIMALS),
    missing,
  };
}
