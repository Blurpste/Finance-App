/**
 * Shared parsing utilities for institution email parsers.
 * All money parsing uses pure integer arithmetic (never floats).
 */

export function extractSenderAddress(fromHeader: string): string {
  const angleMatch = fromHeader.match(/<([^<>]+)>/);
  const candidate = angleMatch?.[1] ?? fromHeader;
  return candidate.trim().toLowerCase();
}

export function extractSenderDomain(fromHeader: string): string | null {
  const addr = extractSenderAddress(fromHeader);
  const atIdx = addr.lastIndexOf("@");
  if (atIdx < 0 || atIdx === addr.length - 1) {
    return null;
  }
  return addr.slice(atIdx + 1).replace(/[>\s]/g, "");
}

export function matchesDomain(domain: string | null, rootDomain: string): boolean {
  if (!domain) return false;
  const lower = domain.toLowerCase();
  const root = rootDomain.toLowerCase();
  return lower === root || lower.endsWith(`.${root}`);
}

/**
 * Parses a positive dollar string (e.g. "$1,850.25", "40.00", "12") into
 * positive integer cents without floating-point arithmetic.
 */
export function parseMoneyToCents(raw: string): number | null {
  const cleaned = raw.trim();
  const match = cleaned.match(/^\$?\s*([\d,]+)(?:\.(\d{1,2}))?$/);
  if (!match) return null;

  const wholePart = (match[1] ?? "").replace(/,/g, "");
  if (!wholePart || !/^\d+$/.test(wholePart)) return null;

  const fracRaw = match[2] ?? "";
  const centsPart = fracRaw.padEnd(2, "0");
  const cents = Number(wholePart) * 100 + Number(centsPart);
  return Number.isSafeInteger(cents) ? cents : null;
}

/**
 * Extracts the first dollar amount following any of the given field labels.
 */
export function extractLabeledAmountCents(
  text: string,
  labels: readonly string[]
): number | null {
  for (const label of labels) {
    const pattern = new RegExp(
      `(?:^|\\n)\\s*${label}\\s*:\\s*\\$?\\s*([\\d,]+(?:\\.\\d{1,2})?)`,
      "i"
    );
    const match = text.match(pattern);
    if (match?.[1]) {
      const cents = parseMoneyToCents(match[1]);
      if (cents !== null && cents > 0) {
        return cents;
      }
    }
  }
  return null;
}

/**
 * Extracts a single-line value following any of the given field labels.
 */
export function extractLabeledLine(
  text: string,
  labels: readonly string[]
): string | null {
  for (const label of labels) {
    const pattern = new RegExp(`(?:^|\\n)\\s*${label}\\s*:\\s*(.+)`, "i");
    const match = text.match(pattern);
    if (match?.[1]) {
      const value = match[1].trim();
      if (value.length > 0) {
        return value;
      }
    }
  }
  return null;
}
