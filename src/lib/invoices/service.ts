import type { DatabaseSync } from "node:sqlite";
import { isAddress } from "@solana/kit";
import { AmountError, parseDecimalToBaseUnits } from "../amount";
import { DEVNET_USDC_MINT, USDC_DECIMALS } from "../constants";
import { newReference } from "../solana/pay-url";
import { insertInvoice, newInvoiceId } from "./repo";

export class ValidationError extends Error {
  name = "ValidationError";
}

const MAX_AMOUNT = 1_000_000n * 10n ** BigInt(USDC_DECIMALS); // demo sanity limit

export function createInvoice(db: DatabaseSync, input: { description?: unknown; recipient?: unknown; amount?: unknown }) {
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const recipient = typeof input.recipient === "string" ? input.recipient.trim() : "";
  const amountText = typeof input.amount === "string" ? input.amount : "";

  if (!description || description.length > 140) throw new ValidationError("Description is required (max 140 characters).");
  if (!isAddress(recipient)) throw new ValidationError("Recipient must be a base58 Solana wallet address.");

  let amount: bigint;
  try {
    amount = parseDecimalToBaseUnits(amountText, USDC_DECIMALS);
  } catch (error) {
    throw new ValidationError(error instanceof AmountError ? error.message : "Invalid amount.");
  }
  if (amount <= 0n) throw new ValidationError("Amount must be greater than zero.");
  if (amount > MAX_AMOUNT) throw new ValidationError("Amount is above the 1,000,000 USDC demo limit.");

  return insertInvoice(db, {
    id: newInvoiceId(),
    description,
    recipient,
    mint: DEVNET_USDC_MINT,
    amount,
    reference: newReference(),
  });
}
