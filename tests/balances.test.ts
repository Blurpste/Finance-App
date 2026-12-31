import path from "node:path";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { createDatabase } from "@/db";
import { accounts, balanceAnchors, categories, transactions } from "@/db/schema";
import { DEFAULT_ACCOUNTS, DEFAULT_CATEGORIES, seedDatabase } from "@/db/seed";
import {
  assertIntegerCents,
  calculateLiveBalances,
  computeAccountBalance,
  computeNetFinances,
  computePeriodCashflow,
  getLatestAnchor,
} from "@/ledger/balances";

const MIGRATIONS_FOLDER = path.resolve(__dirname, "../drizzle");

describe("integer-cent validation", () => {
  it("accepts positive, negative, and zero integer cents", () => {
    expect(assertIntegerCents(0, "test")).toBe(0);
    expect(assertIntegerCents(42050, "test")).toBe(42050);
    expect(assertIntegerCents(-1599, "test")).toBe(-1599);
  });

  it("rejects floats, NaN, and Infinity", () => {
    expect(() => assertIntegerCents(12.34, "amount")).toThrow(/safe integer/i);
    expect(() => assertIntegerCents(Number.NaN, "amount")).toThrow(
      /safe integer/i
    );
    expect(() => assertIntegerCents(Number.POSITIVE_INFINITY, "amount")).toThrow(
      /safe integer/i
    );
  });
});

describe("getLatestAnchor", () => {
  it("returns null when no anchors exist", () => {
    expect(getLatestAnchor([])).toBeNull();
  });

  it("selects the anchor with the latest timestamp across timezone offsets", () => {
    const latest = getLatestAnchor([
      {
        id: 1,
        balanceCents: 10000,
        anchoredAt: "2026-12-01T18:00:00Z",
      },
      {
        id: 2,
        balanceCents: 25000,
        // 12:00 -07:00 is 19:00 UTC (later than 18:00Z)
        anchoredAt: "2026-12-01T12:00:00-07:00",
      },
      {
        id: 3,
        balanceCents: 15000,
        anchoredAt: "2026-12-01T17:30:00Z",
      },
    ]);

    expect(latest?.id).toBe(2);
    expect(latest?.balanceCents).toBe(25000);
  });

  it("breaks timestamp ties using the highest anchor id", () => {
    const latest = getLatestAnchor([
      { id: 4, balanceCents: 10000, anchoredAt: "2026-12-10T12:00:00Z" },
      { id: 9, balanceCents: 22222, anchoredAt: "2026-12-10T12:00:00Z" },
      { id: 6, balanceCents: 11111, anchoredAt: "2026-12-10T12:00:00Z" },
    ]);

    expect(latest?.id).toBe(9);
    expect(latest?.balanceCents).toBe(22222);
  });
});

