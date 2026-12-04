import {
  AccountRole,
  appendTransactionMessageInstructions,
  createNoopSigner,
  createTransactionMessage,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import {
  TOKEN_PROGRAM_ADDRESS,
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
} from "@solana-program/token";

export type TransferFields = {
  recipient: Address;
  mint: Address;
  amount: bigint;
  decimals: number;
  reference: Address;
};

/**
 * Instructions for a Solana Pay SPL transfer:
 *  1. create the recipient's USDC account if it does not exist yet (idempotent, payer funds rent)
 *  2. TransferChecked with the invoice reference appended as a read-only, non-signer key (must be last)
 */
export async function buildTransferInstructions(payer: TransactionSigner, fields: TransferFields): Promise<Instruction[]> {
  const [sourceAta] = await findAssociatedTokenPda({ owner: payer.address, mint: fields.mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const [destinationAta] = await findAssociatedTokenPda({ owner: fields.recipient, mint: fields.mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });

  const createAta = getCreateAssociatedTokenIdempotentInstruction({
    payer,
    ata: destinationAta,
    owner: fields.recipient,
    mint: fields.mint,
  });

  const transfer = getTransferCheckedInstruction({
    source: sourceAta,
    mint: fields.mint,
    destination: destinationAta,
    authority: payer,
    amount: fields.amount,
    decimals: fields.decimals,
  });

  const transferWithReference: Instruction = {
    ...transfer,
    accounts: [...transfer.accounts, { address: fields.reference, role: AccountRole.READONLY }],
  };

  return [createAta, transferWithReference];
}

/** Build an unsigned transaction message where `payerAddress` pays fees and signs later (e.g. in a browser wallet). */
export async function buildUnsignedTransferMessage(
  payerAddress: Address,
  fields: TransferFields,
  latestBlockhash: { blockhash: Blockhash; lastValidBlockHeight: bigint },
) {
  const payer = createNoopSigner(payerAddress);
  const instructions = await buildTransferInstructions(payer, fields);
  return pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
}
