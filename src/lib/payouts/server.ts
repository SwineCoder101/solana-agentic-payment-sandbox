import "server-only";
import { getSdpConfig } from "../config";
import { jsonError } from "../http";
import { SdpApiError, SdpClient, SdpNetworkError } from "./sdp-client";
import { PayoutError } from "./service";

export function getSdp() {
  const config = getSdpConfig();
  if (!config.enabled) return { config, client: null } as const;
  return { config, client: new SdpClient({ apiKey: config.apiKey, baseUrl: config.baseUrl }) } as const;
}

export function sdpDisabledResponse(missing: string[]) {
  return jsonError(503, "SDP_NOT_CONFIGURED", `SDP payouts are disabled. Missing: ${missing.join(", ")}. See README → SDP payouts.`, {
    missing,
  });
}

export function payoutErrorResponse(error: unknown) {
  if (error instanceof PayoutError) return jsonError(error.status, "PAYOUT_ERROR", error.message);
  if (error instanceof SdpApiError) {
    const hint =
      error.code === "INSUFFICIENT_PERMISSIONS" || error.status === 403
        ? " Check the API key's permissions and wallet access in the SDP dashboard."
        : error.status === 401
          ? " Check SDP_API_KEY (sandbox keys only work against sdp-api-devnet.solana.com)."
          : "";
    return jsonError(error.status >= 500 ? 502 : error.status, error.code, `SDP: ${error.message}.${hint}`, {
      details: error.details,
      retryable: error.outcomeUnknown,
    });
  }
  if (error instanceof SdpNetworkError) return jsonError(502, "SDP_UNREACHABLE", error.message, { retryable: true });
  console.error(error);
  return jsonError(500, "INTERNAL_ERROR", error instanceof Error ? error.message : String(error));
}
