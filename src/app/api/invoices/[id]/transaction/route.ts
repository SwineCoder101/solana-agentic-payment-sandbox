import { address, compileTransaction, getBase64EncodedWireTransaction, isAddress } from "@solana/kit";
import { USDC_DECIMALS } from "@/lib/constants";
import { formatBaseUnits } from "@/lib/amount";
import { getDb } from "@/lib/db";
import { errorResponse, jsonError, readJson } from "@/lib/http";
import { getInvoice } from "@/lib/invoices/repo";
import { getRpc, getUsdcBalance, rpcCall } from "@/lib/solana/rpc";
import { buildUnsignedTransferMessage } from "@/lib/solana/transfer-tx";

// POST /api/invoices/:id/transaction  { account: "<payer wallet address>" }
// Builds an unsigned devnet USDC transfer (with the invoice reference) for a browser wallet to sign.
// Building it on the server means the browser never needs its own RPC endpoint, and the payment
// fields come from the ledger rather than from the client.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const invoice = getInvoice(getDb(), id);
  if (!invoice) return jsonError(404, "NOT_FOUND", "Invoice not found.");
  if (invoice.status === "paid") return jsonError(409, "ALREADY_PAID", "This invoice is already paid.");

  const body = await readJson(request);
  if (typeof body.account !== "string" || !isAddress(body.account)) {
    return jsonError(400, "VALIDATION_ERROR", "`account` must be the connected wallet's address.");
  }
  const payer = address(body.account);
  const mint = address(invoice.mint);
  const amount = BigInt(invoice.amount_base_units);

  try {
    const rpc = getRpc();
    // Friendly preflight checks so beginners see *why* a payment would fail.
    const lamports = await rpcCall("getBalance", () => rpc.getBalance(payer, { commitment: "confirmed" }).send());
    if (lamports.value === 0n) {
      return jsonError(400, "NO_DEVNET_SOL", "This wallet has no devnet SOL for fees. Use https://faucet.solana.com (choose devnet).");
    }
    const usdc = await getUsdcBalance(payer, mint);
    if (usdc === null) {
      return jsonError(400, "NO_DEVNET_USDC", "This wallet has no devnet USDC account. Get test USDC at https://faucet.circle.com (Solana Devnet).");
    }
    if (usdc < amount) {
      return jsonError(
        400,
        "INSUFFICIENT_USDC",
        `Wallet holds ${formatBaseUnits(usdc, USDC_DECIMALS)} devnet USDC but the invoice needs ${formatBaseUnits(amount, USDC_DECIMALS)}.`,
      );
    }

    const { value: latestBlockhash } = await rpcCall("getLatestBlockhash", () =>
      rpc.getLatestBlockhash({ commitment: "confirmed" }).send(),
    );
    const message = await buildUnsignedTransferMessage(
      payer,
      { recipient: address(invoice.recipient), mint, amount, decimals: USDC_DECIMALS, reference: address(invoice.reference) },
      latestBlockhash,
    );
    const transaction = getBase64EncodedWireTransaction(compileTransaction(message));
    return Response.json({ transaction, lastValidBlockHeight: latestBlockhash.lastValidBlockHeight.toString() });
  } catch (error) {
    return errorResponse(error);
  }
}
