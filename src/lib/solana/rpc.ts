import "server-only";
import { TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda } from "@solana-program/token";
import { MAX_SUPPORTED_TRANSACTION_VERSION, createSolanaRpc, signature as toSignature, type Address } from "@solana/kit";
import { getCoreConfig, type Commitment } from "../config";
import type { RpcTransactionResponse } from "./verify";

export class RpcUnavailableError extends Error {
  name = "RpcUnavailableError";
}

declare global {
  var __solanaRpc: ReturnType<typeof createSolanaRpc> | undefined;
}

export function getRpc() {
  globalThis.__solanaRpc ??= createSolanaRpc(getCoreConfig().rpcUrl);
  return globalThis.__solanaRpc;
}

/** Wrap RPC calls so network/HTTP failures surface as one retryable error type. */
export async function rpcCall<T>(label: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new RpcUnavailableError(`Solana RPC request "${label}" failed: ${message}`);
  }
}

export type SignatureCandidate = { signature: string; err: unknown };

export function createPaymentRpc(commitment: Commitment) {
  const rpc = getRpc();
  return {
    async fetchSignatures(reference: Address): Promise<SignatureCandidate[]> {
      const rows = await rpcCall("getSignaturesForAddress", () =>
        rpc.getSignaturesForAddress(reference, { commitment, limit: 20 }).send(),
      );
      return rows.map((r) => ({ signature: r.signature, err: r.err }));
    },
    async fetchTransaction(sig: string): Promise<RpcTransactionResponse | null> {
      const tx = await rpcCall("getTransaction", () =>
        rpc
          .getTransaction(toSignature(sig), { commitment, encoding: "base64", maxSupportedTransactionVersion: MAX_SUPPORTED_TRANSACTION_VERSION })
          .send(),
      );
      return tx as unknown as RpcTransactionResponse | null;
    },
  };
}

/** Devnet USDC balance (base units) of `owner`'s associated token account, or null if it has none. */
export async function getUsdcBalance(owner: Address, mint: Address): Promise<bigint | null> {
  const [ata] = await findAssociatedTokenPda({ owner, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const rpc = getRpc();
  const info = await rpcCall("getAccountInfo", () => rpc.getAccountInfo(ata, { commitment: "confirmed", encoding: "base64" }).send());
  if (!info.value) return null;
  const balance = await rpcCall("getTokenAccountBalance", () => rpc.getTokenAccountBalance(ata, { commitment: "confirmed" }).send());
  return BigInt(balance.value.amount);
}
