import {
  decodeTransactionFromRpcResponse,
  getInstructionsFromCompiledTransactionMessage,
  getAccountMetasFromCompiledTransactionMessage,
  type Address,
  type Base64EncodedDataResponse,
  type Instruction,
  type InstructionWithAccounts,
  type InstructionWithData,
  type AccountMeta,
  type ReadonlyUint8Array,
  type TransactionVersion,
} from "@solana/kit";
import {
  TOKEN_PROGRAM_ADDRESS,
  TokenInstruction,
  findAssociatedTokenPda,
  identifyTokenInstruction,
  parseTransferCheckedInstruction,
  parseTransferInstruction,
} from "@solana-program/token";

// Pure verification of a Solana Pay SPL-token transfer against what an invoice expects.
// It has no database or network access, which keeps it easy to unit-test.
//
// Rules, following the Solana Pay spec plus stricter checks for exact invoicing:
//  1. The transaction succeeded (meta.err is null).
//  2. The LAST instruction is an SPL Token Transfer/TransferChecked (classic Token program; devnet USDC uses it).
//  3. Its destination is the recipient's associated token account for the expected mint.
//  4. Its trailing read-only accounts are exactly [invoice reference].
//  5. The instruction amount equals the invoice amount exactly (no over- or under-payment).
//  6. TransferChecked: mint and decimals match. Either way, the destination's token balance
//     owner and mint match and its balance changed by exactly the invoice amount.
// The required commitment level is enforced by the caller, which fetches the transaction at that commitment.

export type ExpectedPayment = {
  recipient: Address;
  mint: Address;
  amount: bigint;
  decimals: number;
  reference: Address;
};

export type RejectCode =
  | "not_found"
  | "tx_failed"
  | "undecodable"
  | "not_token_transfer"
  | "wrong_recipient"
  | "wrong_mint"
  | "wrong_reference"
  | "wrong_amount";

export type VerifyResult =
  | { ok: true; payer: Address; slot: bigint; blockTime: number | null }
  | { ok: false; code: RejectCode; reason: string };

type TokenBalance = {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount: { amount: string; decimals: number };
};

/** The subset of a `getTransaction(sig, { encoding: "base64" })` response we use. */
export type RpcTransactionResponse = {
  slot: bigint;
  blockTime: bigint | number | null;
  version?: TransactionVersion;
  transaction: Base64EncodedDataResponse;
  meta: {
    err: unknown;
    preTokenBalances?: readonly TokenBalance[] | null;
    postTokenBalances?: readonly TokenBalance[] | null;
    loadedAddresses?: { writable: readonly Address[]; readonly: readonly Address[] };
  } | null;
};

type FullInstruction = Instruction &
  InstructionWithAccounts<readonly AccountMeta[]> &
  InstructionWithData<ReadonlyUint8Array>;

const reject = (code: RejectCode, reason: string): VerifyResult => ({ ok: false, code, reason });

