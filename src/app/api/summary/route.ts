import { desc, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { categories, rawEmails, syncRuns, transactions } from "@/db/schema";
import { getUtcMonthBounds } from "@/lib/api-utils";
import { calculateLiveBalances, computePeriodCashflow } from "@/ledger/balances";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const db = getDb();
  const { searchParams } = new URL(request.url);
  const { month, startIso, endIso } = getUtcMonthBounds(
    searchParams.get("month")
  );

  const balances = calculateLiveBalances(db);

  const txnRows = db
    .select({
      occurredAt: transactions.occurredAt,
      amountCents: transactions.amountCents,
      isTransfer: transactions.isTransfer,
    })
    .from(transactions)
    .all();

  const cashflow = computePeriodCashflow(txnRows, startIso, endIso);

  const needsReviewCount =
    db
      .select({ count: sql<number>`count(*)` })
      .from(transactions)
      .where(eq(transactions.needsReview, 1))
      .get()?.count ?? 0;

  const needsParserCount =
    db
      .select({ count: sql<number>`count(*)` })
      .from(rawEmails)
      .where(eq(rawEmails.parseStatus, "needs_parser"))
      .get()?.count ?? 0;

  const lastSyncRun =
    db.select().from(syncRuns).orderBy(desc(syncRuns.id)).limit(1).get() ?? null;

  const allCategories = db.select().from(categories).all();

  return NextResponse.json({
    ...balances,
    month,
    cashflow,
    needsReviewCount,
    needsParserCount,
    lastSyncRun,
    categories: allCategories,
  });
}
