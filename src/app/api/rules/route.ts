import { asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import {
  categories,
  INSTITUTIONS,
  MATCH_TYPES,
  merchantRules,
  transactions,
} from "@/db/schema";
import { jsonError, parseJsonBody } from "@/lib/api-utils";
import { applyMerchantRules } from "@/ledger/categorize";

export const dynamic = "force-dynamic";

const CreateRuleSchema = z.object({
  institution: z.enum(INSTITUTIONS).nullable().optional(),
  matchType: z.enum(MATCH_TYPES).optional(),
  pattern: z.string().min(1).max(200),
  cleanName: z.string().min(1).max(200),
  categoryId: z.string().min(1),
  isTransfer: z.boolean().optional(),
  priority: z.number().int().min(1).max(10000).optional(),
  backfill: z.boolean().optional(),
});

const BackfillActionSchema = z.object({
  action: z.literal("backfill"),
});

const PostRulesSchema = z.union([BackfillActionSchema, CreateRuleSchema]);

const DeleteRuleSchema = z.object({
  id: z.number().int().positive(),
});

export async function GET() {
  const db = getDb();
  const rules = db
    .select()
    .from(merchantRules)
    .orderBy(asc(merchantRules.priority), asc(merchantRules.id))
    .all();

  return NextResponse.json({ rules });
}

export async function POST(request: Request) {
  const parsed = await parseJsonBody(request, PostRulesSchema);
  if (!parsed.ok) return parsed.response;

  const db = getDb();
  const nowIso = new Date().toISOString();

  const data = parsed.data;
  if ("action" in data) {
    const unreviewedIds = db
      .select({ id: transactions.id })
      .from(transactions)
      .where(eq(transactions.needsReview, 1))
      .all()
      .map((row) => row.id);

    const result =
      unreviewedIds.length > 0
        ? applyMerchantRules(db, { transactionIds: unreviewedIds, nowIso })
        : { totalScanned: 0, ruleMatched: 0, unmatched: [] };

    return NextResponse.json({
      action: "backfill",
      totalScanned: result.totalScanned,
      ruleMatched: result.ruleMatched,
    });
  }

  const category = db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.id, data.categoryId))
    .get();
  if (!category) {
    return jsonError(`Category not found: ${data.categoryId}`, 400);
  }

  const rule = db
    .insert(merchantRules)
    .values({
      institution: data.institution ?? null,
      matchType: data.matchType ?? "contains",
      pattern: data.pattern.trim(),
      cleanName: data.cleanName.trim(),
      categoryId: data.categoryId,
      isTransfer: data.isTransfer ? 1 : 0,
      priority: data.priority ?? 100,
      createdAt: nowIso,
    })
    .returning()
    .get();

  let backfilledCount = 0;
  const url = new URL(request.url);
  if (data.backfill || url.searchParams.get("backfill") === "true") {
    const unreviewedIds = db
      .select({ id: transactions.id })
      .from(transactions)
      .where(eq(transactions.needsReview, 1))
      .all()
      .map((row) => row.id);

    if (unreviewedIds.length > 0) {
      backfilledCount = applyMerchantRules(db, {
        transactionIds: unreviewedIds,
        nowIso,
      }).ruleMatched;
    }
  }

  return NextResponse.json({ rule, backfilledCount }, { status: 201 });
}

export async function DELETE(request: Request) {
  const db = getDb();
  const { searchParams } = new URL(request.url);
  const queryId = searchParams.get("id");

  let ruleId: number;
  if (queryId !== null) {
    const parsedId = Number.parseInt(queryId, 10);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      return jsonError(`Invalid rule id: "${queryId}"`, 400);
    }
    ruleId = parsedId;
  } else {
    const parsed = await parseJsonBody(request, DeleteRuleSchema);
    if (!parsed.ok) return parsed.response;
    ruleId = parsed.data.id;
  }

  const deleted = db
    .delete(merchantRules)
    .where(eq(merchantRules.id, ruleId))
    .returning()
    .get();

  if (!deleted) {
    return jsonError(`Rule not found: ${ruleId}`, 404);
  }

  return NextResponse.json({ deleted });
}
