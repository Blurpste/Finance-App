/**
 * Pure integer-cent formatting and parsing helpers for the UI.
 * Avoids floating-point arithmetic completely (no cents / 100 or dollars * 100).
 */

function addThousandsSeparators(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export interface FormatCentsOptions {
  showSign?: boolean;
  hideDecimalsWhenWhole?: boolean;
}

export function formatCents(
  cents: number,
  options: FormatCentsOptions = {}
): string {
  if (!Number.isSafeInteger(cents)) {
    return "$0.00";
  }

  const negative = cents < 0;
  const abs = Math.abs(cents);
  const dollars = String(Math.trunc(abs / 100));
  const remainder = String(abs % 100).padStart(2, "0");

  const formattedDollars = addThousandsSeparators(dollars);
  const amount =
    options.hideDecimalsWhenWhole && remainder === "00"
      ? `$${formattedDollars}`
      : `$${formattedDollars}.${remainder}`;

  if (negative) {
    return `-${amount}`;
  }
  if (options.showSign && cents > 0) {
    return `+${amount}`;
  }
  return amount;
}

export function centsToDollarInput(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    return "0.00";
  }
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const dollars = Math.trunc(abs / 100);
  const remainder = String(abs % 100).padStart(2, "0");
  return `${negative ? "-" : ""}${dollars}.${remainder}`;
}

/**
 * Parses a dollar input string (e.g. "420.50", "-$1,234.5", "100") strictly
 * into integer cents without floating-point arithmetic. Returns null if invalid.
 */
export function parseDollarsToCents(raw: string): number | null {
  let cleaned = raw.trim();
  if (!cleaned) return null;

  let negative = false;
  if (cleaned.startsWith("(") && cleaned.endsWith(")")) {
    negative = true;
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (cleaned.startsWith("-")) {
    negative = true;
    cleaned = cleaned.slice(1).trim();
  } else if (cleaned.startsWith("+")) {
    cleaned = cleaned.slice(1).trim();
  }
  cleaned = cleaned.replace(/^\$\s*/, "").replace(/,/g, "");

  const match = cleaned.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return null;

  const wholePart = match[1] ?? "0";
  const fracRaw = match[2] ?? "";
  const fracPart = fracRaw.padEnd(2, "0");

  const absCents = Number(wholePart) * 100 + Number(fracPart);
  if (!Number.isSafeInteger(absCents)) return null;

  const result = negative ? -absCents : absCents;
  return Object.is(result, -0) ? 0 : result;
}

export function formatShortDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(ms));
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "Unknown";
  const diffSec = Math.round((Date.now() - ms) / 1000);
  if (diffSec < 60) return "Just now";
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return formatShortDate(iso);
}

export function suggestClientRulePattern(rawDescription: string): string {
  const normalized = rawDescription
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const tokens = normalized
    .split(" ")
    .filter((token) => token.length > 0 && !/^\d+$/.test(token));
  if (tokens.length === 0) {
    return rawDescription.trim().slice(0, 32);
  }
  return tokens.slice(0, 3).join(" ");
}
