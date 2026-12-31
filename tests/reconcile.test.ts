import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { createDatabase, type FinanceDb } from "@/db";
import { balanceAnchors, transactions, type NewTransaction } from "@/db/schema";
import { seedDatabase } from "@/db/seed";
import { ingestRawEmails } from "@/ingest/router";
import type { RawEmailInput } from "@/ingest/types";
import { calculateLiveBalances, computePeriodCashflow } from "@/ledger/balances";
import {
  businessDaysBetween,
  computeMerchantSimilarity,
  reconcilePendingToPosted,
  reconcileTransactions,
} from "@/ledger/reconcile";

const MIGRATIONS_FOLDER = path.resolve(__dirname, "../drizzle");
const FIXTURES_DIR = path.resolve(__dirname, "./fixtures");

function setupTestDb() {
  const handle = createDatabase(":memory:");
  migrate(handle.db, { migrationsFolder: MIGRATIONS_FOLDER });
  seedDatabase(handle.db, "2026-12-01T00:00:00Z");
  return handle;
}

function makeTxn(overrides: Partial<NewTransaction> & Pick<NewTransaction, "id" | "accountId" | "occurredAt" | "amountCents" | "rawFingerprint" | "rawDescription">): NewTransaction {
  return {
    postedAt: overrides.status === "posted" ? overrides.occurredAt : null,
    status: "pending",
    alertType: "pos",
    isTransfer: 0,
    transferPairId: null,
    rawSource: "email_alert",
    cleanName: null,
    categoryId: null,
    notes: null,
    aiConfidence: null,
    categorizedBy: "unassigned",
    needsReview: 1,
    rawEmailId: null,
    createdAt: overrides.occurredAt,
    updatedAt: overrides.occurredAt,
    ...overrides,
  };
}

function insertTxns(db: FinanceDb, rows: NewTransaction[]): void {
  db.insert(transactions).values(rows).run();
}

function loadFixtureEmail(fileName: string): RawEmailInput {
  const raw = JSON.parse(
    fs.readFileSync(path.join(FIXTURES_DIR, fileName), "utf8")
  ) as { email: RawEmailInput };
  return raw.email;
}

describe("reconciliation helpers", () => {
  it("computes UTC business day distance skipping weekends", () => {
    // Fri Dec 18 -> Mon Dec 21 = 1 business day
    expect(
      businessDaysBetween("2026-12-18T16:00:00Z", "2026-12-21T09:00:00Z")
    ).toBe(1);
    // Thu Dec 17 -> Wed Dec 23 = 4 business days (Fri, Mon, Tue, Wed)
    expect(
      businessDaysBetween("2026-12-17T10:00:00Z", "2026-12-23T10:00:00Z")
    ).toBe(4);
    // Thu Dec 17 -> Thu Dec 24 = 5 business days
    expect(
      businessDaysBetween("2026-12-17T10:00:00Z", "2026-12-24T10:00:00Z")
    ).toBe(5);
  });

  it("scores merchant token similarity accurately", () => {
    expect(
      computeMerchantSimilarity(
        "BISTRO ON MAIN SALT LAKE UT",
        "BISTRO ON MAIN #102 SALT LAKE"
      )
    ).toBeGreaterThanOrEqual(0.5);
    expect(
      computeMerchantSimilarity("SMITHS GROCERY", "SMITHS GROCERY #441 SLC")
    ).toBeGreaterThanOrEqual(0.5);
    expect(
      computeMerchantSimilarity("BISTRO ON MAIN", "DELTA AIR LINES")
    ).toBeLessThan(0.5);
  });
});

