// Small fetch helper for client components: returns parsed JSON or throws an Error with the server's message.
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly retryable?: boolean) {
    super(message);
  }
}

export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init?.method ?? (init?.body ? "POST" : "GET"),
      headers: init?.body ? { "content-type": "application/json" } : undefined,
      body: init?.body ? JSON.stringify(init.body) : undefined,
      cache: "no-store",
    });
  } catch {
    throw new ApiError("Could not reach the local server. Is `npm run dev` running?", 0, "NETWORK", true);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: string; retryable?: boolean } };
  if (!res.ok) {
    throw new ApiError(data.error?.message ?? `Request failed (${res.status})`, res.status, data.error?.code, data.error?.retryable);
  }
  return data as T;
}

export function shortSig(sig: string, n = 8): string {
  return sig.length > n * 2 ? `${sig.slice(0, n)}…${sig.slice(-n)}` : sig;
}
