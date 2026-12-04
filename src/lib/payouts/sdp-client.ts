// Minimal REST client for the Solana Developer Platform (SDP) payments API.
// Docs: https://platform.solana.com/docs  ·  OpenAPI (devnet): https://sdp-api-devnet.solana.com/openapi.json
// The API key is only ever used server-side.

export class SdpApiError extends Error {
  name = "SdpApiError";
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
  /** True when SDP may or may not have acted, so the same Idempotency-Key must be reused. */
  get outcomeUnknown(): boolean {
    return this.status >= 500 || this.status === 429 || this.code === "IDEMPOTENCY_KEY_IN_FLIGHT";
  }
}

/** Network failure or timeout: the request may have reached SDP, so the outcome is unknown. */
export class SdpNetworkError extends Error {
  name = "SdpNetworkError";
  readonly outcomeUnknown = true;
}

export type SdpTransfer = {
  id: string;
  status: string;
  signature?: string | null;
  destination?: string | null;
  amount?: string | null;
  error?: string | null;
};

export type SdpBatchRecipient = {
  id: string;
  transferId?: string | null;
  externalId?: string | null;
  counterpartyAccountId?: string | null;
  destination?: string | null;
  amount: string;
  status: string;
  error?: string | null;
};

export type SdpBatchResult = {
  batch: { id: string; status: string; transactionCount?: number; recipientCount?: number; externalId: string };
  recipients: SdpBatchRecipient[];
  transfers: SdpTransfer[];
};

export type SdpWallet = { id: string; walletId?: string; publicKey: string; label?: string; purpose?: string; status?: string; provider?: string };

export type SdpCounterpartyAccount = {
  id: string;
  counterpartyId: string;
  accountKind: string;
  label?: string | null;
  details?: { network?: string; address?: string };
  status?: string;
};

type FetchLike = typeof fetch;

export class SdpClient {
  constructor(
    private readonly opts: { apiKey: string; baseUrl: string; fetch?: FetchLike; timeoutMs?: number },
  ) {}

  private async request<T>(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.opts.apiKey}`, accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;

    let res: Response;
    try {
      res = await (this.opts.fetch ?? fetch)(`${this.opts.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 60_000),
        cache: "no-store",
      });
    } catch (error) {
      throw new SdpNetworkError(`Could not reach SDP (${method} ${path}): ${(error as Error).message}`);
    }
    const json = (await res.json().catch(() => null)) as { data?: T; error?: { code?: string; message?: string; details?: unknown } } | null;
    if (!res.ok) {
      throw new SdpApiError(
        json?.error?.message ?? `SDP ${method} ${path} failed with HTTP ${res.status}`,
        res.status,
        json?.error?.code ?? `HTTP_${res.status}`,
        json?.error?.details,
      );
    }
    return (json?.data ?? {}) as T;
  }

  listWallets() {
    return this.request<{ wallets: SdpWallet[] }>("GET", "/v1/wallets?view=summary");
  }

  /** `providerWalletId` is the `walletId` field from GET /v1/wallets (e.g. privy_...), not the cwlt_ id. */
  getWalletBalances(providerWalletId: string) {
    return this.request<{
      walletBalances: { address: string; balances: { token?: string; mint?: string; uiAmount?: string; decimals?: number }[] };
    }>("GET", `/v1/payments/wallets/${encodeURIComponent(providerWalletId)}/balances`);
  }

  listCounterparties() {
    return this.request<{ counterparties: { id: string; displayName: string; status?: string }[] }>(
      "GET",
      "/v1/counterparties?pageSize=100",
    );
  }

  listCounterpartyAccounts(counterpartyId: string) {
    return this.request<{ accounts: SdpCounterpartyAccount[] }>(
      "GET",
      `/v1/counterparties/${encodeURIComponent(counterpartyId)}/accounts?pageSize=100&accountKind=crypto_wallet`,
    );
  }

  createCounterparty(body: { displayName: string; entityType: "individual" | "business"; externalId?: string }, key: string) {
    return this.request<{ counterparty: { id: string } }>("POST", "/v1/counterparties", body, key);
  }

  createCounterpartyAccount(counterpartyId: string, address: string, label: string, key: string) {
    return this.request<{ account: SdpCounterpartyAccount }>(
      "POST",
      `/v1/counterparties/${encodeURIComponent(counterpartyId)}/accounts`,
      { accountKind: "crypto_wallet", label, details: { network: "solana", address }, providerAccountData: {} },
      key,
    );
  }

  /** POST /v1/payments/transfer-batches/execute: saved counterparty accounts only; Idempotency-Key required. */
  executeTransferBatch(
    body: {
      sourceCustodyWalletId: string;
      token: string;
      externalId: string;
      recipients: { counterpartyAccountId: string; amount: string; externalId: string }[];
    },
    idempotencyKey: string,
  ) {
    return this.request<SdpBatchResult>("POST", "/v1/payments/transfer-batches/execute", body, idempotencyKey);
  }

  getTransferBatch(batchId: string) {
    return this.request<SdpBatchResult>("GET", `/v1/payments/transfer-batches/${encodeURIComponent(batchId)}`);
  }

  /** POST /v1/payments/transfers/execute: one raw wallet address per call; Idempotency-Key required. */
  executeTransfer(
    body: { sourceCustodyWalletId: string; destination: string; token: string; amount: string; memo?: string },
    idempotencyKey: string,
  ) {
    return this.request<{ transfer: SdpTransfer }>("POST", "/v1/payments/transfers/execute", body, idempotencyKey);
  }

  getTransfer(transferId: string) {
    return this.request<{ transfer: SdpTransfer }>("GET", `/v1/payments/transfers/${encodeURIComponent(transferId)}`);
  }
}