describe("pending-to-posted matching & tip settlement", () => {
  it("matches exact pending-to-posted within 5 days and preserves user edits", () => {
    const { db, sqlite } = setupTestDb();
    try {
      insertTxns(db, [
        makeTxn({
          id: "pending-1",
          accountId: "capone_credit_card",
          occurredAt: "2026-12-10T18:00:00Z",
          amountCents: -8437,
          status: "pending",
          alertType: "card_purchase",
          rawDescription: "TRADER JOE S #123 SALT LAKE UT",
          cleanName: "Trader Joe's",
          categoryId: "groceries",
          categorizedBy: "manual",
          needsReview: 0,
          rawFingerprint: "fp-pend-1",
        }),
        makeTxn({
          id: "posted-1",
          accountId: "capone_credit_card",
          occurredAt: "2026-12-14T12:00:00Z",
          postedAt: "2026-12-14T12:00:00Z",
          amountCents: -8437,
          status: "posted",
          alertType: "card_purchase",
          rawSource: "csv_import",
          rawDescription: "TRADER JOE S #123",
          rawFingerprint: "fp-post-1",
        }),
      ]);

      const result = reconcilePendingToPosted(db, "2026-12-15T00:00:00Z");
      expect(result.settledCount).toBe(1);
      expect(result.tipAdjustedCount).toBe(0);

      const rows = db.select().from(transactions).all();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).toBe("pending-1");
      expect(rows[0]?.status).toBe("posted");
      expect(rows[0]?.postedAt).toBe("2026-12-14T12:00:00Z");
      expect(rows[0]?.amountCents).toBe(-8437);
      expect(rows[0]?.cleanName).toBe("Trader Joe's");
      expect(rows[0]?.categoryId).toBe("groceries");
      expect(rows[0]?.needsReview).toBe(0);
    } finally {
      sqlite.close();
    }
  });

  it("updates pending restaurant charge $40.00 to settled $48.00 (120% tip) without duplicating", () => {
    const { db, sqlite } = setupTestDb();
    try {
      insertTxns(db, [
        makeTxn({
          id: "pending-tip",
          accountId: "afcu_classic_checking",
          occurredAt: "2026-12-15T18:42:10Z",
          amountCents: -4000,
          status: "pending",
          alertType: "pos",
          rawDescription: "BISTRO ON MAIN SALT LAKE UT",
          cleanName: "Bistro on Main",
          categoryId: "dining",
          categorizedBy: "manual",
          needsReview: 0,
          rawFingerprint: "fp-tip-pend",
        }),
        makeTxn({
          id: "posted-tip",
          accountId: "afcu_classic_checking",
          occurredAt: "2026-12-17T10:00:00Z",
          postedAt: "2026-12-17T10:00:00Z",
          amountCents: -4800,
          status: "posted",
          alertType: "pos",
          rawSource: "csv_import",
          rawDescription: "BISTRO ON MAIN SALT LAKE UT",
          rawFingerprint: "fp-tip-post",
        }),
      ]);

      const result = reconcileTransactions(db, "2026-12-18T00:00:00Z");
      expect(result.settledCount).toBe(1);
      expect(result.tipAdjustedCount).toBe(1);

      const rows = db.select().from(transactions).all();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).toBe("pending-tip");
      expect(rows[0]?.status).toBe("posted");
      expect(rows[0]?.amountCents).toBe(-4800);
      expect(rows[0]?.cleanName).toBe("Bistro on Main");
      expect(rows[0]?.categoryId).toBe("dining");
      expect(rows[0]?.notes).toContain("Settled from pending $40.00");

      // Re-running reconciliation is idempotent
      const second = reconcileTransactions(db, "2026-12-18T01:00:00Z");
      expect(second.totalReconciled).toBe(0);
    } finally {
      sqlite.close();
    }
  });

  it("does not merge tip variance above 135%, below 100%, or outside window", () => {
    const { db, sqlite } = setupTestDb();
    try {
      insertTxns(db, [
        // Case 1: 150% variance ($40 -> $60) -> must stay separate
        makeTxn({
          id: "p-over",
          accountId: "afcu_classic_checking",
          occurredAt: "2026-12-10T12:00:00Z",
          amountCents: -4000,
          status: "pending",
          rawDescription: "DINER ALPHA",
          rawFingerprint: "fp-over-1",
        }),
        makeTxn({
          id: "s-over",
          accountId: "afcu_classic_checking",
          occurredAt: "2026-12-11T12:00:00Z",
          amountCents: -6000,
          status: "posted",
          rawDescription: "DINER ALPHA",
          rawFingerprint: "fp-over-2",
        }),
        // Case 2: 75% variance ($40 -> $30) -> must stay separate
        makeTxn({
          id: "p-under",
          accountId: "afcu_classic_checking",
          occurredAt: "2026-12-10T12:00:00Z",
          amountCents: -4000,
          status: "pending",
          rawDescription: "CAFE BETA",
          rawFingerprint: "fp-under-1",
        }),
        makeTxn({
          id: "s-under",
          accountId: "afcu_classic_checking",
          occurredAt: "2026-12-11T12:00:00Z",
          amountCents: -3000,
          status: "posted",
          rawDescription: "CAFE BETA",
          rawFingerprint: "fp-under-2",
        }),
        // Case 3: exact match but 6 days apart (> 5 days) -> must stay separate
        makeTxn({
          id: "p-late",
          accountId: "capone_credit_card",
          occurredAt: "2026-12-01T12:00:00Z",
          amountCents: -2500,
          status: "pending",
          rawDescription: "BOOKSTORE GAMMA",
          rawFingerprint: "fp-late-1",
        }),
        makeTxn({
          id: "s-late",
          accountId: "capone_credit_card",
          occurredAt: "2026-12-07T13:00:00Z",
          amountCents: -2500,
          status: "posted",
          rawDescription: "BOOKSTORE GAMMA",
          rawFingerprint: "fp-late-2",
        }),
      ]);

      const result = reconcilePendingToPosted(db);
      expect(result.settledCount).toBe(0);
      expect(db.select().from(transactions).all()).toHaveLength(6);
    } finally {
      sqlite.close();
    }
  });
});

