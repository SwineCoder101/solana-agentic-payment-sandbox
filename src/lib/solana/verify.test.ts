import { describe, expect, it } from "vitest";
import { generateKeyPairSigner, type Address } from "@solana/kit";
import { DEVNET_USDC_MINT } from "../constants";
import { verifyTransferTransaction, type ExpectedPayment } from "./verify";
import { makeTransferTx } from "../../../test/fixtures";

const mint = DEVNET_USDC_MINT as Address;
const addr = async () => (await generateKeyPairSigner()).address;

async function setup() {
  const expected: ExpectedPayment = { recipient: await addr(), mint, amount: 2_500_000n, decimals: 6, reference: await addr() };
  return expected;
}

describe("verifyTransferTransaction", () => {
  it("accepts an exact, referenced devnet USDC transfer to the recipient", async () => {
    const e = await setup();
    const tx = await makeTransferTx({ recipient: e.recipient, mint, amount: e.amount, reference: e.reference });
    const result = await verifyTransferTransaction(tx, e);
    expect(result).toMatchObject({ ok: true, slot: 1234n });
  });

  it("accepts a version 1 transaction (devnet now produces v1 transactions)", async () => {
    const e = await setup();
    const tx = await makeTransferTx({ recipient: e.recipient, mint, amount: e.amount, reference: e.reference, version: 1 });
    expect(await verifyTransferTransaction(tx, e)).toMatchObject({ ok: true });
  });

  it("treats a missing transaction as not found (not yet at the required commitment)", async () => {
    expect(await verifyTransferTransaction(null, await setup())).toMatchObject({ ok: false, code: "not_found" });
  });

  it("rejects failed transactions", async () => {
    const e = await setup();
    const tx = await makeTransferTx({ recipient: e.recipient, mint, amount: e.amount, reference: e.reference, err: { InstructionError: [1, "Custom"] } });
    expect(await verifyTransferTransaction(tx, e)).toMatchObject({ ok: false, code: "tx_failed" });
  });

  it("rejects underpayment and overpayment", async () => {
    const e = await setup();
    for (const amount of [e.amount - 1n, e.amount + 1n]) {
      const tx = await makeTransferTx({ recipient: e.recipient, mint, amount, reference: e.reference });
      expect(await verifyTransferTransaction(tx, e)).toMatchObject({ ok: false, code: "wrong_amount" });
    }
  });

  it("rejects when the recipient balance did not change by exactly the amount", async () => {
    const e = await setup();
    const tx = await makeTransferTx({ recipient: e.recipient, mint, amount: e.amount, reference: e.reference, balanceDelta: 0n });
    expect(await verifyTransferTransaction(tx, e)).toMatchObject({ ok: false, code: "wrong_amount" });
  });

  it("rejects a payment to a different recipient", async () => {
    const e = await setup();
    const tx = await makeTransferTx({ recipient: await addr(), mint, amount: e.amount, reference: e.reference });
    expect(await verifyTransferTransaction(tx, e)).toMatchObject({ ok: false, code: "wrong_recipient" });
  });

  it("rejects a different mint", async () => {
    const e = await setup();
    const otherMint = await addr();
    const tx = await makeTransferTx({ recipient: e.recipient, mint: otherMint, amount: e.amount, reference: e.reference });
    // The destination ATA differs for another mint, so either check may fire first; both are rejections.
    const result = await verifyTransferTransaction(tx, e);
    expect(result.ok).toBe(false);
    expect(["wrong_mint", "wrong_recipient"]).toContain(!result.ok && result.code);
  });

  it("rejects wrong decimals in TransferChecked", async () => {
    const e = await setup();
    const tx = await makeTransferTx({ recipient: e.recipient, mint, amount: e.amount, reference: e.reference, decimals: 9 });
    expect(await verifyTransferTransaction(tx, e)).toMatchObject({ ok: false, code: "wrong_mint" });
  });

  it("rejects a transfer with a different or missing reference", async () => {
    const e = await setup();
    const other = await makeTransferTx({ recipient: e.recipient, mint, amount: e.amount, reference: await addr() });
    expect(await verifyTransferTransaction(other, e)).toMatchObject({ ok: false, code: "wrong_reference" });
    const none = await makeTransferTx({ recipient: e.recipient, mint, amount: e.amount, reference: null });
    expect(await verifyTransferTransaction(none, e)).toMatchObject({ ok: false, code: "wrong_reference" });
  });

  it("requires the token transfer to be the last instruction (Solana Pay spec)", async () => {
    const e = await setup();
    const tx = await makeTransferTx({ recipient: e.recipient, mint, amount: e.amount, reference: e.reference, appendInstruction: "memo" });
    expect(await verifyTransferTransaction(tx, e)).toMatchObject({ ok: false, code: "not_token_transfer" });
  });
});
