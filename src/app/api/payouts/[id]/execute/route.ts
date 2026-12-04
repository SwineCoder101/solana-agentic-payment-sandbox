import { getDb } from "@/lib/db";
import { jsonError, readJson } from "@/lib/http";
import { getSdp, payoutErrorResponse, sdpDisabledResponse } from "@/lib/payouts/server";
import { executePayoutRun } from "@/lib/payouts/service";

// POST /api/payouts/:id/execute  { confirm: true }
// Sends LIVE devnet payouts through SDP. Requires explicit confirmation from the UI.
// Calling it again only resends parts whose outcome is unknown, with their original Idempotency-Key.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { config, client } = getSdp();
  if (!config.enabled || !client) return sdpDisabledResponse(config.enabled ? [] : config.missing);
  const body = await readJson(request);
  if (body.confirm !== true) {
    return jsonError(400, "CONFIRMATION_REQUIRED", "Explicit confirmation is required before sending a payout.");
  }
  try {
    const run = await executePayoutRun(getDb(), client, (await params).id, config.sourceWalletId);
    return Response.json({ run });
  } catch (error) {
    return payoutErrorResponse(error);
  }
}
