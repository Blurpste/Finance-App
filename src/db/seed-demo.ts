import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { createCsvFingerprint } from "@/ledger/fingerprint";
import { createDatabase, resolveDatabasePath, type FinanceDb } from "./index";
import {
  balanceAnchors,
  merchantRules,
  rawEmails,
  reconciledFingerprints,
  syncRuns,
  transactions,
  type NewTransaction,
} from "./schema";
import { seedDatabase } from "./seed";

export interface DemoSeedOptions {
  /** Overwrite an existing non-empty database with fresh demo data. */
  force?: boolean;
  /** Reference clock for generating relative 2-3 month history. */
  now?: Date;
}

export interface DemoSeedResult {
  accountsInserted: number;
  categoriesInserted: number;
  anchorsInserted: number;
  rulesInserted: number;
  transactionsInserted: number;
  needsReviewCount: number;
  rawEmailsInserted: number;
}

function isoDateInMonth(
  base: Date,
  monthOffset: number,
  dayOfMonth: number,
  hourUtc: number = 14
): string {
  const year = base.getUTCFullYear();
  const month = base.getUTCMonth() + monthOffset;
  const maxDayInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const safeCap =
    monthOffset === 0
      ? Math.min(maxDayInMonth, base.getUTCDate())
      : maxDayInMonth;
  const day = Math.max(1, Math.min(dayOfMonth, safeCap));
  return new Date(Date.UTC(year, month, day, hourUtc, 0, 0, 0)).toISOString();
}

function demoTxn(
  params: Omit<NewTransaction, "createdAt" | "updatedAt"> & {
    createdAt?: string;
    updatedAt?: string;
  }
): NewTransaction {
  return {
    createdAt: params.createdAt ?? params.occurredAt,
    updatedAt: params.updatedAt ?? params.occurredAt,
    ...params,
  };
}

/**
 * Seeds a completely fictional, self-contained demo dataset spanning ~3 months:
 *  - Verified starting balance anchors across all 4 accounts
 *  - Categorized income & expenses across AFCU and Capital One
 *  - Two matched transfer pairs (savings transfer + credit card autopay)
 *  - Pending-vs-posted scenarios (settled tip adjustment + open pending charges)
 *  - 4 items in needs_review (including 2 sibling merchants for rule backfill)
 *  - 5 Tier 1 merchant rules
 *  - 1 anonymized needs_parser email for the /import inspector
 *
 * Safety: refuses to run if the database already contains transactions unless
 * `{ force: true }` is explicitly passed.
 */
