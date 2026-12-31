import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, gte, gt, lt, lte, or, like, type SQL } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import {
  accounts,
  categories,
  transactions,
  TRANSACTION_STATUSES,
  type Institution,
} from "@/db/schema";
import { jsonError, parseJsonBody } from "@/lib/api-utils";
import { normalizeDescription } from "@/ledger/fingerprint";

export const dynamic = "force-dynamic";

const CreateTransactionSchema = z.object({
  accountId: z.string().min(1),
  occurredAt: z
    .string()
    .min(1)
    .refine((v) => Number.isFinite(Date.parse(v)), "Must be a valid ISO-8601 timestamp"),
  amountCents: z
    .number()
    .int()
    .refine((v) => Number.isSafeInteger(v) && v !== 0, "amountCents must be a non-zero safe integer"),
  rawDescription: z.string().min(1).max(500),
  cleanName: z.string().min(1).max(200).nullable().optional(),
  categoryId: z.string().min(1).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  status: z.enum(TRANSACTION_STATUSES).optional(),
  isTransfer: z.boolean().optional(),
});

export async function GET(request: Request) {
  const db = getDb();
  const { searchParams } = new URL(request.url);

  const q = searchParams.get("q")?.trim();
  const accountId = searchParams.get("accountId")?.trim();
  const institution = searchParams.get("institution")?.trim() as Institution | undefined;
  const categoryId = searchParams.get("categoryId")?.trim();
  const direction = searchParams.get("direction")?.trim();
  const status = searchParams.get("status")?.trim();
  const needsReviewParam = searchParams.get("needsReview")?.trim();
  const from = searchParams.get("from")?.trim();
  const to = searchParams.get("to")?.trim();

  const rawLimit = Number.parseInt(searchParams.get("limit") ?? "200", 10);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(rawLimit, 1), 1000)
    : 200;
  const rawOffset = Number.parseInt(searchParams.get("offset") ?? "0", 10);
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0;

  const conditions: SQL[] = [];

  if (q) {
    const pattern = `%${q}%`;
    const matchCond = or(
      like(transactions.rawDescription, pattern),
      like(transactions.cleanName, pattern),
      like(transactions.notes, pattern)
    );
    if (matchCond) conditions.push(matchCond);
  }

  if (accountId) {
    conditions.push(eq(transactions.accountId, accountId));
  }

  if (institution === "afcu" || institution === "capital_one") {
    conditions.push(eq(accounts.institution, institution));
  }

  if (categoryId) {
    conditions.push(eq(transactions.categoryId, categoryId));
  }

  if (direction === "inflow") {
    conditions.push(gt(transactions.amountCents, 0));
    conditions.push(eq(transactions.isTransfer, 0));
  } else if (direction === "outflow") {
    conditions.push(lt(transactions.amountCents, 0));
    conditions.push(eq(transactions.isTransfer, 0));
  } else if (direction === "transfer") {
    conditions.push(eq(transactions.isTransfer, 1));
  }

  if (status === "pending" || status === "posted") {
    conditions.push(eq(transactions.status, status));
  }

  if (needsReviewParam === "true" || needsReviewParam === "1") {
    conditions.push(eq(transactions.needsReview, 1));
  } else if (needsReviewParam === "false" || needsReviewParam === "0") {
    conditions.push(eq(transactions.needsReview, 0));
  }

  if (from) {
    conditions.push(gte(transactions.occurredAt, from));
  }
  if (to) {
    conditions.push(lte(transactions.occurredAt, to));
  }

  const rows = db
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      accountName: accounts.name,
      institution: accounts.institution,
      accountType: accounts.type,
      occurredAt: transactions.occurredAt,
      postedAt: transactions.postedAt,
      amountCents: transactions.amountCents,
      status: transactions.status,
      alertType: transactions.alertType,
      isTransfer: transactions.isTransfer,
      transferPairId: transactions.transferPairId,
      rawSource: transactions.rawSource,
      rawDescription: transactions.rawDescription,
      cleanName: transactions.cleanName,
      categoryId: transactions.categoryId,
      categoryName: categories.name,
      categoryColor: categories.color,
      categoryKind: categories.kind,
      notes: transactions.notes,
      aiConfidence: transactions.aiConfidence,
      categorizedBy: transactions.categorizedBy,
      needsReview: transactions.needsReview,
      rawEmailId: transactions.rawEmailId,
      createdAt: transactions.createdAt,
      updatedAt: transactions.updatedAt,
    })
    .from(transactions)
    .innerJoin(accounts, eq(transactions.accountId, accounts.id))
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(transactions.occurredAt), desc(transactions.createdAt))
    .limit(limit)
    .offset(offset)
    .all();

  return NextResponse.json({
    transactions: rows,
    limit,
    offset,
    count: rows.length,
  });
}

export async function POST(request: Request) {
  const parsed = await parseJsonBody(request, CreateTransactionSchema);
  if (!parsed.ok) return parsed.response;

  const db = getDb();
  const data = parsed.data;

  const account = db
    .select()
    .from(accounts)
    .where(eq(accounts.id, data.accountId))
    .get();
  if (!account) {
    return jsonError(`Account not found: ${data.accountId}`, 404);
  }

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

  const nowIso = new Date().toISOString();
  const id = randomUUID();
  const status = data.status ?? "posted";
  const rawFingerprint = createHash("sha256")
    .update(
      [
        "manual",
        account.id,
        data.occurredAt,
        String(data.amountCents),
        normalizeDescription(data.rawDescription),
        id,
      ].join("|"),
      "utf8"
    )
    .digest("hex");

  const created = db
    .insert(transactions)
    .values({
      id,
      accountId: account.id,
      occurredAt: new Date(data.occurredAt).toISOString(),
      postedAt:
        status === "posted" ? new Date(data.occurredAt).toISOString() : null,
      amountCents: data.amountCents,
      status,
      alertType: null,
      isTransfer: data.isTransfer ? 1 : 0,
      transferPairId: null,
      rawSource: "manual",
      rawFingerprint,
      rawDescription: data.rawDescription.trim(),
      cleanName: data.cleanName?.trim() ?? data.rawDescription.trim(),
      categoryId: data.categoryId ?? (data.isTransfer ? "transfer" : null),
      notes: data.notes ?? null,
      aiConfidence: 1.0,
      categorizedBy: "manual",
      needsReview: 0,
      rawEmailId: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .returning()
    .get();

  return NextResponse.json({ transaction: created }, { status: 201 });
}
