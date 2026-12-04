import { getX402Config } from "@/lib/config";
import { DEVNET_CAIP2, DEVNET_USDC_MINT } from "@/lib/constants";
import { getDb } from "@/lib/db";
import { jsonError } from "@/lib/http";
import { AgentBusyError, runAgentOnce } from "@/lib/agent/runner";
import { getAgentStatus } from "@/lib/agent/server";
import { REPORT_PATH, loadPayerSigner, makePayloadCreator } from "@/lib/agent/x402";

// POST /api/agent/run: run the scripted agent once. No request body: the target URL and the
// accepted payment parameters are fixed on the server, so the browser cannot redirect payments.
export async function POST() {
  const status = await getAgentStatus();
  if (!status.ready) {
    return jsonError(412, "PREREQUISITES_MISSING", status.prerequisites.join("\n"), { prerequisites: status.prerequisites });
  }
  const cfg = getX402Config();
  try {
    const result = await runAgentOnce({
      db: getDb(),
      fetch,
      reportUrl: `${cfg.appBaseUrl}${REPORT_PATH}`,
      expected: { scheme: "exact", network: DEVNET_CAIP2, asset: DEVNET_USDC_MINT, payTo: cfg.payTo!, amount: cfg.priceBaseUnits, path: REPORT_PATH },
      createPayload: makePayloadCreator(await loadPayerSigner()),
    });
    return Response.json(result);
  } catch (error) {
    if (error instanceof AgentBusyError) return jsonError(409, "AGENT_BUSY", error.message);
    return jsonError(500, "AGENT_ERROR", (error as Error).message);
  }
}