describe("computeAccountBalance", () => {
  it("computes asset balance as anchor + sum(transactions strictly after anchor)", () => {
    const summary = computeAccountBalance(
      {
        id: "afcu_classic_checking",
        institution: "afcu",
        name: "Classic Checking",
        type: "checking",
        isActive: 1,
      },
      [
        {
          id: 1,
          balanceCents: 100000, // $1,000.00
          anchoredAt: "2026-12-15T12:00:00Z",
        },
      ],
      [
        // Before anchor -> ignored
        {
          occurredAt: "2026-12-15T11:59:59Z",
          amountCents: -5000,
          status: "posted",
        },
        // Exactly at anchor -> ignored (strictly > anchored_at)
        {
          occurredAt: "2026-12-15T12:00:00Z",
          amountCents: -2500,
          status: "posted",
        },
        // Same instant in -07:00 offset -> ignored
        {
          occurredAt: "2026-12-15T05:00:00-07:00",
          amountCents: -1000,
          status: "posted",
        },
        // After anchor: direct deposit +$2,500.00
        {
          occurredAt: "2026-12-16T08:00:00Z",
          amountCents: 250000,
          status: "posted",
        },
        // After anchor: pending POS purchase -$42.75
        {
          occurredAt: "2026-12-16T12:30:00Z",
          amountCents: -4275,
          status: "pending",
        },
      ]
    );

    expect(summary.liveBalanceCents).toBe(345725); // $3,457.25
    expect(summary.deltaSinceAnchorCents).toBe(245725);
    expect(summary.postedDeltaSinceAnchorCents).toBe(250000);
    expect(summary.pendingDeltaSinceAnchorCents).toBe(-4275);
    expect(summary.pendingChargesCents).toBe(4275);
    expect(summary.pendingCount).toBe(1);
  });

  it("computes unanchored account from zero using all transactions", () => {
    const summary = computeAccountBalance(
      {
        id: "afcu_share_savings",
        institution: "afcu",
        name: "Share Savings",
        type: "savings",
        isActive: 1,
      },
      [],
      [
        { occurredAt: "2026-12-01T00:00:00Z", amountCents: 50000, status: "posted" },
        { occurredAt: "2026-12-05T00:00:00Z", amountCents: -12500, status: "posted" },
      ]
    );

    expect(summary.anchoredAt).toBeNull();
    expect(summary.anchorBalanceCents).toBe(0);
    expect(summary.liveBalanceCents).toBe(37500);
  });

  it("computes credit card owed as anchor - sum(transactions after anchor)", () => {
    const summary = computeAccountBalance(
      {
        id: "capone_credit_card",
        institution: "capital_one",
        name: "Capital One Credit Card",
        type: "credit_card",
        isActive: 1,
      },
      [
        {
          id: 1,
          balanceCents: 42050, // $420.50 owed
          anchoredAt: "2026-12-10T00:00:00Z",
        },
      ],
      [
        // Before anchor -> ignored
        {
          occurredAt: "2026-12-09T23:59:59Z",
          amountCents: -9900,
          status: "posted",
        },
        // Purchase increases owed: 42050 - (-5000) = 47050
        {
          occurredAt: "2026-12-11T15:00:00Z",
          amountCents: -5000,
          status: "pending",
        },
        // Pending purchase: 47050 - (-1225) = 48275
        {
          occurredAt: "2026-12-12T10:00:00Z",
          amountCents: -1225,
          status: "pending",
        },
        // Payment decreases owed: 48275 - (+10000) = 38275
        {
          occurredAt: "2026-12-13T10:00:00Z",
          amountCents: 10000,
          status: "posted",
        },
        // Refund decreases owed: 38275 - (+2000) = 36275
        {
          occurredAt: "2026-12-14T10:00:00Z",
          amountCents: 2000,
          status: "posted",
        },
      ]
    );

    expect(summary.liveBalanceCents).toBe(36275); // $362.75 owed
    expect(summary.pendingChargesCents).toBe(6225); // $62.25 pending charges
    expect(summary.pendingCount).toBe(2);
  });

  it("handles credit card overpayment as negative owed (credit balance)", () => {
    const summary = computeAccountBalance(
      {
        id: "capone_credit_card",
        institution: "capital_one",
        name: "Capital One Credit Card",
        type: "credit_card",
        isActive: 1,
      },
      [{ balanceCents: 10000, anchoredAt: "2026-12-01T00:00:00Z" }],
      [
        // Paid $250 on a $100 balance -> -$150 owed ($150 credit)
        { occurredAt: "2026-12-02T00:00:00Z", amountCents: 25000, status: "posted" },
      ]
    );

    expect(summary.liveBalanceCents).toBe(-15000);
  });

  it("throws on non-integer transaction amounts", () => {
    expect(() =>
      computeAccountBalance(
        {
          id: "afcu_classic_checking",
          institution: "afcu",
          name: "Classic Checking",
          type: "checking",
          isActive: 1,
        },
        [],
        [{ occurredAt: "2026-12-01T00:00:00Z", amountCents: 19.99, status: "posted" }]
      )
    ).toThrow(/safe integer/i);
  });

  it("throws on invalid ISO timestamps", () => {
    expect(() =>
      computeAccountBalance(
        {
          id: "afcu_classic_checking",
          institution: "afcu",
          name: "Classic Checking",
          type: "checking",
          isActive: 1,
        },
        [],
        [{ occurredAt: "not-a-date", amountCents: -100, status: "posted" }]
      )
    ).toThrow(/ISO-8601/i);
  });
});

