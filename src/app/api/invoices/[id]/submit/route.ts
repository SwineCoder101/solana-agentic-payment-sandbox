import {
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  getBase64EncodedWireTransaction,
} from "@solana/kit";
import { getDb } from "@/lib/db";
import { errorResponse, jsonError, readJson } from "@/lib/http";
import { getInvoice } from "@/lib/invoices/repo";
import { getRpc, rpcCall } from "@/lib/solana/rpc";

// POST /api/invoices/:id/submit  { transaction: "<base64 signed wire transaction>" }
// Relays a wallet-signed transaction to DEVNET through the server's RPC, which guarantees the
// payment lands on devnet regardless of the wallet's own network setting.
// The returned signature is only a hint: the invoice is marked paid exclusively by /reconcile.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const invoice = getInvoice(getDb(), id);
  if (!invoice) return jsonError(404, "NOT_FOUND", "Invoice not found.");

  const body = await readJson(request);
  if (typeof body.transaction !== "string") return jsonError(400, "VALIDATION_ERROR", "`transaction` (base64) is required.");

  let tx;
  try {
    tx = getTransactionDecoder().decode(getBase64Encoder().encode(body.transaction));
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "Could not decode the signed transaction.");
  }
  // Only relay transactions that are about this invoice (not an open relay).
  const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (!message.staticAccounts.includes(invoice.reference as never)) {
    return jsonError(400, "WRONG_TRANSACTION", "Transaction does not reference this invoice.");
  }

  try {
    const signature = getSignatureFromTransaction(tx);
    await rpcCall("sendTransaction", () =>
      getRpc()
        .sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" })
        .send(),
    );
    return Response.json({ signature });
  } catch (error) {
    // Preflight simulation errors come back from the RPC with useful logs; surface them.
    const message = error instanceof Error ? error.message : String(error);
    if (/simulation|preflight|insufficient|custom program error/i.test(message)) {
      return jsonError(400, "SIMULATION_FAILED", message);
    }
    return errorResponse(error);
  }
}
