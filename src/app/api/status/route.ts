import { connection } from "next/server";
import { getCoreConfig, getSdpConfig, getX402Config } from "@/lib/config";
import { DEVNET_GENESIS_HASH, DEVNET_USDC_MINT } from "@/lib/constants";
import { getRpc } from "@/lib/solana/rpc";

// GET /api/status: what is configured, and whether the devnet RPC answers.
export async function GET() {
  await connection();
  const core = getCoreConfig();
  let rpc: { ok: boolean; error?: string; genesisHash?: string } = { ok: false };
  try {
    const genesisHash = await getRpc().getGenesisHash().send();
    const isDevnet = genesisHash === DEVNET_GENESIS_HASH;
    rpc = isDevnet
      ? { ok: true, genesisHash }
      : { ok: false, genesisHash, error: "SOLANA_RPC_URL is reachable but is NOT devnet." };
  } catch (error) {
    rpc = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  const sdp = getSdpConfig();
  const x402 = getX402Config();
  return Response.json({
    cluster: "devnet",
    rpcHost: new URL(core.rpcUrl).host, // host only: paid RPC URLs often embed an API key
    rpc,
    commitment: core.commitment,
    usdcMint: DEVNET_USDC_MINT,
    defaultRecipient: core.defaultRecipient ?? null,
    features: {
      sdp: sdp.enabled ? { enabled: true } : { enabled: false, missing: sdp.missing },
      x402: { configured: x402.missing.length === 0, missing: x402.missing },
    },
  });
}