export async function verifyTransferTransaction(
  tx: RpcTransactionResponse | null,
  expected: ExpectedPayment,
): Promise<VerifyResult> {
  if (!tx) return reject("not_found", "Transaction not found at the required commitment yet.");
  if (!tx.meta) return reject("undecodable", "Transaction has no status metadata.");
  if (tx.meta.err) {
    return reject("tx_failed", `Transaction failed on-chain: ${JSON.stringify(tx.meta.err, bigintReplacer)}`);
  }

  let instructions: ReturnType<typeof getInstructionsFromCompiledTransactionMessage>;
  let accountKeys: Address[];
  try {
    const { compiledMessage, loadedAddresses } = decodeTransactionFromRpcResponse(tx);
    instructions = getInstructionsFromCompiledTransactionMessage(compiledMessage, loadedAddresses);
    accountKeys = getAccountMetasFromCompiledTransactionMessage(compiledMessage, loadedAddresses).map((m) => m.address);
  } catch (error) {
    return reject("undecodable", `Could not decode transaction: ${(error as Error).message}`);
  }

  const last = instructions.at(-1);
  if (!last || !last.accounts || !last.data) {
    return reject("not_token_transfer", "Transaction has no final instruction to check.");
  }
  if (last.programAddress !== TOKEN_PROGRAM_ADDRESS) {
    return reject(
      "not_token_transfer",
      `Last instruction is for program ${last.programAddress}, expected an SPL Token transfer (${TOKEN_PROGRAM_ADDRESS}).`,
    );
  }
  const ix = last as FullInstruction;

  const [expectedAta] = await findAssociatedTokenPda({
    owner: expected.recipient,
    mint: expected.mint,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });

  let kind: TokenInstruction;
  try {
    kind = identifyTokenInstruction(ix);
  } catch {
    return reject("not_token_transfer", "Last instruction is not a recognised SPL Token instruction.");
  }

  let destination: Address;
  let instructionAmount: bigint;
  let requiredAccounts: number;
  let payer: Address;
  if (kind === TokenInstruction.TransferChecked) {
    const parsed = parseTransferCheckedInstruction(ix);
    destination = parsed.accounts.destination.address;
    instructionAmount = parsed.data.amount;
    payer = parsed.accounts.authority.address;
    requiredAccounts = 4;
    if (parsed.accounts.mint.address !== expected.mint) {
      return reject("wrong_mint", `Transfer used mint ${parsed.accounts.mint.address}, expected ${expected.mint}.`);
    }
    if (parsed.data.decimals !== expected.decimals) {
      return reject("wrong_mint", `Transfer declared ${parsed.data.decimals} decimals, expected ${expected.decimals}.`);
    }
  } else if (kind === TokenInstruction.Transfer) {
    const parsed = parseTransferInstruction(ix);
    destination = parsed.accounts.destination.address;
    instructionAmount = parsed.data.amount;
    payer = parsed.accounts.authority.address;
    requiredAccounts = 3;
  } else {
    return reject("not_token_transfer", `Last instruction is SPL Token instruction #${kind}, not Transfer/TransferChecked.`);
  }

  if (destination !== expectedAta) {
    return reject(
      "wrong_recipient",
      `Paid token account ${destination}, expected ${expectedAta} (the ${expected.recipient} USDC account).`,
    );
  }

  const extra = ix.accounts.slice(requiredAccounts).map((a) => a.address);
  if (extra.length !== 1 || extra[0] !== expected.reference) {
    return reject(
      "wrong_reference",
      extra.length === 0
        ? "Transfer instruction carries no reference key."
        : `Transfer references [${extra.join(", ")}], expected [${expected.reference}].`,
    );
  }

  if (instructionAmount !== expected.amount) {
    return reject("wrong_amount", `Transfer amount is ${instructionAmount} base units, expected exactly ${expected.amount}.`);
  }

  // Cross-check the balance change of the destination token account.
  const index = accountKeys.indexOf(destination);
  const post = tx.meta.postTokenBalances?.find((b) => b.accountIndex === index);
  const pre = tx.meta.preTokenBalances?.find((b) => b.accountIndex === index);
  if (index === -1 || !post) return reject("wrong_recipient", "No token balance found for the recipient token account.");
  if (post.mint !== expected.mint) return reject("wrong_mint", `Recipient token account holds mint ${post.mint}.`);
  if (post.owner !== undefined && post.owner !== expected.recipient) {
    return reject("wrong_recipient", `Recipient token account is owned by ${post.owner}.`);
  }
  const delta = BigInt(post.uiTokenAmount.amount) - (pre ? BigInt(pre.uiTokenAmount.amount) : 0n);
  if (delta !== expected.amount) {
    return reject("wrong_amount", `Recipient balance changed by ${delta} base units, expected exactly ${expected.amount}.`);
  }

  return {
    ok: true,
    payer,
    slot: BigInt(tx.slot),
    blockTime: tx.blockTime === null ? null : Number(tx.blockTime),
  };
}

function bigintReplacer(_key: string, value: unknown) {
  return typeof value === "bigint" ? value.toString() : value;
}
