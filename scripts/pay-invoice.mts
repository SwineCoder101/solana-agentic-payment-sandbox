// Pay an invoice from the command line with a local devnet keypair.
// It exercises the SAME server path as the browser wallet (build -> sign -> submit -> reconcile);
// only the signing step happens here instead of in a wallet extension.
//
// Usage: npm run pay:invoice -- <invoiceId> [keypairPath] [baseUrl]
import { readFileSync } from "node:fs";
import {
  createKeyPairFromBytes,
  getAddressFromPublicKey,
  getBase64Encoder,
  getBase64EncodedWireTransaction,
  getTransactionDecoder,
  signTransaction,
} from "@solana/kit";

const [invoiceId, keypairPath = ".keys/demo-payer.json", baseUrl = "http://localhost:3000"] = process.argv.slice(2);
if (!invoiceId) {
  console.error("Usage: npm run pay:invoice -- <invoiceId> [keypairPath] [baseUrl]");
  process.exit(1);
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${baseUrl}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json()) as T & { error?: { message: string } };
  if (!res.ok) throw new Error(`${path} -> ${res.status}: ${data.error?.message}`);
  return data;
}

const keyPair = await createKeyPairFromBytes(new Uint8Array(JSON.parse(readFileSync(keypairPath, "utf8"))));
const payer = await getAddressFromPublicKey(keyPair.publicKey);
console.log(`Payer ${payer}`);

const { transaction } = await post<{ transaction: string }>(`/api/invoices/${invoiceId}/transaction`, { account: payer });
const unsigned = getTransactionDecoder().decode(getBase64Encoder().encode(transaction));
const signed = await signTransaction([keyPair], unsigned);
const { signature } = await post<{ signature: string }>(`/api/invoices/${invoiceId}/submit`, {
  transaction: getBase64EncodedWireTransaction(signed),
});
console.log(`Submitted ${signature}`);

for (let attempt = 1; attempt <= 8; attempt++) {
  await new Promise((r) => setTimeout(r, 4000));
  try {
    const { result } = await post<{ result: { status: string; message?: string } }>(`/api/invoices/${invoiceId}/reconcile`, { signature });
    console.log(`check ${attempt}: ${result.status}${result.message ? ` (${result.message})` : ""}`);
    if (result.status === "paid") {
      console.log(`Explorer: https://explorer.solana.com/tx/${signature}?cluster=devnet`);
      process.exit(0);
    }
  } catch (error) {
    console.log(`check ${attempt}: ${(error as Error).message}`);
  }
}
console.error("Not settled yet. Open the invoice page and press 'Check payment'.");
process.exit(2);