describe("computeNetFinances", () => {
  it("computes Net Liquid = (Checking + Share + Student) - CapOne Owed", () => {
    const result = computeNetFinances([
      {
        id: "afcu_classic_checking",
        institution: "afcu",
        name: "Classic Checking",
        type: "checking",
        isActive: 1,
        anchors: [{ balanceCents: 250000, anchoredAt: "2026-12-01T00:00:00Z" }],
        transactions: [
          // Internal transfer to Share Savings (-$200)
          { occurredAt: "2026-12-02T00:00:00Z", amountCents: -20000, status: "posted" },
          // Credit card autopay (-$500)
          { occurredAt: "2026-12-03T00:00:00Z", amountCents: -50000, status: "posted" },
          // Grocery purchase (-$123.45)
          { occurredAt: "2026-12-04T00:00:00Z", amountCents: -12345, status: "pending" },
        ],
      },
      {
        id: "afcu_share_savings",
        institution: "afcu",
        name: "Share Savings",
        type: "savings",
        isActive: 1,
        anchors: [{ balanceCents: 500000, anchoredAt: "2026-12-01T00:00:00Z" }],
        transactions: [
          // Matching transfer from Classic Checking (+$200)
          { occurredAt: "2026-12-02T00:00:00Z", amountCents: 20000, status: "posted" },
        ],
      },
      {
        id: "afcu_student_savings",
        institution: "afcu",
        name: "Student Savings",
        type: "savings",
        isActive: 1,
        anchors: [{ balanceCents: 150000, anchoredAt: "2026-12-01T00:00:00Z" }],
        transactions: [],
      },
      {
        id: "capone_credit_card",
        institution: "capital_one",
        name: "Capital One Credit Card",
        type: "credit_card",
        isActive: 1,
        anchors: [{ balanceCents: 80000, anchoredAt: "2026-12-01T00:00:00Z" }],
        transactions: [
          // Matching autopay (+$500 -> owed becomes $300)
          { occurredAt: "2026-12-03T00:00:00Z", amountCents: 50000, status: "posted" },
          // New pending purchase (-$65.50 -> owed becomes $365.50)
          { occurredAt: "2026-12-05T00:00:00Z", amountCents: -6550, status: "pending" },
        ],
      },
    ]);

    // Checking: 250000 - 20000 - 50000 - 12345 = 167655
    // Share Savings: 500000 + 20000 = 520000
    // Student Savings: 150000
    // AFCU Total Cash: 837655 ($8,376.55)
    // CapOne Owed: 80000 - 50000 + 6550 = 36550 ($365.50)
    // Net Liquid: 837655 - 36550 = 801105 ($8,011.05)
    // Note: starting net = (250000 + 500000 + 150000) - 80000 = 820000
    // Non-transfer spending = 12345 + 6550 = 18895 -> 820000 - 18895 = 801105!
    expect(result.afcuTotalCashCents).toBe(837655);
    expect(result.totalAssetsCents).toBe(837655);
    expect(result.capitalOneOwedCents).toBe(36550);
    expect(result.totalLiabilitiesCents).toBe(36550);
    expect(result.capitalOnePendingChargesCents).toBe(6550);
    expect(result.netLiquidCents).toBe(801105);
  });

  it("excludes inactive accounts from aggregate totals and adds credit balance to net liquid", () => {
    const result = computeNetFinances([
      {
        id: "afcu_classic_checking",
        institution: "afcu",
        name: "Classic Checking",
        type: "checking",
        isActive: 1,
        anchors: [{ balanceCents: 100000, anchoredAt: "2026-12-01T00:00:00Z" }],
        transactions: [],
      },
      {
        id: "old_savings",
        institution: "afcu",
        name: "Old Savings",
        type: "savings",
        isActive: 0,
        anchors: [{ balanceCents: 999999, anchoredAt: "2026-12-01T00:00:00Z" }],
        transactions: [],
      },
      {
        id: "capone_credit_card",
        institution: "capital_one",
        name: "Capital One Credit Card",
        type: "credit_card",
        isActive: 1,
        anchors: [{ balanceCents: 0, anchoredAt: "2026-12-01T00:00:00Z" }],
        transactions: [
          { occurredAt: "2026-12-02T00:00:00Z", amountCents: 5000, status: "posted" },
        ],
      },
    ]);

    expect(result.totalAssetsCents).toBe(100000);
    expect(result.totalLiabilitiesCents).toBe(-5000);
    expect(result.netLiquidCents).toBe(105000);
  });
});

describe("computePeriodCashflow", () => {
  it("excludes internal transfers and computes integer-cent savings", () => {
    const cashflow = computePeriodCashflow(
      [
        { occurredAt: "2026-11-30T23:59:59Z", amountCents: 99999, isTransfer: 0 },
        { occurredAt: "2026-12-01T12:00:00Z", amountCents: 300000, isTransfer: 0 },
        { occurredAt: "2026-12-05T12:00:00Z", amountCents: -85000, isTransfer: 1 },
        { occurredAt: "2026-12-05T13:00:00Z", amountCents: 85000, isTransfer: 1 },
        { occurredAt: "2026-12-10T12:00:00Z", amountCents: -14550, isTransfer: 0 },
        { occurredAt: "2026-12-15T12:00:00Z", amountCents: -5025, isTransfer: 0 },
        { occurredAt: "2027-01-01T00:00:00Z", amountCents: -50000, isTransfer: 0 },
      ],
      "2026-12-01T00:00:00Z",
      "2027-01-01T00:00:00Z"
    );

    expect(cashflow.inflowsCents).toBe(300000);
    expect(cashflow.outflowsCents).toBe(19575);
    expect(cashflow.netSavingsCents).toBe(280425);
    expect(cashflow.excludedTransferCount).toBe(2);
  });
});

