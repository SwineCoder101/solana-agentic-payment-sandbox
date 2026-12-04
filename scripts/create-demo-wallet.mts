// Create a disposable DEVNET keypair file (solana-keygen compatible: 64-byte JSON array).
// Usage: npm run wallet:create -- [name]      -> writes .keys/<name>.json (gitignored)
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createKeyPairSignerFromPrivateKeyBytes, getAddressEncoder } from "@solana/kit";

const name = process.argv[2] ?? "demo-payer";
const path = `.keys/${name}.json`;
if (existsSync(path)) {
  console.error(`${path} already exists. Refusing to overwrite. Delete it first if you really want a new one.`);
  process.exit(1);
}
const seed = crypto.getRandomValues(new Uint8Array(32));
const signer = await createKeyPairSignerFromPrivateKeyBytes(seed);
const publicKey = getAddressEncoder().encode(signer.address);
mkdirSync(".keys", { recursive: true });
writeFileSync(path, JSON.stringify([...seed, ...publicKey]), { mode: 0o600 });

console.log(`Created ${path} (DEVNET ONLY: never send real funds to this key)`);
console.log(`Address: ${signer.address}`);
console.log(`
Fund it:
  devnet SOL : https://faucet.solana.com            (or: solana airdrop 1 ${signer.address} -u devnet)
  devnet USDC: https://faucet.circle.com            (choose "Solana Devnet")
Explorer: https://explorer.solana.com/address/${signer.address}?cluster=devnet`);
