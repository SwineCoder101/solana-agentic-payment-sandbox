import { connection } from "next/server";
import { getCoreConfig } from "@/lib/config";
import { USDC_DECIMALS } from "@/lib/constants";
import { getDb } from "@/lib/db";
import { jsonError } from "@/lib/http";
import { getInvoice, getSettlement, listChecks, toInvoiceDto } from "@/lib/invoices/repo";
import { encodeTransferRequestUrl } from "@/lib/solana/pay-url";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  await connection();
  const { id } = await params;
  const db = getDb();
  const invoice = getInvoice(db, id);
  if (!invoice) return jsonError(404, "NOT_FOUND", "Invoice not found.");

  // The QR/link carries only public payment fields. The label is generic and the
  // description stays off-chain (the URL is never sent to the chain, but wallets may display it).
  const payUrl = encodeTransferRequestUrl({
    recipient: invoice.recipient,
    amountBaseUnits: BigInt(invoice.amount_base_units),
    decimals: USDC_DECIMALS,
    splToken: invoice.mint,
    reference: invoice.reference,
    label: "Hackathon invoice demo",
    message: `Invoice ${invoice.id}`,
  });

  return Response.json({
    invoice: toInvoiceDto(invoice, getSettlement(db, id)),
    payUrl,
    commitment: getCoreConfig().commitment,
    checks: listChecks(db, id).map((c) => ({
      signature: c.signature,
      outcome: c.outcome,
      reason: c.reason,
      checkedAt: c.checked_at,
    })),
  });
}
