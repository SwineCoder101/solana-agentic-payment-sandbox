import { getCoreConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { errorResponse, jsonError, readJson, throttle } from "@/lib/http";
import { getInvoice, getSettlement } from "@/lib/invoices/repo";
import { reconcileInvoice } from "@/lib/invoices/reconcile";
import { createPaymentRpc } from "@/lib/solana/rpc";

// POST /api/invoices/:id/reconcile  { signature?: string }
// `signature` is optional and treated only as a lookup hint.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();
  const invoice = getInvoice(db, id);
  if (!invoice) return jsonError(404, "NOT_FOUND", "Invoice not found.");
  if (invoice.status === "paid") {
    // Idempotent: a settled invoice never touches the RPC again.
    return Response.json({ result: { status: "paid", signature: getSettlement(db, id)?.signature, alreadyPaid: true } });
  }

  const wait = throttle(`reconcile:${id}`, 2500);
  if (wait !== null) {
    return jsonError(429, "SLOW_DOWN", `Checked moments ago. Try again in ${wait}s.`, { retryable: true, retryAfterSeconds: wait });
  }

  const body = await readJson(request);
  const hint = typeof body.signature === "string" ? body.signature : undefined;
  try {
    const { commitment } = getCoreConfig();
    const result = await reconcileInvoice({ db, commitment, ...createPaymentRpc(commitment) }, id, hint);
    return Response.json({ result });
  } catch (error) {
    return errorResponse(error);
  }
}
