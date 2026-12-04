import "server-only";
import { readFileSync } from "node:fs";
import { NextResponse, type NextRequest } from "next/server";
import { createKeyPairSignerFromBytes, getBase58Encoder, type KeyPairSigner } from "@solana/kit";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { x402Client } from "@x402/core/client";
import type { PaymentPayload, PaymentRequired } from "@x402/core/types";
import { ExactSvmScheme as ExactSvmServerScheme } from "@x402/svm/exact/server";
import { ExactSvmScheme as ExactSvmClientScheme } from "@x402/svm/exact/client";
import { withX402 } from "@x402/next";
import { getCoreConfig, getX402Config } from "../config";
import { DEVNET_CAIP2, DEVNET_USDC_MINT } from "../constants";
import { getRpc } from "../solana/rpc";
import type { BeforeSignHook } from "./runner";

// x402 V2 on Solana devnet with the `exact` scheme.
// Docs: https://docs.x402.org  ·  Spec: https://github.com/coinbase/x402/tree/main/specs

export const REPORT_PATH = "/api/agent/report";

// ---------------------------------------------------------------- facilitator capability check

type SupportedKind = { x402Version: number; scheme: string; network: string; extra?: Record<string, unknown> };
export type FacilitatorStatus = { ok: true; feePayer?: string } | { ok: false; error: string };

let supportedCache: { at: number; url: string; status: FacilitatorStatus } | null = null;

/** Confirm the facilitator advertises x402 V2 + `exact` + Solana devnet before enabling the live demo. */
export async function checkFacilitator(): Promise<FacilitatorStatus> {
  const { facilitatorUrl } = getX402Config();
  if (supportedCache && supportedCache.url === facilitatorUrl && Date.now() - supportedCache.at < 60_000) return supportedCache.status;
  let status: FacilitatorStatus;
  try {
    const res = await fetch(`${facilitatorUrl}/supported`, { signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { kinds?: SupportedKind[] };
    const kind = body.kinds?.find((k) => k.x402Version === 2 && k.scheme === "exact" && k.network === DEVNET_CAIP2);
    status = kind
      ? { ok: true, feePayer: typeof kind.extra?.feePayer === "string" ? kind.extra.feePayer : undefined }
      : { ok: false, error: `Facilitator ${facilitatorUrl} does not advertise x402Version 2 / exact / ${DEVNET_CAIP2}.` };
  } catch (error) {
    status = { ok: false, error: `Facilitator ${facilitatorUrl} is unreachable: ${(error as Error).message}` };
  }
  supportedCache = { at: Date.now(), url: facilitatorUrl, status };
  return status;
}

// ---------------------------------------------------------------- paid endpoint

declare global {
  var __x402Paid: ((req: NextRequest) => Promise<NextResponse<unknown>>) | undefined;
}

async function reportHandler(): Promise<NextResponse<unknown>> {
  // The "report": a tiny, deterministic devnet snapshot. If this throws, withX402 does not settle.
  const rpc = getRpc();
  const [slot, epoch] = await Promise.all([rpc.getSlot().send(), rpc.getEpochInfo().send()]);
  return NextResponse.json({
    report: {
      title: "Solana devnet snapshot",
      slot: slot.toString(),
      epoch: epoch.epoch.toString(),
      epochProgress: `${((Number(epoch.slotIndex) / Number(epoch.slotsInEpoch)) * 100).toFixed(2)}%`,
    },
    generatedAt: new Date().toISOString(),
  });
}

export function getPaidReportHandler() {
  if (globalThis.__x402Paid) return globalThis.__x402Paid;
  const cfg = getX402Config();
  const server = new x402ResourceServer(new HTTPFacilitatorClient({ url: cfg.facilitatorUrl }));
  server.register(DEVNET_CAIP2, new ExactSvmServerScheme());
  globalThis.__x402Paid = withX402(
    reportHandler,
    {
      // A bare RouteConfig applies to this handler regardless of path.
      accepts: {
        scheme: "exact",
        network: DEVNET_CAIP2,
        payTo: cfg.payTo!,
        // Explicit asset + base units: no "$" price parsing, no ambiguity about which token.
        price: { asset: DEVNET_USDC_MINT, amount: cfg.priceBaseUnits.toString() },
        maxTimeoutSeconds: 120,
      },
      description: "Devnet snapshot report (x402 demo)",
      mimeType: "application/json",
    },
    server,
  );
  return globalThis.__x402Paid;
}

// ---------------------------------------------------------------- payer (server-side only)

export async function loadPayerSigner(): Promise<KeyPairSigner> {
  const cfg = getX402Config();
  let bytes: Uint8Array;
  if (cfg.payerKeypairPath) {
    try {
      bytes = new Uint8Array(JSON.parse(readFileSync(cfg.payerKeypairPath, "utf8")) as number[]);
    } catch (error) {
      throw new Error(`Could not read X402_PAYER_KEYPAIR_PATH (${cfg.payerKeypairPath}): ${(error as Error).message}`);
    }
  } else {
    const raw = cfg.payerSecretKey!;
    bytes = raw.startsWith("[") ? new Uint8Array(JSON.parse(raw) as number[]) : new Uint8Array(getBase58Encoder().encode(raw));
  }
  return createKeyPairSignerFromBytes(bytes);
}

/** Wrap an x402 client so the runner can inspect requirements (and reserve budget) before anything is signed. */
export function makePayloadCreator(signer: KeyPairSigner) {
  return async (paymentRequired: PaymentRequired, beforeSign: BeforeSignHook): Promise<PaymentPayload> => {
    const client = new x402Client();
    client.register(DEVNET_CAIP2, new ExactSvmClientScheme(signer, { rpcUrl: getCoreConfig().rpcUrl }));
    client.onBeforePaymentCreation(async (ctx) => beforeSign(ctx.selectedRequirements));
    return client.createPaymentPayload(paymentRequired);
  };
}
