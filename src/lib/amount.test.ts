import { describe, expect, it } from "vitest";
import { formatBaseUnits, parseDecimalToBaseUnits } from "./amount";

describe("exact amount parsing", () => {
  it("parses decimals into integer base units without floating point", () => {
    expect(parseDecimalToBaseUnits("1", 6)).toBe(1_000_000n);
    expect(parseDecimalToBaseUnits("0.1", 6)).toBe(100_000n);
    expect(parseDecimalToBaseUnits("0.000001", 6)).toBe(1n);
    expect(parseDecimalToBaseUnits("12345678.9", 6)).toBe(12_345_678_900_000n);
    // 0.1 + 0.2 style float traps are impossible here
    expect(parseDecimalToBaseUnits("0.3", 6)).toBe(parseDecimalToBaseUnits("0.1", 6) + parseDecimalToBaseUnits("0.2", 6));
  });

  it.each(["", "-1", "1e3", "1,000", ".5", "01", "1.", "abc", "1.0000001"])("rejects %j", (input) => {
    expect(() => parseDecimalToBaseUnits(input, 6)).toThrow();
  });

  it("formats base units canonically", () => {
    expect(formatBaseUnits(1_500_000n, 6)).toBe("1.5");
    expect(formatBaseUnits("1", 6)).toBe("0.000001");
    expect(formatBaseUnits(2_000_000n, 6)).toBe("2");
  });
});
