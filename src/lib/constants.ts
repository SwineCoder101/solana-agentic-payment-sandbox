// Values that are safe to import from both server and client code.
// Nothing secret belongs in this file.

/** Circle's official devnet USDC mint. Source: https://developers.circle.com/stablecoins/usdc-contract-addresses */
export const DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
export const USDC_DECIMALS = 6;

/** Wallet Standard chain id used when asking a browser wallet to sign. */
export const DEVNET_WALLET_CHAIN = "solana:devnet" as const;
/** Devnet genesis hash; the CAIP-2 id below is its first 32 characters. */
export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
/** CAIP-2 network id for Solana devnet (used by x402 V2). */
export const DEVNET_CAIP2 = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" as const;

export const CLUSTER_LABEL = "devnet";

export function explorerTxUrl(signature: string): string {
  return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
}

export function explorerAddressUrl(address: string): string {
  return `https://explorer.solana.com/address/${address}?cluster=devnet`;
}
