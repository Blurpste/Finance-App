import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import {
  accounts,
  categories,
  INSTITUTIONS,
  MATCH_TYPES,
  merchantRules,
  transactions,
} from "@/db/schema";
import { jsonError, parseJsonBody, suggestRulePattern } from "@/lib/api-utils";
import { applyMerchantRules } from "@/ledger/categorize";

export const dynamic = "force-dynamic";

const CreateRuleOptionSchema = z.object({
  pattern: z.string().min(1).max(200).optional(),
  matchType: z.enum(MATCH_TYPES).optional(),
  institution: z.enum(INSTITUTIONS).nullable().optional(),
  priority: z.number().int().min(1).max(10000).optional(),
});

const PatchTransactionSchema = z.object({
  cleanName: z.string().min(1).max(200).nullable().optional(),
  categoryId: z.string().min(1).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  isTransfer: z.boolean().optional(),
  needsReview: z.boolean().optional(),
  approve: z.boolean().optional(),
  transferPairId: z.string().min(1).nullable().optional(),
  unlinkTransfer: z.boolean().optional(),
  applyRuleToSimilar: z.boolean().optional(),
  createRule: CreateRuleOptionSchema.optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const parsed = await parseJsonBody(request, PatchTransactionSchema);
  if (!parsed.ok) return parsed.response;

  const db = getDb();
  const existing = db
    .select()
    .from(transactions)
    .where(eq(transactions.id, id))
    .get();

  if (!existing) {
    return jsonError(`Transaction not found: ${id}`, 404);
  }

  const data = parsed.data;
  const nowIso = new Date().toISOString();

  if (data.categoryId) {
    const category = db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.id, data.categoryId))
      .get();
    if (!category) {
      return jsonError(`Category not found: ${data.categoryId}`, 400);
    }
  }

  if (data.unlinkTransfer && existing.transferPairId) {
    db.update(transactions)
      .set({
        transferPairId: null,
        isTransfer: 0,
        updatedAt: nowIso,
      })
      .where(eq(transactions.transferPairId, existing.transferPairId))
      .run();
  }

  const nextCleanName =
    data.cleanName !== undefined ? data.cleanName : existing.cleanName;
  const nextCategoryId =
    data.categoryId !== undefined
      ? data.categoryId
      : data.isTransfer
        ? "transfer"
        : existing.categoryId;
  const nextIsTransfer =
    data.isTransfer !== undefined
      ? data.isTransfer
        ? 1
        : 0
      : data.unlinkTransfer
        ? 0
        : existing.isTransfer;
  const nextNeedsReview =
    data.approve === true
      ? 0
      : data.needsReview !== undefined
        ? data.needsReview
          ? 1
          : 0
        : existing.needsReview;

  const isManualEdit =
    data.approve === true ||
    data.cleanName !== undefined ||
    data.categoryId !== undefined ||
    data.isTransfer !== undefined;

  const updated = db
    .update(transactions)
    .set({
      cleanName: nextCleanName,
      categoryId: nextCategoryId,
      notes: data.notes !== undefined ? data.notes : existing.notes,
      isTransfer: nextIsTransfer,
      transferPairId: data.unlinkTransfer
        ? null
        : data.transferPairId !== undefined
          ? data.transferPairId
          : existing.transferPairId,
      needsReview: nextNeedsReview,
      categorizedBy: isManualEdit ? "manual" : existing.categorizedBy,
      aiConfidence: isManualEdit ? 1.0 : existing.aiConfidence,
      updatedAt: nowIso,
    })
    .where(eq(transactions.id, id))
    .returning()
    .get();

  let ruleCreated = null;
  let backfilledCount = 0;

  if (data.createRule || data.applyRuleToSimilar) {
    const ruleCleanName = nextCleanName?.trim();
    if (!ruleCleanName || !nextCategoryId) {
      return jsonError(
        "Creating a rule requires both cleanName and categoryId",
        400
      );
    }

    const account = db
      .select({ institution: accounts.institution })
      .from(accounts)
      .where(eq(accounts.id, existing.accountId))
      .get();

    const pattern =
      data.createRule?.pattern?.trim() ||
      suggestRulePattern(existing.rawDescription);

    ruleCreated = db
      .insert(merchantRules)
      .values({
        institution:
          data.createRule?.institution !== undefined
            ? data.createRule.institution
            : (account?.institution ?? null),
        matchType: data.createRule?.matchType ?? "contains",
        pattern,
        cleanName: ruleCleanName,
        categoryId: nextCategoryId,
        isTransfer: nextIsTransfer,
        priority: data.createRule?.priority ?? 100,
        createdAt: nowIso,
      })
      .returning()
      .get();

    // Backfill all other unreviewed transactions matching the new rule.
    const unreviewedIds = db
      .select({ id: transactions.id })
      .from(transactions)
      .where(and(eq(transactions.needsReview, 1)))
      .all()
      .map((row) => row.id)
      .filter((rowId) => rowId !== id);

    if (unreviewedIds.length > 0) {
      const backfillResult = applyMerchantRules(db, {
        transactionIds: unreviewedIds,
        nowIso,
      });
      backfilledCount = backfillResult.ruleMatched;
    }
  }

  return NextResponse.json({
    transaction: updated,
    ruleCreated,
    backfilledCount,
  });
}
