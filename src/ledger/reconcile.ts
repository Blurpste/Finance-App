import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { FinanceDb } from "@/db";
import {
  reconciledFingerprints,
  transactions,
  type Transaction,
} from "@/db/schema";
import { parseTimestampMs } from "@/ledger/balances";
import { normalizeDescription } from "@/ledger/fingerprint";

const MS_PER_DAY = 86_400_000;
const EXACT_MATCH_WINDOW_MS = 5 * MS_PER_DAY;
const TIP_MATCH_WINDOW_MS = 4 * MS_PER_DAY;
const MIN_TOKEN_SIMILARITY = 0.5;
const MAX_BUSINESS_DAYS_FOR_TRANSFER = 4;

const TRANSFER_DESCRIPTION_KEYWORDS = [
  "CAPITAL ONE",
  "CAP ONE",
  "CAPONE",
  "CRCARDPMT",
  "CARD PMT",
  "CARD PAYMENT",
  "AUTOPAY",
  "SHARE SAVINGS",
  "STUDENT SAVINGS",
  "CLASSIC CHECKING",
  "TRANSFER",
];

function formatCentsUnsigned(cents: number): string {
  const abs = Math.abs(cents);
  const dollars = Math.trunc(abs / 100);
  const remainder = String(abs % 100).padStart(2, "0");
  return `$${dollars}.${remainder}`;
}

/**
 * Computes merchant similarity in [0, 1] using normalized substring containment
 * or token Jaccard overlap.
 */
export function computeMerchantSimilarity(a: string, b: string): number {
  const normA = normalizeDescription(a);
  const normB = normalizeDescription(b);

  if (!normA || !normB) {
    return 0;
  }
  if (normA === normB) {
    return 1;
  }
  if (normA.includes(normB) || normB.includes(normA)) {
    const shorter = Math.min(normA.length, normB.length);
    const longer = Math.max(normA.length, normB.length);
    return Math.max(MIN_TOKEN_SIMILARITY, shorter / longer);
  }

  const tokensA = new Set(normA.split(" ").filter((t) => t.length > 1));
  const tokensB = new Set(normB.split(" ").filter((t) => t.length > 1));
  if (tokensA.size === 0 || tokensB.size === 0) {
    return 0;
  }

  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) {
      intersection += 1;
    }
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Counts Mon-Fri business days strictly after min(a, b) up to and including max(a, b),
 * evaluated in UTC calendar dates.
 */
export function businessDaysBetween(isoA: string, isoB: string): number {
  const msA = parseTimestampMs(isoA, "occurredAtA");
  const msB = parseTimestampMs(isoB, "occurredAtB");

  const startDate = new Date(Math.min(msA, msB));
  const endDate = new Date(Math.max(msA, msB));

  const cursor = new Date(
    Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate())
  );
  const endDay = new Date(
    Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate())
  );

  let count = 0;
  while (cursor.getTime() < endDay.getTime()) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const dayOfWeek = cursor.getUTCDay();
    if (dayOfWeek !== 0 && dayOfWeek !== 6) {
      count += 1;
    }
  }
  return count;
}

function hasTransferKeyword(description: string): boolean {
  const upper = normalizeDescription(description);
  return TRANSFER_DESCRIPTION_KEYWORDS.some((kw) => upper.includes(kw));
}

function hasTransferSignal(a: Transaction, b: Transaction): boolean {
  if (
    a.isTransfer === 1 ||
    b.isTransfer === 1 ||
    a.alertType === "cross_transfer" ||
    b.alertType === "cross_transfer" ||
    a.alertType === "card_payment" ||
    b.alertType === "card_payment"
  ) {
    return true;
  }
  return (
    hasTransferKeyword(a.rawDescription) || hasTransferKeyword(b.rawDescription)
  );
}

function isTipVarianceMatch(pendingCents: number, postedCents: number): boolean {
  // Both must be outflows (negative) and posted between (100%, 135%] of pending.
  if (pendingCents >= 0 || postedCents >= 0) {
    return false;
  }
  const pendingAbs = -pendingCents;
  const postedAbs = -postedCents;
  return postedAbs > pendingAbs && postedAbs * 100 <= pendingAbs * 135;
}

export interface PendingReconcileResult {
  settledCount: number;
  tipAdjustedCount: number;
}

/**
 * Matches posted transactions against open pending transactions on the same
 * account:
 *  - Exact match within +/-5 days -> promote pending row to posted, preserve
 *    user's cleanName & categoryId, remove duplicate posted row.
 *  - Tip variance (100% < posted <= 135% of pending, integer math) within
 *    +/-4 days -> settle pending row to posted amount, append note, preserve
 *    cleanName & categoryId, remove duplicate posted row.
 */
