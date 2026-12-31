import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FinanceDb } from "@/db";
import {
  rawEmails,
  reconciledFingerprints,
  transactions,
  type RawEmailInstitution,
} from "@/db/schema";
import { reconcileTransactions } from "@/ledger/reconcile";
import { afcuParser } from "./parsers/afcu";
import { capitalOneParser } from "./parsers/capital-one";
import type {
  IngestEmailsSummary,
  InstitutionParser,
  RawEmailInput,
  RouteEmailResult,
} from "./types";

const PARSERS: readonly InstitutionParser[] = [afcuParser, capitalOneParser];

/**
 * Non-transaction bank email noise filter (SPEC Section 6.1 step 4).
 * Balance alerts, new statements, payment reminders, maintenance/PIN notices,
 * and marketing promos are immediately marked 'ignored'.
 */
const IGNORED_SUBJECT_OR_BODY_PATTERNS: readonly { pattern: RegExp; reason: string }[] = [
  {
    pattern: /\b(?:daily|weekly|current|low)\s+balance\s+(?:alert|summary|update|notice)\b/i,
    reason: "Balance alert notice",
  },
  {
    pattern: /\b(?:new|your|monthly|online)\s+statement\s+(?:is\s+)?(?:ready|available)\b/i,
    reason: "Statement availability notice",
  },
  {
    pattern: /\bpayment\s+(?:due\s+)?reminder\b|\bminimum\s+payment\s+due\b/i,
    reason: "Payment reminder notice",
  },
  {
    pattern: /\b(?:scheduled\s+maintenance|pin\s+(?:has\s+been\s+)?changed|password\s+(?:has\s+been\s+)?(?:changed|reset)|two-factor|one-time\s+(?:passcode|code)|verification\s+code)\b/i,
    reason: "Account maintenance or security notice",
  },
  {
    pattern: /\b(?:special\s+offer|pre-?approved|earn\s+\d+%\s+apy|bonus\s+cash|refer\s+a\s+friend|promotional)\b/i,
    reason: "Marketing or promotional email",
  },
];

export function matchIgnoredEmail(email: RawEmailInput): string | null {
  const combined = `${email.subject}\n${email.bodyText}`;
  for (const entry of IGNORED_SUBJECT_OR_BODY_PATTERNS) {
    if (entry.pattern.test(combined)) {
      return entry.reason;
    }
  }
  return null;
}

export function detectInstitution(email: RawEmailInput): RawEmailInstitution {
  for (const parser of PARSERS) {
    if (parser.canHandle(email)) {
      return parser.institution;
    }
  }
  return "unknown";
}

export function routeRawEmail(email: RawEmailInput): RouteEmailResult {
  const parser = PARSERS.find((candidate) => candidate.canHandle(email));
  const institution: RawEmailInstitution = parser?.institution ?? "unknown";

  const ignoreReason = matchIgnoredEmail(email);
  if (ignoreReason !== null) {
    return {
      institution,
      parseStatus: "ignored",
      parseError: ignoreReason,
      transactions: [],
    };
  }

  if (!parser) {
    return {
      institution: "unknown",
      parseStatus: "ignored",
      parseError: "Sender did not match any configured institution",
      transactions: [],
    };
  }

  try {
    const result = parser.parse(email);
    if (result.status === "parsed") {
      return {
        institution,
        parseStatus: "parsed",
        parseError: null,
        transactions: result.transactions,
      };
    }
    if (result.status === "ignored") {
      return {
        institution,
        parseStatus: "ignored",
        parseError: result.reason,
        transactions: [],
      };
    }
    // Phase 3 will plug in llm-fallback.ts for needs_parser bank emails.
    return {
      institution,
      parseStatus: "needs_parser",
      parseError: result.reason,
      transactions: [],
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      institution,
      parseStatus: "error",
      parseError: message,
      transactions: [],
    };
  }
}

