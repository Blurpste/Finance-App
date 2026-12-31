import { asc, eq, inArray } from "drizzle-orm";
import { scrubPII, type ScrubPiiOptions } from "@/ai/pii-scrubber";
import {
  CategorizationBatchResponseSchema,
  type CategorizationItemInput,
  type CategoryOption,
  type LLMProvider,
} from "@/ai/provider";
import type { FinanceDb } from "@/db";
import {
  accounts,
  categories,
  merchantRules,
  transactions,
  type Institution,
  type MerchantRule,
  type Transaction,
} from "@/db/schema";
import { normalizeDescription } from "@/ledger/fingerprint";

export const AI_CONFIDENCE_THRESHOLD = 0.85;
export const AI_BATCH_SIZE = 20;

export function matchesMerchantRule(
  rawDescription: string,
  institution: Institution | undefined,
  rule: Pick<MerchantRule, "institution" | "matchType" | "pattern">
): boolean {
  if (rule.institution !== null && rule.institution !== institution) {
    return false;
  }

  const trimmedDesc = rawDescription.trim().toLowerCase();
  const normalizedDesc = normalizeDescription(rawDescription).toLowerCase();
  const trimmedPattern = rule.pattern.trim().toLowerCase();
  const normalizedPattern = normalizeDescription(rule.pattern).toLowerCase();

  if (!trimmedPattern) {
    return false;
  }

  switch (rule.matchType) {
    case "exact":
      return (
        trimmedDesc === trimmedPattern ||
        (normalizedPattern.length > 0 && normalizedDesc === normalizedPattern)
      );
    case "contains":
      return (
        trimmedDesc.includes(trimmedPattern) ||
        (normalizedPattern.length > 0 && normalizedDesc.includes(normalizedPattern))
      );
    case "regex":
      try {
        return new RegExp(rule.pattern, "i").test(rawDescription);
      } catch {
        // Ignore malformed user regexes rather than failing categorization.
        return false;
      }
    default:
      return false;
  }
}

export function findMatchingRule(
  rawDescription: string,
  institution: Institution | undefined,
  orderedRules: readonly MerchantRule[]
): MerchantRule | null {
  for (const rule of orderedRules) {
    if (matchesMerchantRule(rawDescription, institution, rule)) {
      return rule;
    }
  }
  return null;
}

export interface CategorizeOptions {
  /** Optional subset of transaction IDs to categorize (defaults to unassigned rows). */
  transactionIds?: readonly string[];
  /** Optional Tier 2 LLM provider (omitted = Tier 1 rules only). */
  provider?: LLMProvider;
  /** Minimum AI confidence required to auto-clear needs_review (default 0.85). */
  confidenceThreshold?: number;
  /** Maximum transactions per LLM batch request (default 20). */
  batchSize?: number;
  pii?: ScrubPiiOptions;
  nowIso?: string;
}

export interface CategorizeSummary {
  totalScanned: number;
  ruleMatched: number;
  aiCategorized: number;
  aiAutoApproved: number;
  aiNeedsReview: number;
  aiInvalidCategory: number;
  llmBatches: number;
  remainingUnassigned: number;
}

/**
 * Applies Tier 1 deterministic merchant_rules to matching unassigned
 * transactions (or a specified set of IDs). Zero latency, zero LLM cost.
 */
export function applyMerchantRules(
  db: FinanceDb,
  options: Pick<CategorizeOptions, "transactionIds" | "nowIso"> = {}
): { totalScanned: number; ruleMatched: number; unmatched: Transaction[] } {
  const nowIso = options.nowIso ?? new Date().toISOString();

  const rules = db
    .select()
    .from(merchantRules)
    .orderBy(asc(merchantRules.priority), asc(merchantRules.id))
    .all();

  const accountRows = db.select().from(accounts).all();
  const accountInstitutionById = new Map<string, Institution>(
    accountRows.map((a) => [a.id, a.institution])
  );

  const candidates =
    options.transactionIds && options.transactionIds.length > 0
      ? db
          .select()
          .from(transactions)
          .where(inArray(transactions.id, [...options.transactionIds]))
          .all()
      : db
          .select()
          .from(transactions)
          .where(eq(transactions.categorizedBy, "unassigned"))
          .all();

  let ruleMatched = 0;
  const unmatched: Transaction[] = [];

  for (const txn of candidates) {
    const institution = accountInstitutionById.get(txn.accountId);
    const rule = findMatchingRule(txn.rawDescription, institution, rules);
    if (!rule) {
      unmatched.push(txn);
      continue;
    }

    db.update(transactions)
      .set({
        cleanName: rule.cleanName,
        categoryId: rule.categoryId,
        isTransfer: rule.isTransfer,
        categorizedBy: "rule",
        aiConfidence: 1.0,
        needsReview: 0,
        updatedAt: nowIso,
      })
      .where(eq(transactions.id, txn.id))
      .run();

    ruleMatched += 1;
  }

  return { totalScanned: candidates.length, ruleMatched, unmatched };
}

