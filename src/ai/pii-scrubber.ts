/**
 * Redacts PII (emails, phone numbers, account/card digits, user names, and
 * sensitive tokens) from bank descriptions and alert emails before sending
 * text to any external LLM API (SPEC Section 1 & 7.3).
 */

export interface ScrubPiiOptions {
  /** Additional user names to redact (merged with PII_REDACT_NAMES env var). */
  names?: readonly string[];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolveNamesToRedact(options?: ScrubPiiOptions): string[] {
  const fromEnv = (process.env.PII_REDACT_NAMES ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);

  const fromOptions = (options?.names ?? [])
    .map((name) => name.trim())
    .filter((name) => name.length > 0);

  // Deduplicate case-insensitively and sort longest-first so full names match
  // before shorter individual tokens.
  const seen = new Set<string>();
  const combined: string[] = [];
  for (const name of [...fromOptions, ...fromEnv]) {
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      combined.push(name);
    }
  }
  return combined.sort((a, b) => b.length - a.length);
}

/**
 * Scrubs sensitive fields while preserving dollar amounts, calendar dates,
 * and short (< 4 digit) store/branch identifiers.
 */
export function scrubPII(input: string, options?: ScrubPiiOptions): string {
  let result = input;

  // 1. Protect dollar amounts and dates with temporary placeholders so the
  //    generic >=4-digit redaction pass does not erase them.
  const protectedTokens: string[] = [];
  const protect = (match: string): string => {
    const token = `\u0000P${protectedTokens.length}\u0000`;
    protectedTokens.push(match);
    return token;
  };

  // Dollar amounts (e.g. $40.00, $1,850.25, $12345.00)
  result = result.replace(/\$\s?\d[\d,]*(?:\.\d{1,2})?/g, protect);
  // ISO dates (e.g. 2026-12-15)
  result = result.replace(/\b\d{4}-\d{2}-\d{2}\b/g, protect);
  // US numeric dates (e.g. 12/15/2026 or 12-15-26)
  result = result.replace(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g, protect);

  // 2. Email addresses
  result = result.replace(
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    "[EMAIL]"
  );

  // 3. URL query strings / sensitive auth tokens
  result = result.replace(
    /https?:\/\/[^\s?]+(\?[^\s]+)/gi,
    (fullMatch, query: string) => fullMatch.slice(0, fullMatch.length - query.length) + "?[REDACTED]"
  );
  result = result.replace(
    /\b(token|auth|session|code|secret|ref(?:erence)?)\s*[:=]\s*[A-Za-z0-9_-]{8,}\b/gi,
    "$1=[REDACTED]"
  );

  // 4. Phone numbers (e.g. (801) 555-1234, 801-555-1234, +1 801.555.1234)
  result = result.replace(
    /(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]\d{3}[-.\s]\d{4}\b/g,
    "[PHONE]"
  );

  // 5. SSN-like patterns (123-45-6789)
  result = result.replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[NUM]");

  // 6. Multi-group card/account numbers (e.g. 4111-1111-1111-1234 or 4111 1111 1111 1234)
  result = result.replace(
    /\b\d{4}(?:[-\s]\d{4}){2,3}\b/g,
    "[ACCOUNT]"
  );

  // 7. Masked account / card fragments (e.g. XXXX1234, ****5678, ending in 9876)
  result = result.replace(/\b(?:X{2,}|\*{2,})\d{2,}\b/gi, "[ACCOUNT]");
  result = result.replace(
    /\b((?:ending\s+in|acct(?:\.|ount)?\s*(?:#|no\.?|number)?|card\s*(?:#|no\.?|number)?))\s*[:#]?\s*[X*\d]{3,}\b/gi,
    "$1 [ACCOUNT]"
  );

  // 8. Any remaining digit sequences >= 4 digits (account numbers, ACH trace IDs, etc.)
  result = result.replace(/\d{4,}/g, "[NUM]");

  // 9. Configured user names
  const names = resolveNamesToRedact(options);
  for (const name of names) {
    const pattern = new RegExp(`\\b${escapeRegExp(name)}\\b`, "gi");
    result = result.replace(pattern, "[NAME]");
  }

  // 10. Restore protected dollar amounts and dates
  result = result.replace(/\u0000P(\d+)\u0000/g, (_match, indexStr: string) => {
    const idx = Number.parseInt(indexStr, 10);
    return protectedTokens[idx] ?? "";
  });

  return result;
}