export function seedDemoDatabase(
  db: FinanceDb,
  options: DemoSeedOptions = {}
): DemoSeedResult {
  const force = options.force ?? false;
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();

  const existingCount =
    db
      .select({ count: sql<number>`count(*)` })
      .from(transactions)
      .get()?.count ?? 0;

  if (existingCount > 0 && !force) {
    throw new Error(
      `Refusing to seed demo data: target database already contains ${existingCount} transaction(s). ` +
        `Point DATABASE_PATH at a separate file (e.g. DATABASE_PATH=./data/demo.db) or pass --force to replace all demo tables.`
    );
  }

  if (force) {
    db.transaction((tx) => {
      tx.delete(reconciledFingerprints).run();
      tx.delete(transactions).run();
      tx.delete(balanceAnchors).run();
      tx.delete(merchantRules).run();
      tx.delete(rawEmails).run();
      tx.delete(syncRuns).run();
    });
  }

  const baseSeed = seedDatabase(db, nowIso);

  // Anchor at the start of the 3-month window so every demo transaction flows
  // naturally into live computed balances.
  const anchorAt = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1, 0, 0, 0, 0)
  ).toISOString();

  const anchorRows = [
    {
      accountId: "afcu_classic_checking",
      balanceCents: 245000, // $2,450.00
      anchoredAt: anchorAt,
      source: "manual" as const,
      note: "Demo starting balance",
    },
    {
      accountId: "afcu_share_savings",
      balanceCents: 680000, // $6,800.00
      anchoredAt: anchorAt,
      source: "manual" as const,
      note: "Demo starting balance",
    },
    {
      accountId: "afcu_student_savings",
      balanceCents: 195000, // $1,950.00
      anchoredAt: anchorAt,
      source: "manual" as const,
      note: "Demo starting balance",
    },
    {
      accountId: "capone_credit_card",
      balanceCents: 42000, // $420.00 owed
      anchoredAt: anchorAt,
      source: "manual" as const,
      note: "Demo starting balance owed",
    },
  ];
  db.insert(balanceAnchors).values(anchorRows).run();

  const ruleRows = [
    {
      institution: "afcu" as const,
      matchType: "contains" as const,
      pattern: "NORTHWIND PAYROLL",
      cleanName: "Northwind Payroll",
      categoryId: "income_paycheck",
      isTransfer: 0,
      priority: 10,
      createdAt: nowIso,
    },
    {
      institution: "afcu" as const,
      matchType: "contains" as const,
      pattern: "OAKRIDGE APTS",
      cleanName: "Oakridge Apartments",
      categoryId: "housing",
      isTransfer: 0,
      priority: 20,
      createdAt: nowIso,
    },
    {
      institution: null,
      matchType: "contains" as const,
      pattern: "CITY FIBER",
      cleanName: "City Fiber Internet",
      categoryId: "utilities",
      isTransfer: 0,
      priority: 30,
      createdAt: nowIso,
    },
    {
      institution: null,
      matchType: "contains" as const,
      pattern: "STREAMBOX",
      cleanName: "Streambox Plus",
      categoryId: "subscriptions",
      isTransfer: 0,
      priority: 40,
      createdAt: nowIso,
    },
    {
      institution: null,
      matchType: "contains" as const,
      pattern: "BLUEBIRD COFFEE",
      cleanName: "Bluebird Coffee",
      categoryId: "dining",
      isTransfer: 0,
      priority: 50,
      createdAt: nowIso,
    },
  ];
  db.insert(merchantRules).values(ruleRows).run();

  const unparsedEmailId = "<demo-needs-parser-001@example-bank.test>";
  db.insert(rawEmails)
    .values({
      id: unparsedEmailId,
      imapUid: 9001,
      fromAddress: "Example Credit Union <alerts@example-bank.test>",
      subject: "Sample Unrecognized Alert Format",
      receivedAt: isoDateInMonth(now, 0, 12, 16),
      bodyText:
        "Example Bank Notice\nA new external payment instruction was created.\nAccount: CLASSIC CHECKING (XXXX0000)\nTotal: $19.95\nPayee: EXAMPLE CLOUD HOSTING\nReference: 00000000",
      institution: "unknown",
      parseStatus: "needs_parser",
      parseError: "Demo sample: click Copy Anonymized Fixture to build a parser",
      processedAt: nowIso,
    })
    .run();

  const txnRows: NewTransaction[] = [
    // --- Month -2 (two months ago) ---
    demoTxn({
      id: "demo-m2-pay-1",
      accountId: "afcu_classic_checking",
      occurredAt: isoDateInMonth(now, -2, 5, 13),
      postedAt: isoDateInMonth(now, -2, 5, 13),
      amountCents: 215000,
      status: "posted",
      alertType: "direct_deposit",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m2-pay-1",
      rawDescription: "NORTHWIND PAYROLL PPD",
      cleanName: "Northwind Payroll",
      categoryId: "income_paycheck",
      aiConfidence: 1.0,
      categorizedBy: "rule",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m2-rent",
      accountId: "afcu_classic_checking",
      occurredAt: isoDateInMonth(now, -2, 6, 15),
      postedAt: isoDateInMonth(now, -2, 6, 15),
      amountCents: -118000,
      status: "posted",
      alertType: "ach",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m2-rent",
      rawDescription: "OAKRIDGE APTS RENT ACH",
      cleanName: "Oakridge Apartments",
      categoryId: "housing",
      aiConfidence: 1.0,
      categorizedBy: "rule",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m2-groc",
      accountId: "capone_credit_card",
      occurredAt: isoDateInMonth(now, -2, 11, 18),
      postedAt: isoDateInMonth(now, -2, 12, 12),
      amountCents: -11425,
      status: "posted",
      alertType: "card_purchase",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m2-groc",
      rawDescription: "SUNRISE GROCERS #204",
      cleanName: "Sunrise Grocers",
      categoryId: "groceries",
      aiConfidence: 0.96,
      categorizedBy: "ai",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m2-sub",
      accountId: "capone_credit_card",
      occurredAt: isoDateInMonth(now, -2, 15, 9),
      postedAt: isoDateInMonth(now, -2, 15, 9),
      amountCents: -1499,
      status: "posted",
      alertType: "card_purchase",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m2-sub",
      rawDescription: "STREAMBOX PLUS MONTHLY",
      cleanName: "Streambox Plus",
      categoryId: "subscriptions",
      aiConfidence: 1.0,
      categorizedBy: "rule",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m2-util",
      accountId: "afcu_classic_checking",
      occurredAt: isoDateInMonth(now, -2, 18, 14),
      postedAt: isoDateInMonth(now, -2, 18, 14),
      amountCents: -7500,
      status: "posted",
      alertType: "ach",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m2-util",
      rawDescription: "CITY FIBER INTERNET",
      cleanName: "City Fiber Internet",
      categoryId: "utilities",
      aiConfidence: 1.0,
      categorizedBy: "rule",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m2-pay-2",
      accountId: "afcu_classic_checking",
      occurredAt: isoDateInMonth(now, -2, 20, 13),
      postedAt: isoDateInMonth(now, -2, 20, 13),
      amountCents: 215000,
      status: "posted",
      alertType: "direct_deposit",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m2-pay-2",
      rawDescription: "NORTHWIND PAYROLL PPD",
      cleanName: "Northwind Payroll",
      categoryId: "income_paycheck",
      aiConfidence: 1.0,
      categorizedBy: "rule",
      needsReview: 0,
    }),
    // Matched internal cross-account transfer pair (-$400 Checking <-> +$400 Share Savings)
    demoTxn({
      id: "demo-m2-xfer-out",
      accountId: "afcu_classic_checking",
      occurredAt: isoDateInMonth(now, -2, 22, 16),
      postedAt: isoDateInMonth(now, -2, 22, 16),
      amountCents: -40000,
      status: "posted",
      alertType: "cross_transfer",
      isTransfer: 1,
      transferPairId: "demo-pair-savings-1",
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m2-xfer-out",
      rawDescription: "Transfer CLASSIC CHECKING to SHARE SAVINGS",
      cleanName: "Savings Transfer",
      categoryId: "transfer",
      aiConfidence: 1.0,
      categorizedBy: "manual",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m2-xfer-in",
      accountId: "afcu_share_savings",
      occurredAt: isoDateInMonth(now, -2, 22, 16),
      postedAt: isoDateInMonth(now, -2, 22, 16),
      amountCents: 40000,
      status: "posted",
      alertType: "cross_transfer",
      isTransfer: 1,
      transferPairId: "demo-pair-savings-1",
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m2-xfer-in",
      rawDescription: "Transfer CLASSIC CHECKING to SHARE SAVINGS",
      cleanName: "Savings Transfer",
      categoryId: "transfer",
      aiConfidence: 1.0,
      categorizedBy: "manual",
      needsReview: 0,
    }),

    // --- Month -1 (last month) ---
    demoTxn({
      id: "demo-m1-pay-1",
      accountId: "afcu_classic_checking",
      occurredAt: isoDateInMonth(now, -1, 5, 13),
      postedAt: isoDateInMonth(now, -1, 5, 13),
      amountCents: 215000,
      status: "posted",
      alertType: "direct_deposit",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m1-pay-1",
      rawDescription: "NORTHWIND PAYROLL PPD",
      cleanName: "Northwind Payroll",
      categoryId: "income_paycheck",
      aiConfidence: 1.0,
      categorizedBy: "rule",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m1-rent",
      accountId: "afcu_classic_checking",
      occurredAt: isoDateInMonth(now, -1, 6, 15),
      postedAt: isoDateInMonth(now, -1, 6, 15),
      amountCents: -118000,
      status: "posted",
      alertType: "ach",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m1-rent",
      rawDescription: "OAKRIDGE APTS RENT ACH",
      cleanName: "Oakridge Apartments",
      categoryId: "housing",
      aiConfidence: 1.0,
      categorizedBy: "rule",
      needsReview: 0,
    }),
    // Settled pending-to-posted tip adjustment example ($40.00 pending -> $48.00 posted)
    demoTxn({
      id: "demo-m1-tip-settled",
      accountId: "afcu_classic_checking",
      occurredAt: isoDateInMonth(now, -1, 10, 19),
      postedAt: isoDateInMonth(now, -1, 12, 10),
      amountCents: -4800,
      status: "posted",
      alertType: "pos",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m1-tip-settled",
      rawDescription: "HARBOR BISTRO MAIN ST",
      cleanName: "Harbor Bistro",
      categoryId: "dining",
      notes: "Settled from pending $40.00",
      aiConfidence: 0.94,
      categorizedBy: "manual",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m1-gym",
      accountId: "capone_credit_card",
      occurredAt: isoDateInMonth(now, -1, 14, 11),
      postedAt: isoDateInMonth(now, -1, 15, 11),
      amountCents: -4500,
      status: "posted",
      alertType: "card_purchase",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m1-gym",
      rawDescription: "VALLEY FITNESS CLUB",
      cleanName: "Valley Fitness",
      categoryId: "health",
      aiConfidence: 0.95,
      categorizedBy: "ai",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m1-sub",
      accountId: "capone_credit_card",
      occurredAt: isoDateInMonth(now, -1, 15, 9),
      postedAt: isoDateInMonth(now, -1, 15, 9),
      amountCents: -1499,
      status: "posted",
      alertType: "card_purchase",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m1-sub",
      rawDescription: "STREAMBOX PLUS MONTHLY",
      cleanName: "Streambox Plus",
      categoryId: "subscriptions",
      aiConfidence: 1.0,
      categorizedBy: "rule",
      needsReview: 0,
    }),
    // Matched AFCU ACH <-> Capital One autopay pair (-$650 / +$650)
    demoTxn({
      id: "demo-m1-autopay-out",
      accountId: "afcu_classic_checking",
      occurredAt: isoDateInMonth(now, -1, 19, 14),
      postedAt: isoDateInMonth(now, -1, 19, 14),
      amountCents: -65000,
      status: "posted",
      alertType: "ach",
      isTransfer: 1,
      transferPairId: "demo-pair-autopay-1",
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m1-autopay-out",
      rawDescription: "CAPITAL ONE CRCARDPMT 00000000",
      cleanName: "Capital One Autopay",
      categoryId: "transfer",
      aiConfidence: 1.0,
      categorizedBy: "manual",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m1-autopay-in",
      accountId: "capone_credit_card",
      occurredAt: isoDateInMonth(now, -1, 20, 12),
      postedAt: isoDateInMonth(now, -1, 20, 12),
      amountCents: 65000,
      status: "posted",
      alertType: "card_payment",
      isTransfer: 1,
      transferPairId: "demo-pair-autopay-1",
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m1-autopay-in",
      rawDescription: "CAPITAL ONE PAYMENT RECEIVED",
      cleanName: "Capital One Autopay",
      categoryId: "transfer",
      aiConfidence: 1.0,
      categorizedBy: "manual",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m1-pay-2",
      accountId: "afcu_classic_checking",
      occurredAt: isoDateInMonth(now, -1, 21, 13),
      postedAt: isoDateInMonth(now, -1, 21, 13),
      amountCents: 215000,
      status: "posted",
      alertType: "direct_deposit",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m1-pay-2",
      rawDescription: "NORTHWIND PAYROLL PPD",
      cleanName: "Northwind Payroll",
      categoryId: "income_paycheck",
      aiConfidence: 1.0,
      categorizedBy: "rule",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m1-transit",
      accountId: "capone_credit_card",
      occurredAt: isoDateInMonth(now, -1, 24, 17),
      postedAt: isoDateInMonth(now, -1, 25, 10),
      amountCents: -6200,
      status: "posted",
      alertType: "card_purchase",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m1-transit",
      rawDescription: "METRO TRANSIT MONTHLY PASS",
      cleanName: "Metro Transit",
      categoryId: "gas_transit",
      aiConfidence: 0.93,
      categorizedBy: "ai",
      needsReview: 0,
    }),

    // --- Two deterministic CSV rows matching examples/sample-statement.csv ---
    // Lets evaluators drop examples/sample-statement.csv into /import and see
    // exact idempotent deduplication (2 duplicates skipped, 0 re-inserted).
    demoTxn({
      id: "demo-csv-match-1",
      accountId: "afcu_classic_checking",
      occurredAt: "2026-11-12T12:00:00.000Z",
      postedAt: "2026-11-12T12:00:00.000Z",
      amountCents: -6845,
      status: "posted",
      alertType: null,
      isTransfer: 0,
      rawSource: "csv_import",
      rawFingerprint: createCsvFingerprint({
        institution: "afcu",
        accountId: "afcu_classic_checking",
        dateYyyyMmDd: "2026-11-12",
        amountCents: -6845,
        rawDescription: "SUNRISE GROCERS #204",
        occurrenceIndexSameDay: 0,
      }),
      rawDescription: "SUNRISE GROCERS #204",
      cleanName: "Sunrise Grocers",
      categoryId: "groceries",
      aiConfidence: 1.0,
      categorizedBy: "manual",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-csv-match-2",
      accountId: "afcu_classic_checking",
      occurredAt: "2026-11-15T12:00:00.000Z",
      postedAt: "2026-11-15T12:00:00.000Z",
      amountCents: -7500,
      status: "posted",
      alertType: null,
      isTransfer: 0,
      rawSource: "csv_import",
      rawFingerprint: createCsvFingerprint({
        institution: "afcu",
        accountId: "afcu_classic_checking",
        dateYyyyMmDd: "2026-11-15",
        amountCents: -7500,
        rawDescription: "CITY FIBER INTERNET",
        occurrenceIndexSameDay: 0,
      }),
      rawDescription: "CITY FIBER INTERNET",
      cleanName: "City Fiber Internet",
      categoryId: "utilities",
      aiConfidence: 1.0,
      categorizedBy: "rule",
      needsReview: 0,
    }),

    // --- Month 0 (current month, clamped safely <= today) ---
    demoTxn({
      id: "demo-m0-pay-1",
      accountId: "afcu_classic_checking",
      occurredAt: isoDateInMonth(now, 0, 2, 13),
      postedAt: isoDateInMonth(now, 0, 2, 13),
      amountCents: 215000,
      status: "posted",
      alertType: "direct_deposit",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m0-pay-1",
      rawDescription: "NORTHWIND PAYROLL PPD",
      cleanName: "Northwind Payroll",
      categoryId: "income_paycheck",
      aiConfidence: 1.0,
      categorizedBy: "rule",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m0-rent",
      accountId: "afcu_classic_checking",
      occurredAt: isoDateInMonth(now, 0, 3, 15),
      postedAt: isoDateInMonth(now, 0, 3, 15),
      amountCents: -118000,
      status: "posted",
      alertType: "ach",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m0-rent",
      rawDescription: "OAKRIDGE APTS RENT ACH",
      cleanName: "Oakridge Apartments",
      categoryId: "housing",
      aiConfidence: 1.0,
      categorizedBy: "rule",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m0-groc",
      accountId: "capone_credit_card",
      occurredAt: isoDateInMonth(now, 0, 6, 18),
      postedAt: isoDateInMonth(now, 0, 7, 10),
      amountCents: -9680,
      status: "posted",
      alertType: "card_purchase",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m0-groc",
      rawDescription: "SUNRISE GROCERS #204",
      cleanName: "Sunrise Grocers",
      categoryId: "groceries",
      aiConfidence: 0.96,
      categorizedBy: "ai",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m0-coffee",
      accountId: "capone_credit_card",
      occurredAt: isoDateInMonth(now, 0, 8, 15),
      postedAt: isoDateInMonth(now, 0, 9, 10),
      amountCents: -645,
      status: "posted",
      alertType: "card_purchase",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m0-coffee",
      rawDescription: "BLUEBIRD COFFEE DOWNTOWN",
      cleanName: "Bluebird Coffee",
      categoryId: "dining",
      aiConfidence: 1.0,
      categorizedBy: "rule",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m0-sub",
      accountId: "capone_credit_card",
      occurredAt: isoDateInMonth(now, 0, 10, 9),
      postedAt: isoDateInMonth(now, 0, 10, 9),
      amountCents: -1499,
      status: "posted",
      alertType: "card_purchase",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m0-sub",
      rawDescription: "STREAMBOX PLUS MONTHLY",
      cleanName: "Streambox Plus",
      categoryId: "subscriptions",
      aiConfidence: 1.0,
      categorizedBy: "rule",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m0-util",
      accountId: "afcu_classic_checking",
      occurredAt: isoDateInMonth(now, 0, 11, 14),
      postedAt: isoDateInMonth(now, 0, 11, 14),
      amountCents: -7500,
      status: "posted",
      alertType: "ach",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m0-util",
      rawDescription: "CITY FIBER INTERNET",
      cleanName: "City Fiber Internet",
      categoryId: "utilities",
      aiConfidence: 1.0,
      categorizedBy: "rule",
      needsReview: 0,
    }),
    demoTxn({
      id: "demo-m0-student-interest",
      accountId: "afcu_student_savings",
      occurredAt: isoDateInMonth(now, 0, 12, 8),
      postedAt: isoDateInMonth(now, 0, 12, 8),
      amountCents: 615,
      status: "posted",
      alertType: "direct_deposit",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-m0-student-int",
      rawDescription: "DIVIDEND INTEREST CREDIT",
      cleanName: "Savings Dividend",
      categoryId: "income_other",
      aiConfidence: 0.91,
      categorizedBy: "ai",
      needsReview: 0,
    }),

    // --- 4 Needs Review items (2 sibling merchants showcase rule backfill) ---
    demoTxn({
      id: "demo-review-1",
      accountId: "capone_credit_card",
      occurredAt: isoDateInMonth(now, 0, 14, 16),
      postedAt: null,
      amountCents: -2495,
      status: "pending",
      alertType: "card_purchase",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-review-1",
      rawDescription: "CORNER PHARMACY #18",
      cleanName: "Corner Pharmacy",
      categoryId: "health",
      aiConfidence: 0.78,
      categorizedBy: "ai",
      needsReview: 1,
    }),
    demoTxn({
      id: "demo-review-2",
      accountId: "afcu_classic_checking",
      occurredAt: isoDateInMonth(now, 0, 16, 17),
      postedAt: null,
      amountCents: -3150,
      status: "pending",
      alertType: "pos",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-review-2",
      rawDescription: "PINECONE BOOKS #04",
      cleanName: "Pinecone Books",
      categoryId: "entertainment",
      aiConfidence: 0.64,
      categorizedBy: "ai",
      needsReview: 1,
    }),
    demoTxn({
      id: "demo-review-3",
      accountId: "capone_credit_card",
      occurredAt: isoDateInMonth(now, 0, 18, 12),
      postedAt: isoDateInMonth(now, 0, 19, 10),
      amountCents: -1380,
      status: "posted",
      alertType: "card_purchase",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-review-3",
      rawDescription: "BLUEBIRD CAFE #102",
      cleanName: null,
      categoryId: null,
      aiConfidence: null,
      categorizedBy: "unassigned",
      needsReview: 1,
    }),
    demoTxn({
      id: "demo-review-4",
      accountId: "capone_credit_card",
      occurredAt: isoDateInMonth(now, 0, 20, 12),
      postedAt: isoDateInMonth(now, 0, 21, 10),
      amountCents: -940,
      status: "posted",
      alertType: "card_purchase",
      isTransfer: 0,
      rawSource: "email_alert",
      rawFingerprint: "demo-fp-review-4",
      rawDescription: "BLUEBIRD CAFE #218",
      cleanName: null,
      categoryId: null,
      aiConfidence: null,
      categorizedBy: "unassigned",
      needsReview: 1,
    }),
  ];

  db.insert(transactions).values(txnRows).run();

  db.insert(syncRuns)
    .values({
      source: "gmail_imap",
      startedAt: nowIso,
      finishedAt: nowIso,
      status: "success",
      emailsScanned: 12,
      txnsInserted: txnRows.length,
      txnsReconciled: 2,
      lastImapUid: 9001,
    })
    .run();

  return {
    accountsInserted: baseSeed.accountsInserted,
    categoriesInserted: baseSeed.categoriesInserted,
    anchorsInserted: anchorRows.length,
    rulesInserted: ruleRows.length,
    transactionsInserted: txnRows.length,
    needsReviewCount: txnRows.filter((t) => t.needsReview === 1).length,
    rawEmailsInserted: 1,
  };
}

export function runDemoSeedCli(argv: readonly string[] = process.argv.slice(2)): void {
  const force = argv.includes("--force");
  const migrationsFolder = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../drizzle"
  );
  const targetPath = resolveDatabasePath();
  const { db, sqlite } = createDatabase(targetPath);

  try {
    migrate(db, { migrationsFolder });
    const result = seedDemoDatabase(db, { force });
    console.log(
      `Demo seed complete (${targetPath}): ` +
        `${result.accountsInserted} new account(s), ` +
        `${result.categoriesInserted} new category(ies), ` +
        `${result.anchorsInserted} anchor(s), ` +
        `${result.rulesInserted} rule(s), ` +
        `${result.transactionsInserted} transaction(s) ` +
        `(${result.needsReviewCount} awaiting review), ` +
        `${result.rawEmailsInserted} sample unparsed email.`
    );
  } finally {
    sqlite.close();
  }
}

const isDirectExecution =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  runDemoSeedCli();
}