/**
 * Two-tier categorization pipeline (SPEC Section 7.3):
 *   Tier 1: Deterministic merchant_rules (bypasses LLM completely on match)
 *   Tier 2: Batched LLM structured output with PII scrubbing & confidence gate
 */
export async function categorizeTransactions(
  db: FinanceDb,
  options: CategorizeOptions = {}
): Promise<CategorizeSummary> {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const threshold = options.confidenceThreshold ?? AI_CONFIDENCE_THRESHOLD;
  const batchSize = options.batchSize ?? AI_BATCH_SIZE;

  if (!Number.isInteger(batchSize) || batchSize <= 0) {
    throw new Error(`batchSize must be a positive integer, received ${batchSize}`);
  }

  const tier1 = applyMerchantRules(db, {
    transactionIds: options.transactionIds,
    nowIso,
  });

  const summary: CategorizeSummary = {
    totalScanned: tier1.totalScanned,
    ruleMatched: tier1.ruleMatched,
    aiCategorized: 0,
    aiAutoApproved: 0,
    aiNeedsReview: 0,
    aiInvalidCategory: 0,
    llmBatches: 0,
    remainingUnassigned: tier1.unmatched.length,
  };

  if (!options.provider || tier1.unmatched.length === 0) {
    return summary;
  }

  const categoryRows = db.select().from(categories).all();
  const categoryOptions: CategoryOption[] = categoryRows.map((c) => ({
    id: c.id,
    name: c.name,
    kind: c.kind,
  }));
  const validCategoryIds = new Set(categoryRows.map((c) => c.id));
  const fallbackCategoryId = validCategoryIds.has("uncategorized")
    ? "uncategorized"
    : null;

  const accountRows = db.select().from(accounts).all();
  const accountById = new Map(accountRows.map((a) => [a.id, a]));

  const pendingById = new Map<string, Transaction>(
    tier1.unmatched.map((t) => [t.id, t])
  );

  for (let i = 0; i < tier1.unmatched.length; i += batchSize) {
    const chunk = tier1.unmatched.slice(i, i + batchSize);
    const requestItems: CategorizationItemInput[] = chunk.map((txn) => {
      const account = accountById.get(txn.accountId);
      return {
        id: txn.id,
        sanitizedDescription: scrubPII(txn.rawDescription, options.pii),
        amountCents: txn.amountCents,
        accountType: account?.type ?? "checking",
        alertType: txn.alertType,
      };
    });

    const rawResponse = await options.provider.categorizeTransactions(
      requestItems,
      categoryOptions
    );

    // Strictly validate with Zod even for custom/mocked providers.
    const validated = CategorizationBatchResponseSchema.parse(rawResponse);
    summary.llmBatches += 1;

    const requestedIds = new Set(chunk.map((t) => t.id));

    for (const item of validated) {
      if (!requestedIds.has(item.id)) {
        continue;
      }
      const existingTxn = pendingById.get(item.id);
      if (!existingTxn) {
        continue;
      }

      if (!validCategoryIds.has(item.category_id)) {
        db.update(transactions)
          .set({
            categoryId: fallbackCategoryId,
            aiConfidence: item.confidence,
            needsReview: 1,
            updatedAt: nowIso,
          })
          .where(eq(transactions.id, item.id))
          .run();
        summary.aiInvalidCategory += 1;
        summary.aiNeedsReview += 1;
        continue;
      }

      const autoApprove = item.confidence >= threshold;

      db.update(transactions)
        .set({
          cleanName: item.clean_name,
          categoryId: item.category_id,
          isTransfer: existingTxn.isTransfer === 1 || item.is_transfer ? 1 : 0,
          aiConfidence: item.confidence,
          categorizedBy: "ai",
          needsReview: autoApprove ? 0 : 1,
          updatedAt: nowIso,
        })
        .where(eq(transactions.id, item.id))
        .run();

      summary.aiCategorized += 1;
      summary.remainingUnassigned -= 1;
      if (autoApprove) {
        summary.aiAutoApproved += 1;
      } else {
        summary.aiNeedsReview += 1;
      }
    }
  }

  return summary;
}
