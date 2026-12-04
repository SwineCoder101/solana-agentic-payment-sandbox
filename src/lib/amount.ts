// Exact decimal <-> integer base-unit conversion. Never use floating point for money.

export class AmountError extends Error {
  name = "AmountError";
}

const DECIMAL_RE = /^(0|[1-9]\d*)(?:\.(\d+))?$/;

/**
 * Parse a user-entered decimal string (e.g. "12.5") into integer base units (12500000n for 6 decimals).
 * Rejects negative numbers, exponents, separators, and more fractional digits than the token supports.
 */
export function parseDecimalToBaseUnits(input: string, decimals: number): bigint {
  const value = input.trim();
  const match = DECIMAL_RE.exec(value);
  if (!match) {
    throw new AmountError(`"${input}" is not a valid amount. Use digits with an optional decimal point, e.g. 1.25`);
  }
  const whole = match[1];
  const fraction = match[2] ?? "";
  if (fraction.length > decimals) {
    throw new AmountError(`Amount has more than ${decimals} decimal places.`);
  }
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0");
}

/** Format integer base units as a canonical decimal string ("12500000" -> "12.5"). */
export function formatBaseUnits(baseUnits: bigint | string, decimals: number): string {
  const units = typeof baseUnits === "string" ? BigInt(baseUnits) : baseUnits;
  if (units < 0n) throw new AmountError("Negative amounts are not supported.");
  const scale = 10n ** BigInt(decimals);
  const whole = units / scale;
  const fraction = (units % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}
