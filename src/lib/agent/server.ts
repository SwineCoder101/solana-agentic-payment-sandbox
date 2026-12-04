import "server-only";
import { address } from "@solana/kit";
import { getX402Config } from "../config";
import { formatBaseUnits } from "../amount";
import { DEVNET_USDC_MINT, USDC_DECIMALS } from "../constants";
import { getDb } from "../db";
import { getUsdcBalance } from "../solana/rpc";
import { budgetDto, ensureBudget, getBudget, listLog } from "./budget";
import { checkFacilitator, loadPayerSigner } from "./x402";

/** Everything the agent page needs to decide whether the live demo can run. */
export async function getAgentStatus() {
  const cfg = getX402Config();
  const db = getDb();
  ensureBudget(db, cfg.defaultCapBaseUnits);
  const prerequisites: string[] = cfg.missing.map((m) => `Set ${m} in .env.local`);

  const facilitator = await checkFacilitator();
  if (!facilitator.ok) prerequisites.push(facilitator.error);

  let payer: { address: string; usdc: string | null; usdcUnits: string | null } | null = null;
  if (cfg.payerKeypairPath || cfg.payerSecretKey) {
    try {
      const signer = await loadPayerSigner();
      let units = 0n;
      try {
        units = (await getUsdcBalance(signer.address, address(DEVNET_USDC_MINT))) ?? 0n;
      } catch (error) {
        prerequisites.push((error as Error).message);
      }
      payer = { address: signer.address, usdc: formatBaseUnits(units, USDC_DECIMALS), usdcUnits: units.toString() };
      if (BigInt(payer.usdcUnits ?? "0") < cfg.priceBaseUnits) {
        prerequisites.push(`Fund the agent payer ${signer.address} with devnet USDC at https://faucet.circle.com (Solana Devnet).`);
      }
    } catch (error) {
      prerequisites.push((error as Error).message);
    }
  }

  return {
    ready: prerequisites.length === 0,
    prerequisites,
    facilitatorUrl: cfg.facilitatorUrl,
    facilitator,
    payTo: cfg.payTo ?? null,
    price: formatBaseUnits(cfg.priceBaseUnits, USDC_DECIMALS),
    priceBaseUnits: cfg.priceBaseUnits.toString(),
    payer,
    budget: budgetDto(getBudget(db)),
    log: listLog(db),
  };
}
