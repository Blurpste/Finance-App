import { createHash } from "node:crypto";
import type { Institution } from "@/db/schema";
import { assertIntegerCents } from "@/ledger/balances";

function sha256Hex(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

/**
 * Normalizes a bank merchant description for deterministic fingerprinting
 * and fuzzy token matching during reconciliation.
 */
export function normalizeDescription(description: string): string {
  return description
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface EmailFingerprintInput {
  institution: Institution;
  accountId: string;
  rawEmailId: string;
  amountCents: number;
}

/**
 * Deterministic SHA-256 fingerprint for email-alert transactions:
 * sha256(institution + '|' + account_id + '|' + raw_email_id + '|' + amount_cents)
 */
export function createEmailFingerprint(input: EmailFingerprintInput): string {
  assertIntegerCents(input.amountCents, "amountCents");
  const payload = [
    input.institution,
    input.accountId,
    input.rawEmailId,
    String(input.amountCents),
  ].join("|");
  return sha256Hex(payload);
}

export interface CsvFingerprintInput {
  institution: Institution;
  accountId: string;
  /** YYYY-MM-DD calendar date. */
  dateYyyyMmDd: string;
  amountCents: number;
  rawDescription: string;
  /** 0-based index for identical transactions occurring on the same day. */
  occurrenceIndexSameDay: number;
}

/**
 * Deterministic SHA-256 fingerprint for CSV/QFX statement imports:
 * sha256(institution + '|' + account_id + '|' + yyyy_mm_dd + '|' + amount_cents + '|' + normalized_description + '|' + occurrence_index_same_day)
 */
export function createCsvFingerprint(input: CsvFingerprintInput): string {
  assertIntegerCents(input.amountCents, "amountCents");
  assertIntegerCents(input.occurrenceIndexSameDay, "occurrenceIndexSameDay");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.dateYyyyMmDd)) {
    throw new Error(
      `dateYyyyMmDd must be YYYY-MM-DD, received "${input.dateYyyyMmDd}"`
    );
  }
  const normalized = normalizeDescription(input.rawDescription);
  const payload = [
    input.institution,
    input.accountId,
    input.dateYyyyMmDd,
    String(input.amountCents),
    normalized,
    String(input.occurrenceIndexSameDay),
  ].join("|");
  return sha256Hex(payload);
}
