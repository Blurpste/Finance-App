import { NextResponse } from "next/server";
import type { z } from "zod";
import { normalizeDescription } from "@/ledger/fingerprint";

export function jsonError(message: string, status: number = 400): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

export async function parseJsonBody<T extends z.ZodTypeAny>(
  request: Request,
  schema: T
): Promise<
  | { ok: true; data: z.infer<T> }
  | { ok: false; response: NextResponse }
> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return { ok: false, response: jsonError("Invalid JSON request body", 400) };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Validation failed",
          details: parsed.error.flatten(),
        },
        { status: 400 }
      ),
    };
  }

  return { ok: true, data: parsed.data };
}

/**
 * Generates a sensible case-insensitive substring rule pattern from a raw
 * bank merchant description (stripping trailing store IDs, long digits, etc.).
 */
export function suggestRulePattern(rawDescription: string): string {
  const normalized = normalizeDescription(rawDescription);
  const tokens = normalized
    .split(" ")
    .filter((token) => token.length > 0 && !/^\d+$/.test(token));

  if (tokens.length === 0) {
    return rawDescription.trim().slice(0, 32);
  }

  // Keep up to the first 3 meaningful tokens (usually the merchant brand).
  return tokens.slice(0, 3).join(" ");
}

export function getUtcMonthBounds(month?: string | null): {
  month: string;
  startIso: string;
  endIso: string;
} {
  const now = new Date();
  let year = now.getUTCFullYear();
  let monthIndex = now.getUTCMonth();

  if (month && /^\d{4}-\d{2}$/.test(month)) {
    const [y, m] = month.split("-").map((v) => Number.parseInt(v, 10));
    if (y && m && m >= 1 && m <= 12) {
      year = y;
      monthIndex = m - 1;
    }
  }

  const start = new Date(Date.UTC(year, monthIndex, 1, 0, 0, 0, 0));
  const end = new Date(Date.UTC(year, monthIndex + 1, 1, 0, 0, 0, 0));
  const label = `${year}-${String(monthIndex + 1).padStart(2, "0")}`;

  return {
    month: label,
    startIso: start.toISOString(),
    endIso: end.toISOString(),
  };
}