describe("cross-account transfer & autopay pairing", () => {
  it("pairs AFCU -$500 ACH with Capital One +$500 payment and keeps Net Liquid exact", () => {
    const { db, sqlite } = setupTestDb();
    try {
      db.insert(balanceAnchors)
        .values([
          {
            accountId: "afcu_classic_checking",
            balanceCents: 200000,
            anchoredAt: "2026-12-15T00:00:00Z",
            source: "manual",
          },
          {
            accountId: "capone_credit_card",
            balanceCents: 80000,
            anchoredAt: "2026-12-15T00:00:00Z",
            source: "manual",
          },
        ])
        .run();

      const achEmail = loadFixtureEmail("afcu-ach.json");
      const paymentEmail = loadFixtureEmail("capone-payment.json");
      const summary = ingestRawEmails(db, [achEmail, paymentEmail]);

      expect(summary.txnsInserted).toBe(2);
      expect(summary.transfersPaired).toBe(1);

      const rows = db.select().from(transactions).all();
      expect(rows).toHaveLength(2);
      expect(rows[0]?.transferPairId).toBeTruthy();
      expect(rows[0]?.transferPairId).toBe(rows[1]?.transferPairId);
      expect(rows.every((r) => r.isTransfer === 1)).toBe(true);
      expect(rows.every((r) => r.categoryId === "transfer")).toBe(true);

      // Net Liquid before: $2,000 - $800 = $1,200 (120000)
      // Net Liquid after:  $1,500 - $300 = $1,200 (120000)
      const live = calculateLiveBalances(db);
      expect(live.afcuTotalCashCents).toBe(150000);
      expect(live.capitalOneOwedCents).toBe(30000);
      expect(live.netLiquidCents).toBe(120000);

      // Cashflow excludes both legs of the transfer
      const cashflow = computePeriodCashflow(rows);
      expect(cashflow.inflowsCents).toBe(0);
      expect(cashflow.outflowsCents).toBe(0);
      expect(cashflow.excludedTransferCount).toBe(2);

      // Re-running reconcile does not re-pair
      const second = reconcileTransactions(db);
      expect(second.transfersPairedCount).toBe(0);
    } finally {
      sqlite.close();
    }
  });

  it("pairs AFCU ACH and CapOne payment across a weekend (<= 4 business days)", () => {
    const { db, sqlite } = setupTestDb();
    try {
      insertTxns(db, [
        makeTxn({
          id: "ach-fri",
          accountId: "afcu_classic_checking",
          occurredAt: "2026-12-18T14:00:00Z", // Friday
          amountCents: -85000,
          status: "posted",
          alertType: "ach",
          rawDescription: "CAPITAL ONE AUTOPAY",
          rawFingerprint: "fp-ach-fri",
        }),
        makeTxn({
          id: "cap-tue",
          accountId: "capone_credit_card",
          occurredAt: "2026-12-22T12:00:00Z", // Tuesday (2 business days later)
          amountCents: 85000,
          status: "posted",
          alertType: "card_payment",
          rawDescription: "CAPITAL ONE PAYMENT RECEIVED",
          rawFingerprint: "fp-cap-tue",
        }),
      ]);

      const result = reconcileTransactions(db);
      expect(result.transfersPairedCount).toBe(1);

      const ach = db
        .select()
        .from(transactions)
        .where(eq(transactions.id, "ach-fri"))
        .get();
      const cap = db
        .select()
        .from(transactions)
        .where(eq(transactions.id, "cap-tue"))
        .get();
      expect(ach?.transferPairId).toBeTruthy();
      expect(ach?.transferPairId).toBe(cap?.transferPairId);
    } finally {
      sqlite.close();
    }
  });

  it("does not pair unrelated opposite-sign transactions or transfers > 4 business days apart", () => {
    const { db, sqlite } = setupTestDb();
    try {
      insertTxns(db, [
        // Unrelated same-amount ATM withdrawal vs merchant refund
        makeTxn({
          id: "atm-50",
          accountId: "afcu_classic_checking",
          occurredAt: "2026-12-10T12:00:00Z",
          amountCents: -5000,
          status: "posted",
          alertType: "atm",
          rawDescription: "BRANCH ATM #12",
          rawFingerprint: "fp-atm-50",
        }),
        makeTxn({
          id: "pos-refund-50",
          accountId: "capone_credit_card",
          occurredAt: "2026-12-11T12:00:00Z",
          amountCents: 5000,
          status: "posted",
          alertType: "card_purchase",
          rawDescription: "TARGET RETURN",
          rawFingerprint: "fp-ref-50",
        }),
        // Valid transfer keywords but 5 business days apart (Thu -> next Thu)
        makeTxn({
          id: "ach-old",
          accountId: "afcu_classic_checking",
          occurredAt: "2026-12-10T12:00:00Z",
          amountCents: -30000,
          status: "posted",
          alertType: "ach",
          rawDescription: "CAPITAL ONE CRCARDPMT",
          rawFingerprint: "fp-ach-old",
        }),
        makeTxn({
          id: "cap-late",
          accountId: "capone_credit_card",
          occurredAt: "2026-12-17T12:00:00Z",
          amountCents: 30000,
          status: "posted",
          alertType: "card_payment",
          rawDescription: "CAPITAL ONE PAYMENT RECEIVED",
          rawFingerprint: "fp-cap-late",
        }),
      ]);

      const result = reconcileTransactions(db);
      expect(result.transfersPairedCount).toBe(0);
      expect(
        db
          .select()
          .from(transactions)
          .all()
          .every((r) => r.transferPairId === null)
      ).toBe(true);
    } finally {
      sqlite.close();
    }
  });
});
