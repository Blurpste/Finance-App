import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { scrubPII, type ScrubPiiOptions } from "@/ai/pii-scrubber";
import {
  ExtractedEmailTransactionSchema,
  type LLMProvider,
} from "@/ai/provider";
import type { FinanceDb } from "@/db";
import {
  rawEmails,
  transactions,
  type AlertType,
  type Institution,
  type RawEmailInstitution,
} from "@/db/schema";
import { createEmailFingerprint } from "@/ledger/fingerprint";
import type { NormalizedTransaction, RawEmailInput } from "../types";

export interface LlmFallbackOptions {
  institution?: RawEmailInstitution;
  pii?: ScrubPiiOptions;
  nowIso?: string;
}

export type LlmFallbackResult =
  | {
      status: "extracted";
      /** Always remains 'needs_parser' so user sees banner to add a regex fixture. */
      parseStatus: "needs_parser";
      needsReview: true;
      transaction: NormalizedTransaction;
      confidence: number | null;
    }
  | {
      status: "no_extraction";
      parseStatus: "needs_parser";
      reason: string;
    };

function inferInstitution(
  accountId: string,
  hint?: RawEmailInstitution
): Institution {
  if (hint === "afcu" || hint === "capital_one") {
    return hint;
  }
  return accountId === "capone_credit_card" ? "capital_one" : "afcu";
}

function inferDefaultAlertType(
  accountId: string,
  direction: "inflow" | "outflow"
): AlertType {
  if (accountId === "capone_credit_card") {
    return direction === "inflow" ? "card_payment" : "card_purchase";
  }
  return direction === "inflow" ? "direct_deposit" : "pos";
}

function normalizeOccurredAt(candidate: string, fallbackIso: string): string {
  const parsed = Date.parse(candidate);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallbackIso;
}

/**
 * Fallback structured extractor for bank alert emails that deterministic
 * regexes could not parse. Always scrubs PII before calling the LLM and
 * keeps raw_emails.parse_status = 'needs_parser' so the user is prompted to
 * add a deterministic parser fixture (SPEC Section 6.2).
 */
export async function extractTransactionWithLlmFallback(
  email: RawEmailInput,
  provider: LLMProvider,
  options: LlmFallbackOptions = {}
): Promise<LlmFallbackResult> {
  if (!provider.extractTransactionFromEmail) {
    return {
      status: "no_extraction",
      parseStatus: "needs_parser",
      reason: `LLM provider "${provider.name}" does not support email extraction`,
    };
  }

  const institutionHint = options.institution ?? "unknown";
  const sanitizedSubject = scrubPII(email.subject, options.pii);
  const sanitizedBody = scrubPII(email.bodyText, options.pii);

  try {
    const rawExtracted = await provider.extractTransactionFromEmail({
      institution: institutionHint,
      sanitizedSubject,
      sanitizedBody,
      receivedAt: email.receivedAt,
    });

    if (rawExtracted === null) {
      return {
        status: "no_extraction",
        parseStatus: "needs_parser",
        reason: "LLM could not find a transaction in email body",
      };
    }

    const extracted = ExtractedEmailTransactionSchema.parse(rawExtracted);
    const institution = inferInstitution(extracted.account_id, institutionHint);
    const amountCents =
      extracted.direction === "inflow"
        ? extracted.amount_cents
        : -extracted.amount_cents;
    const occurredAt = normalizeOccurredAt(
      extracted.occurred_at,
      email.receivedAt
    );
    const alertType =
      extracted.alert_type ??
      inferDefaultAlertType(extracted.account_id, extracted.direction);

    const status =
      alertType === "pos" || alertType === "card_purchase"
        ? "pending"
        : "posted";

    const transaction: NormalizedTransaction = {
      accountId: extracted.account_id,
      institution,
      occurredAt,
      postedAt: status === "posted" ? occurredAt : null,
      amountCents,
      status,
      alertType,
      isTransfer: alertType === "cross_transfer",
      rawSource: "email_alert",
      rawDescription: scrubPII(extracted.raw_description, options.pii),
      rawEmailId: email.id,
      rawFingerprint: createEmailFingerprint({
        institution,
        accountId: extracted.account_id,
        rawEmailId: email.id,
        amountCents,
      }),
    };

    return {
      status: "extracted",
      parseStatus: "needs_parser",
      needsReview: true,
      transaction,
      confidence: extracted.confidence ?? null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      status: "no_extraction",
      parseStatus: "needs_parser",
      reason: `LLM fallback extraction failed: ${message}`,
    };
  }
}

export interface IngestFallbackSummary {
  result: LlmFallbackResult;
  txnInserted: boolean;
}

/**
 * Runs LLM fallback extraction on an email, persists the transaction
 * idempotently with needs_review = 1, and keeps raw_emails.parse_status as
 * 'needs_parser'.
 */
export async function ingestWithLlmFallback(
  db: FinanceDb,
  email: RawEmailInput,
  provider: LLMProvider,
  options: LlmFallbackOptions = {}
): Promise<IngestFallbackSummary> {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const result = await extractTransactionWithLlmFallback(email, provider, options);

  // Ensure raw email row exists and stays flagged 'needs_parser'.
  db.insert(rawEmails)
    .values({
      id: email.id,
      imapUid: email.imapUid ?? null,
      fromAddress: email.fromAddress,
      subject: email.subject,
      receivedAt: email.receivedAt,
      bodyText: email.bodyText,
      institution: options.institution ?? "unknown",
      parseStatus: "needs_parser",
      parseError:
        result.status === "extracted"
          ? "Extracted via LLM fallback; add deterministic regex fixture"
          : result.reason,
      processedAt: nowIso,
    })
    .onConflictDoNothing({ target: rawEmails.id })
    .run();

  db.update(rawEmails)
    .set({
      parseStatus: "needs_parser",
      parseError:
        result.status === "extracted"
          ? "Extracted via LLM fallback; add deterministic regex fixture"
          : result.reason,
      processedAt: nowIso,
    })
    .where(eq(rawEmails.id, email.id))
    .run();

  if (result.status !== "extracted") {
    return { result, txnInserted: false };
  }

  const txn = result.transaction;
  const inserted = db
    .insert(transactions)
    .values({
      id: randomUUID(),
      accountId: txn.accountId,
      occurredAt: txn.occurredAt,
      postedAt: txn.postedAt ?? null,
      amountCents: txn.amountCents,
      status: txn.status,
      alertType: txn.alertType,
      isTransfer: txn.isTransfer ? 1 : 0,
      transferPairId: null,
      rawSource: txn.rawSource,
      rawFingerprint: txn.rawFingerprint,
      rawDescription: txn.rawDescription,
      cleanName: null,
      categoryId: txn.isTransfer ? "transfer" : null,
      notes: "Extracted via LLM fallback (needs parser fixture)",
      aiConfidence: result.confidence,
      categorizedBy: "unassigned",
      needsReview: 1,
      rawEmailId: email.id,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .onConflictDoNothing({ target: transactions.rawFingerprint })
    .returning({ id: transactions.id })
    .all();

  return { result, txnInserted: inserted.length > 0 };
}
