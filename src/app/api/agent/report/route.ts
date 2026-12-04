import { connection, type NextRequest } from "next/server";
import { getX402Config } from "@/lib/config";
import { jsonError } from "@/lib/http";
import { getPaidReportHandler } from "@/lib/agent/x402";

// GET /api/agent/report: the paid endpoint. Unpaid requests get HTTP 402 + PAYMENT-REQUIRED.
// Settlement through the facilitator happens only after the handler succeeds (withX402).
export async function GET(request: NextRequest) {
  await connection();
  const cfg = getX402Config();
  if (!cfg.payTo || cfg.missing.some((m) => m.startsWith("X402_PAY_TO"))) {
    return jsonError(503, "X402_NOT_CONFIGURED", "Set X402_PAY_TO in .env.local to enable this paid endpoint.");
  }
  return getPaidReportHandler()(request);
}
