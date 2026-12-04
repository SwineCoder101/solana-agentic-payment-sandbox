import { connection } from "next/server";
import { getDb } from "@/lib/db";
import { readJson } from "@/lib/http";
import { SdpClient } from "@/lib/payouts/sdp-client";
import { getSdp, payoutErrorResponse, sdpDisabledResponse } from "@/lib/payouts/server";
import { createPayoutRun, listPayoutRuns } from "@/lib/payouts/service";

// GET: feature status + recent runs.   POST: create a DRAFT run (preview only; nothing is sent).
export async function GET() {
  await connection();
  const { config } = getSdp();
  // Setup helper: with only SDP_API_KEY set, list the key's wallets so the user can copy the cwlt_ id.
  let setupWallets: { id: string; address: string; label?: string; purpose?: string }[] | null = null;
  let setupError: string | null = null;
  if (!config.enabled && config.apiKey && /sdp-api-devnet\./.test(config.baseUrl)) {
    try {
      const { wallets } = await new SdpClient({ apiKey: config.apiKey, baseUrl: config.baseUrl, timeoutMs: 15_000 }).listWallets();
      setupWallets = wallets.map((w) => ({ id: w.id, address: w.publicKey, label: w.label, purpose: w.purpose }));
    } catch (error) {
      setupError = error instanceof Error ? error.message : String(error);
    }
  }
  return Response.json({
    setupWallets,
    setupError,
    enabled: config.enabled,
    missing: config.enabled ? [] : config.missing,
    baseUrl: config.baseUrl,
    token: config.enabled ? config.token : null,
    runs: config.enabled ? listPayoutRuns(getDb()) : [],
  });
}

export async function POST(request: Request) {
  const { config } = getSdp();
  if (!config.enabled) return sdpDisabledResponse(config.missing);
  try {
    const body = await readJson(request);
    return Response.json({ run: createPayoutRun(getDb(), { recipients: body.recipients, token: config.token }) }, { status: 201 });
  } catch (error) {
    return payoutErrorResponse(error);
  }
}
