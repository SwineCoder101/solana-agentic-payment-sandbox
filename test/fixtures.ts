import {

  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  getCompiledTransactionMessageDecoder,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
  type Instruction,
} from "@solana/kit";
import { getAddMemoInstruction } from "@solana-program/memo";
import { TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda } from "@solana-program/token";
import { buildTransferInstructions } from "@/lib/solana/transfer-tx";
import type { RpcTransactionResponse } from "@/lib/solana/verify";

// Builds a REAL compiled transaction with @solana/kit and wraps it in the shape getTransaction returns,
// so the verifier is tested against genuine wire bytes instead of hand-written JSON.

export type TxOptions = {
  recipient: Address;
  mint: Address;
  amount: bigint;
  decimals?: number;
  reference?: Address | null;
  /** Override what the balance delta of the recipient token account looks like. */
  balanceDelta?: bigint;
  /** Mint reported in the post token balance (defaults to `mint`). */
  balanceMint?: Address;
  err?: unknown;
  appendInstruction?: "memo";
  version?: 0 | 1;
};

export async function makeTransferTx(o: TxOptions): Promise<RpcTransactionResponse> {
  const payer = await generateKeyPairSigner();
  const instructions: Instruction[] = await buildTransferInstructions(payer, {
    recipient: o.recipient,
    mint: o.mint,
    amount: o.amount,
    decimals: o.decimals ?? 6,
    reference: o.reference ?? (await generateKeyPairSigner()).address,
  });
  if (o.reference === null) {
    const last = instructions[1]!;
    instructions[1] = { ...last, accounts: last.accounts!.slice(0, -1) };
  }
  if (o.appendInstruction === "memo") instructions.push(getAddMemoInstruction({ memo: "trailing" }));

  const message = pipe(
    createTransactionMessage({ version: o.version ?? 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: "11111111111111111111111111111111" as Blockhash, lastValidBlockHeight: 100n },
        m,
      ),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const compiled = compileTransaction(message);
  const decoded = getCompiledTransactionMessageDecoder().decode(compiled.messageBytes);
  const [destAta] = await findAssociatedTokenPda({ owner: o.recipient, mint: o.mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const accountIndex = decoded.staticAccounts.indexOf(destAta);
  const delta = o.balanceDelta ?? o.amount;

  return {
    slot: 1234n,
    blockTime: 1_700_000_000n,
    version: o.version ?? 0,
    transaction: [getBase64EncodedWireTransaction(compiled), "base64"],
    meta: {
      err: o.err ?? null,
      preTokenBalances: [
        { accountIndex, mint: o.balanceMint ?? o.mint, owner: o.recipient, uiTokenAmount: { amount: "5000000", decimals: 6 } },
      ],
      postTokenBalances: [
        {
          accountIndex,
          mint: o.balanceMint ?? o.mint,
          owner: o.recipient,
          uiTokenAmount: { amount: (5_000_000n + delta).toString(), decimals: 6 },
        },
      ],
    },
  } as RpcTransactionResponse;
}

