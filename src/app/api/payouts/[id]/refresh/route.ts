import { getDb } from "@/lib/db";
import { getSdp, payoutErrorResponse, sdpDisabledResponse } from "@/lib/payouts/server";
import { refreshPayoutRun } from "@/lib/payouts/service";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { config, client } = getSdp();
  if (!config.enabled || !client) return sdpDisabledResponse(config.enabled ? [] : config.missing);
  try {
    return Response.json({ run: await refreshPayoutRun(getDb(), client, (await params).id) });
  } catch (error) {
    return payoutErrorResponse(error);
  }
}