export function reconcilePendingToPosted(
  db: FinanceDb,
  nowIso: string = new Date().toISOString()
): PendingReconcileResult {
  const pendingRows = db
    .select()
    .from(transactions)
    .where(eq(transactions.status, "pending"))
    .all();

  const postedRows = db
    .select()
    .from(transactions)
    .where(eq(transactions.status, "posted"))
    .all();

  const consumedPendingIds = new Set<string>();
  let settledCount = 0;
  let tipAdjustedCount = 0;

  for (const posted of postedRows) {
    const postedMs = parseTimestampMs(
      posted.postedAt ?? posted.occurredAt,
      "posted.occurredAt"
    );

    let bestMatch: {
      pending: Transaction;
      kind: "exact" | "tip";
      timeDiffMs: number;
      similarity: number;
    } | null = null;

    for (const pending of pendingRows) {
      if (consumedPendingIds.has(pending.id)) continue;
      if (pending.accountId !== posted.accountId) continue;

      const pendingMs = parseTimestampMs(pending.occurredAt, "pending.occurredAt");
      const timeDiffMs = Math.abs(postedMs - pendingMs);
      const similarity = computeMerchantSimilarity(
        pending.rawDescription,
        posted.rawDescription
      );
      if (similarity < MIN_TOKEN_SIMILARITY) continue;

      let kind: "exact" | "tip" | null = null;
      if (
        posted.amountCents === pending.amountCents &&
        timeDiffMs <= EXACT_MATCH_WINDOW_MS
      ) {
        kind = "exact";
      } else if (
        timeDiffMs <= TIP_MATCH_WINDOW_MS &&
        isTipVarianceMatch(pending.amountCents, posted.amountCents)
      ) {
        kind = "tip";
      }

      if (kind === null) continue;

      if (
        bestMatch === null ||
        (bestMatch.kind === "tip" && kind === "exact") ||
        (bestMatch.kind === kind &&
          (timeDiffMs < bestMatch.timeDiffMs ||
            (timeDiffMs === bestMatch.timeDiffMs &&
              similarity > bestMatch.similarity)))
      ) {
        bestMatch = { pending, kind, timeDiffMs, similarity };
      }
    }

    if (bestMatch === null) continue;

    const { pending, kind } = bestMatch;
    consumedPendingIds.add(pending.id);

    const tipNote =
      kind === "tip"
        ? `Settled from pending ${formatCentsUnsigned(pending.amountCents)}`
        : null;
    const nextNotes = tipNote
      ? pending.notes
        ? `${pending.notes}; ${tipNote}`
        : tipNote
      : pending.notes;

    db.transaction((tx) => {
      tx.update(transactions)
        .set({
          amountCents: posted.amountCents,
          status: "posted",
          postedAt: posted.postedAt ?? posted.occurredAt,
          notes: nextNotes,
          updatedAt: nowIso,
        })
        .where(eq(transactions.id, pending.id))
        .run();

      tx.insert(reconciledFingerprints)
        .values({
          rawFingerprint: posted.rawFingerprint,
          targetTransactionId: pending.id,
          mergedAt: nowIso,
        })
        .onConflictDoNothing({ target: reconciledFingerprints.rawFingerprint })
        .run();

      tx.delete(transactions).where(eq(transactions.id, posted.id)).run();
    });

    settledCount += 1;
    if (kind === "tip") {
      tipAdjustedCount += 1;
    }
  }

  return { settledCount, tipAdjustedCount };
}

/**
 * Pairs unlinked opposite-signed transactions across different accounts within
 * 4 business days (e.g. AFCU ACH -$500 <-> Capital One Payment +$500, or
 * Classic Checking <-> Share/Student Savings).
 */
export function pairTransfers(
  db: FinanceDb,
  nowIso: string = new Date().toISOString()
): number {
  const unlinked = db
    .select()
    .from(transactions)
    .where(and(isNull(transactions.transferPairId)))
    .all();

  const pairedIds = new Set<string>();
  let transfersPairedCount = 0;

  for (let i = 0; i < unlinked.length; i += 1) {
    const txnA = unlinked[i]!;
    if (pairedIds.has(txnA.id) || txnA.amountCents === 0) continue;

    let bestPartner: { txnB: Transaction; bizDays: number; priority: number } | null =
      null;

    for (let j = i + 1; j < unlinked.length; j += 1) {
      const txnB = unlinked[j]!;
      if (pairedIds.has(txnB.id)) continue;
      if (txnA.accountId === txnB.accountId) continue;
      if (txnA.amountCents !== -txnB.amountCents) continue;
      if (!hasTransferSignal(txnA, txnB)) continue;

      const bizDays = businessDaysBetween(txnA.occurredAt, txnB.occurredAt);
      if (bizDays > MAX_BUSINESS_DAYS_FOR_TRANSFER) continue;

      const priority =
        txnA.alertType === "cross_transfer" && txnB.alertType === "cross_transfer"
          ? 0
          : txnA.alertType === "card_payment" || txnB.alertType === "card_payment"
            ? 1
            : 2;

      if (
        bestPartner === null ||
        priority < bestPartner.priority ||
        (priority === bestPartner.priority && bizDays < bestPartner.bizDays)
      ) {
        bestPartner = { txnB, bizDays, priority };
      }
    }

    if (bestPartner === null) continue;

    const { txnB } = bestPartner;
    const pairId = randomUUID();

    db.transaction((tx) => {
      tx.update(transactions)
        .set({
          transferPairId: pairId,
          isTransfer: 1,
          categoryId: "transfer",
          updatedAt: nowIso,
        })
        .where(eq(transactions.id, txnA.id))
        .run();

      tx.update(transactions)
        .set({
          transferPairId: pairId,
          isTransfer: 1,
          categoryId: "transfer",
          updatedAt: nowIso,
        })
        .where(eq(transactions.id, txnB.id))
        .run();
    });

    pairedIds.add(txnA.id);
    pairedIds.add(txnB.id);
    transfersPairedCount += 1;
  }

  return transfersPairedCount;
}

export interface ReconcileSummary {
  settledCount: number;
  tipAdjustedCount: number;
  transfersPairedCount: number;
  totalReconciled: number;
}

export function reconcileTransactions(
  db: FinanceDb,
  nowIso: string = new Date().toISOString()
): ReconcileSummary {
  const { settledCount, tipAdjustedCount } = reconcilePendingToPosted(
    db,
    nowIso
  );
  const transfersPairedCount = pairTransfers(db, nowIso);
  return {
    settledCount,
    tipAdjustedCount,
    transfersPairedCount,
    totalReconciled: settledCount + transfersPairedCount,
  };
}
