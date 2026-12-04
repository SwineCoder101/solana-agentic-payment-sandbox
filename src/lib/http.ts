import "server-only";
import { RpcUnavailableError } from "./solana/rpc";
import { ValidationError } from "./invoices/service";

export function jsonError(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return Response.json({ error: { code, message, ...extra } }, { status });
}

/** Map known error types to helpful JSON responses. Unknown errors become 500s. */
export function errorResponse(error: unknown) {
  if (error instanceof RpcUnavailableError) {
    return jsonError(503, "RPC_UNAVAILABLE", `${error.message}. The invoice stays pending; try again shortly.`, {
      retryable: true,
    });
  }
  if (error instanceof ValidationError) return jsonError(400, "VALIDATION_ERROR", error.message);
  console.error(error);
  return jsonError(500, "INTERNAL_ERROR", error instanceof Error ? error.message : "Unexpected error");
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// Modest per-key throttle so the UI can't hammer the public devnet RPC.
const lastCall = new Map<string, number>();
export function throttle(key: string, minIntervalMs: number): number | null {
  const now = Date.now();
  const previous = lastCall.get(key) ?? 0;
  if (now - previous < minIntervalMs) return Math.ceil((minIntervalMs - (now - previous)) / 1000);
  lastCall.set(key, now);
  return null;
}