export interface IngestEmailsOptions {
  /** Re-run parsers even on emails already persisted as parsed/ignored. */
  replay?: boolean;
  /** Run pending->posted reconciliation & transfer pairing after ingestion. */
  runReconcile?: boolean;
  nowIso?: string;
}

/**
 * Persists every scanned email to raw_emails first (so parsing can be replayed
 * offline), routes each email through the institution parsers, inserts
 * transactions idempotently via raw_fingerprint, and optionally runs
 * reconciliation and transfer pairing.
 */
export function ingestRawEmails(
  db: FinanceDb,
  emails: readonly RawEmailInput[],
  options: IngestEmailsOptions = {}
): IngestEmailsSummary {
  const replay = options.replay ?? false;
  const runReconcile = options.runReconcile ?? true;
  const nowIso = options.nowIso ?? new Date().toISOString();

  const summary: IngestEmailsSummary = {
    emailsScanned: emails.length,
    emailsSkippedExisting: 0,
    emailsParsed: 0,
    emailsIgnored: 0,
    emailsNeedsParser: 0,
    emailsErrored: 0,
    txnsInserted: 0,
    txnsSkippedDuplicate: 0,
    txnsReconciled: 0,
    transfersPaired: 0,
  };

  for (const email of emails) {
    const existing = db
      .select({ id: rawEmails.id, parseStatus: rawEmails.parseStatus })
      .from(rawEmails)
      .where(eq(rawEmails.id, email.id))
      .get();

    if (
      existing &&
      !replay &&
      (existing.parseStatus === "parsed" || existing.parseStatus === "ignored")
    ) {
      summary.emailsSkippedExisting += 1;
      continue;
    }

    // Persist raw email BEFORE running parsers so it can be replayed offline.
    db.insert(rawEmails)
      .values({
        id: email.id,
        imapUid: email.imapUid ?? null,
        fromAddress: email.fromAddress,
        subject: email.subject,
        receivedAt: email.receivedAt,
        bodyText: email.bodyText,
        institution: detectInstitution(email),
        parseStatus: "ignored",
        parseError: null,
        processedAt: nowIso,
      })
      .onConflictDoNothing({ target: rawEmails.id })
      .run();

    const routed = routeRawEmail(email);

    db.update(rawEmails)
      .set({
        institution: routed.institution,
        parseStatus: routed.parseStatus,
        parseError: routed.parseError,
        processedAt: nowIso,
      })
      .where(eq(rawEmails.id, email.id))
      .run();

    if (routed.parseStatus === "parsed") {
      summary.emailsParsed += 1;
    } else if (routed.parseStatus === "ignored") {
      summary.emailsIgnored += 1;
    } else if (routed.parseStatus === "needs_parser") {
      summary.emailsNeedsParser += 1;
    } else {
      summary.emailsErrored += 1;
    }

    for (const txn of routed.transactions) {
      const alreadyReconciled = db
        .select({ rawFingerprint: reconciledFingerprints.rawFingerprint })
        .from(reconciledFingerprints)
        .where(eq(reconciledFingerprints.rawFingerprint, txn.rawFingerprint))
        .get();
      if (alreadyReconciled) {
        summary.txnsSkippedDuplicate += 1;
        continue;
      }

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
          notes: null,
          aiConfidence: null,
          categorizedBy: "unassigned",
          needsReview: 1,
          rawEmailId: email.id,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .onConflictDoNothing({ target: transactions.rawFingerprint })
        .returning({ id: transactions.id })
        .all();

      if (inserted.length > 0) {
        summary.txnsInserted += 1;
      } else {
        summary.txnsSkippedDuplicate += 1;
      }
    }
  }

  if (runReconcile) {
    const reconcileResult = reconcileTransactions(db, nowIso);
    summary.txnsReconciled = reconcileResult.totalReconciled;
    summary.transfersPaired = reconcileResult.transfersPairedCount;
  }

  return summary;
}
