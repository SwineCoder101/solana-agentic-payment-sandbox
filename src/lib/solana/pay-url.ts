import { getAddressDecoder, type Address } from "@solana/kit";
import { formatBaseUnits } from "../amount";

// Solana Pay *transfer request* URLs, per the spec:
// https://github.com/solana-foundation/pay/blob/main/typescript/packages/solana-pay/spec/SPEC.md
// We build the URL ourselves so the amount comes from exact base units rather than a JS float.

export function newReference(): Address {
  // A reference is any 32 random bytes encoded as base58. It never needs to be an on-chain account.
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return getAddressDecoder().decode(bytes);
}

export function encodeTransferRequestUrl(fields: {
  recipient: string;
  amountBaseUnits: bigint;
  decimals: number;
  splToken: string;
  reference: string;
  label?: string;
  message?: string;
}): string {
  const params = new URLSearchParams();
  params.set("amount", formatBaseUnits(fields.amountBaseUnits, fields.decimals));
  params.set("spl-token", fields.splToken);
  params.append("reference", fields.reference);
  if (fields.label) params.set("label", fields.label);
  if (fields.message) params.set("message", fields.message);
  // URLSearchParams encodes spaces as "+", but the spec asks for encodeURIComponent-style "%20".
  return `solana:${fields.recipient}?${params.toString().replace(/\+/g, "%20")}`;
}
