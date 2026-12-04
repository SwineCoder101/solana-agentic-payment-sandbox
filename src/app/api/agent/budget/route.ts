import { parseDecimalToBaseUnits } from "@/lib/amount";
import { getX402Config } from "@/lib/config";
import { USDC_DECIMALS } from "@/lib/constants";
import { getDb } from "@/lib/db";
import { jsonError, readJson } from "@/lib/http";
import { budgetDto, ensureBudget, getBudget, resetSpend, setCap } from "@/lib/agent/budget";

// POST { capUsdc: "0.05" } to change the cap, or { resetSpend: true } to zero the counters.
export async function POST(request: Request) {
  const db = getDb();
  ensureBudget(db, getX402Config().defaultCapBaseUnits);
  const body = await readJson(request);
  if (body.resetSpend === true) resetSpend(db);
  if (body.capUsdc !== undefined) {
    try {
      setCap(db, parseDecimalToBaseUnits(String(body.capUsdc), USDC_DECIMALS));
    } catch (error) {
      return jsonError(400, "VALIDATION_ERROR", `Invalid cap: ${(error as Error).message}`);
    }
  }
  return Response.json({ budget: budgetDto(getBudget(db)) });
}
