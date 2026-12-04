import { connection } from "next/server";
import { getDb } from "@/lib/db";
import { jsonError } from "@/lib/http";
import { getPayoutRun } from "@/lib/payouts/service";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  await connection();
  const run = getPayoutRun(getDb(), (await params).id);
  return run ? Response.json({ run }) : jsonError(404, "NOT_FOUND", "Payout run not found.");
}