describe("SQLite schema, idempotent seed, and DB balance integration", () => {
  it("seeds idempotently without duplicating rows or overwriting user edits", () => {
    const { db, sqlite } = createDatabase(":memory:");
    try {
      migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });

      const first = seedDatabase(db, "2026-12-01T00:00:00Z");
      expect(first.accountsInserted).toBe(DEFAULT_ACCOUNTS.length);
      expect(first.categoriesInserted).toBe(DEFAULT_CATEGORIES.length);

      // Simulate a user renaming an account mask/name
      db.update(accounts)
        .set({ name: "My Checking", mask: "1234" })
        .where(eq(accounts.id, "afcu_classic_checking"))
        .run();

      const second = seedDatabase(db, "2026-12-02T00:00:00Z");
      expect(second.accountsInserted).toBe(0);
      expect(second.categoriesInserted).toBe(0);

      const allAccounts = db.select().from(accounts).all();
      const allCategories = db.select().from(categories).all();
      expect(allAccounts).toHaveLength(4);
      expect(allCategories).toHaveLength(DEFAULT_CATEGORIES.length);

      const edited = allAccounts.find((a) => a.id === "afcu_classic_checking");
      expect(edited?.name).toBe("My Checking");
      expect(edited?.mask).toBe("1234");
    } finally {
      sqlite.close();
    }
  });

  it("calculates live balances directly from Drizzle SQLite tables", () => {
    const { db, sqlite } = createDatabase(":memory:");
    try {
      migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
      seedDatabase(db, "2026-12-01T00:00:00Z");

      db.insert(balanceAnchors)
        .values([
          {
            accountId: "afcu_classic_checking",
            balanceCents: 120000,
            anchoredAt: "2026-12-10T00:00:00Z",
            source: "manual",
            note: "Initial checking balance",
          },
          {
            accountId: "afcu_share_savings",
            balanceCents: 300000,
            anchoredAt: "2026-12-10T00:00:00Z",
            source: "manual",
          },
          {
            accountId: "afcu_student_savings",
            balanceCents: 50000,
            anchoredAt: "2026-12-10T00:00:00Z",
            source: "manual",
          },
          {
            accountId: "capone_credit_card",
            balanceCents: 42050,
            anchoredAt: "2026-12-10T00:00:00Z",
            source: "manual",
          },
        ])
        .run();

      db.insert(transactions)
        .values([
          {
            id: "txn-1",
            accountId: "afcu_classic_checking",
            occurredAt: "2026-12-11T10:00:00Z",
            amountCents: 150000,
            status: "posted",
            alertType: "direct_deposit",
            isTransfer: 0,
            rawSource: "email_alert",
            rawFingerprint: "fp-1",
            rawDescription: "DIRECT DEPOSIT PAYROLL",
            cleanName: "Employer Payroll",
            categoryId: "income_paycheck",
            categorizedBy: "manual",
            needsReview: 0,
            createdAt: "2026-12-11T10:00:00Z",
            updatedAt: "2026-12-11T10:00:00Z",
          },
          {
            id: "txn-2",
            accountId: "capone_credit_card",
            occurredAt: "2026-12-12T18:30:00Z",
            amountCents: -7950,
            status: "pending",
            alertType: "card_purchase",
            isTransfer: 0,
            rawSource: "email_alert",
            rawFingerprint: "fp-2",
            rawDescription: "SMITHS GROCERY #102",
            cleanName: "Smith's",
            categoryId: "groceries",
            categorizedBy: "manual",
            needsReview: 0,
            createdAt: "2026-12-12T18:30:00Z",
            updatedAt: "2026-12-12T18:30:00Z",
          },
          // Pre-anchor transaction must be ignored
          {
            id: "txn-0",
            accountId: "afcu_classic_checking",
            occurredAt: "2026-12-09T12:00:00Z",
            amountCents: -99999,
            status: "posted",
            alertType: "pos",
            isTransfer: 0,
            rawSource: "email_alert",
            rawFingerprint: "fp-0",
            rawDescription: "OLD PURCHASE",
            categorizedBy: "unassigned",
            needsReview: 1,
            createdAt: "2026-12-09T12:00:00Z",
            updatedAt: "2026-12-09T12:00:00Z",
          },
        ])
        .run();

      const live = calculateLiveBalances(db);
      // Checking: 120000 + 150000 = 270000
      // Share: 300000
      // Student: 50000
      // AFCU Cash: 620000
      // CapOne Owed: 42050 + 7950 = 50000 (with $79.50 pending)
      // Net Liquid: 620000 - 50000 = 570000
      expect(live.afcuTotalCashCents).toBe(620000);
      expect(live.capitalOneOwedCents).toBe(50000);
      expect(live.capitalOnePendingChargesCents).toBe(7950);
      expect(live.netLiquidCents).toBe(570000);

      const checking = live.accounts.find(
        (a) => a.accountId === "afcu_classic_checking"
      );
      expect(checking?.liveBalanceCents).toBe(270000);
    } finally {
      sqlite.close();
    }
  });
});
