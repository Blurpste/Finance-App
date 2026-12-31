import { describe, expect, it } from "vitest";
import {
  centsToDollarInput,
  formatCents,
  parseDollarsToCents,
  suggestClientRulePattern,
} from "@/lib/money";

describe("integer-cent UI money utilities", () => {
  it("formats integer cents with commas and optional signs", () => {
    expect(formatCents(0)).toBe("$0.00");
    expect(formatCents(42050)).toBe("$420.50");
    expect(formatCents(185025, { showSign: true })).toBe("+$1,850.25");
    expect(formatCents(-1234567)).toBe("-$12,345.67");
    expect(formatCents(50000, { hideDecimalsWhenWhole: true })).toBe("$500");
  });

  it("parses dollar input strings into exact integer cents with zero float drift", () => {
    expect(parseDollarsToCents("19.99")).toBe(1999);
    expect(parseDollarsToCents("0.10")).toBe(10);
    expect(parseDollarsToCents("0.1")).toBe(10);
    expect(parseDollarsToCents("$1,850.25")).toBe(185025);
    expect(parseDollarsToCents("-420.50")).toBe(-42050);
    expect(parseDollarsToCents("(12.34)")).toBe(-1234);
    expect(parseDollarsToCents("100")).toBe(10000);
    expect(parseDollarsToCents("-0.00")).toBe(0);
    expect(parseDollarsToCents("abc")).toBeNull();
    expect(parseDollarsToCents("12.345")).toBeNull();
  });

  it("converts integer cents to editable dollar input strings", () => {
    expect(centsToDollarInput(42050)).toBe("420.50");
    expect(centsToDollarInput(-505)).toBe("-5.05");
    expect(centsToDollarInput(0)).toBe("0.00");
  });

  it("suggests clean rule patterns without trailing store numbers", () => {
    expect(suggestClientRulePattern("SMITHS GROCERY #441 SLC")).toBe(
      "SMITHS GROCERY SLC"
    );
    expect(suggestClientRulePattern("BISTRO ON MAIN SALT LAKE UT")).toBe(
      "BISTRO ON MAIN"
    );
  });
});
