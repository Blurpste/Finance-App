import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { accounts, ANCHOR_SOURCES, balanceAnchors } from "@/db/schema";
import { jsonError, parseJsonBody } from "@/lib/api-utils";
import { calculateLiveBalances } from "@/ledger/balances";

export const dynamic = "force-dynamic";

const CreateAnchorSchema = z.object({
  balanceCents: z
    .number()
    .int()
    .refine((v) => Number.isSafeInteger(v), "balanceCents must be a safe integer"),
  anchoredAt: z
    .string()
    .min(1)
    .refine((v) => Number.isFinite(Date.parse(v)), "Must be a valid ISO-8601 timestamp")
    .optional(),
  source: z.enum(ANCHOR_SOURCES).optional(),
  note: z.string().max(500).nullable().optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const parsed = await parseJsonBody(request, CreateAnchorSchema);
  if (!parsed.ok) return parsed.response;

  const db = getDb();
  const account = db.select().from(accounts).where(eq(accounts.id, id)).get();
  if (!account) {
    return jsonError(`Account not found: ${id}`, 404);
  }

  const data = parsed.data;
  const anchoredAt = data.anchoredAt
    ? new Date(data.anchoredAt).toISOString()
    : new Date().toISOString();

  const anchor = db
    .insert(balanceAnchors)
    .values({
      accountId: account.id,
      balanceCents: data.balanceCents,
      anchoredAt,
      source: data.source ?? "manual",
      note: data.note ?? null,
    })
    .returning()
    .get();

  const summary = calculateLiveBalances(db);
  return NextResponse.json({ anchor, summary }, { status: 201 });
}
