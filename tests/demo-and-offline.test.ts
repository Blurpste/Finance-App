import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as postSync } from "@/app/api/sync/route";
import { closeDb, createDatabase, getDb } from "@/db";
import {
  merchantRules,
  rawEmails,
  syncRuns,
  transactions,
} from "@/db/schema";
import { seedDatabase } from "@/db/seed";
import { seedDemoDatabase } from "@/db/seed-demo";
import { importStatement } from "@/ingest/csv-importer";
import { calculateLiveBalances } from "@/ledger/balances";

const MIGRATIONS_FOLDER = path.resolve(__dirname, "../drizzle");
const SAMPLE_CSV_PATH = path.resolve(__dirname, "../examples/sample-statement.csv");

describe("seedDemoDatabase", () => {
  it("populates balanced demo data, refuses overwrite without force, and resets with force", () => {
    const { db, sqlite } = createDatabase(":memory:");
    try {
      migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });

      const result = seedDemoDatabase(db, {
        now: new Date("2026-12-30T12:00:00Z"),
      });
      expect(result.accountsInserted).toBe(4);
      expect(result.categoriesInserted).toBe(15);
      expect(result.anchorsInserted).toBe(4);
      expect(result.rulesInserted).toBe(5);
      expect(result.needsReviewCount).toBe(4);
      expect(result.rawEmailsInserted).toBe(1);
      expect(result.transactionsInserted).toBeGreaterThan(20);

      const balances = calculateLiveBalances(db);
      expect(Number.isSafeInteger(balances.netLiquidCents)).toBe(true);
      expect(balances.afcuTotalCashCents).toBeGreaterThan(0);
      expect(balances.capitalOnePendingChargesCents).toBeGreaterThan(0);

      const reviewRows = db
        .select()
        .from(transactions)
        .all()
        .filter((t) => t.needsReview === 1);
      expect(reviewRows).toHaveLength(4);

      const pairedRows = db
        .select()
        .from(transactions)
        .all()
        .filter((t) => t.transferPairId !== null);
      expect(pairedRows).toHaveLength(4); // savings pair + autopay pair

      expect(db.select().from(merchantRules).all()).toHaveLength(5);
      expect(db.select().from(rawEmails).all()).toHaveLength(1);

      // Safety guard: refuse to overwrite when transactions already exist
      expect(() => seedDemoDatabase(db)).toThrow(/refusing to seed demo/i);

      // Explicit force: true resets cleanly to exact demo row counts
      const reset = seedDemoDatabase(db, {
        force: true,
        now: new Date("2026-12-30T12:00:00Z"),
      });
      expect(reset.transactionsInserted).toBe(result.transactionsInserted);
      expect(db.select().from(transactions).all()).toHaveLength(
        result.transactionsInserted
      );
    } finally {
      sqlite.close();
    }
  });

  it("deduplicates sample-statement.csv against demo rows and applies matching rules", () => {
    const { db, sqlite } = createDatabase(":memory:");
    try {
      migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
      seedDemoDatabase(db, { now: new Date("2026-12-30T12:00:00Z") });

      const csvContent = fs.readFileSync(SAMPLE_CSV_PATH, "utf8");

      const first = importStatement(db, {
        accountId: "afcu_classic_checking",
        format: "csv",
        content: csvContent,
      });
      expect(first.rowsParsed).toBe(14);
      expect(first.txnsSkippedDuplicate).toBe(2);
      expect(first.txnsInserted).toBe(12);
      expect(first.rulesMatched).toBe(1);

      // Re-importing the exact same sample CSV inserts zero duplicates
      const second = importStatement(db, {
        accountId: "afcu_classic_checking",
        format: "csv",
        content: csvContent,
      });
      expect(second.txnsInserted).toBe(0);
      expect(second.txnsSkippedDuplicate).toBe(14);
    } finally {
      sqlite.close();
    }
  });
});

describe("graceful offline mode", () => {
  let tempDir: string;
  let prevUser: string | undefined;
  let prevPass: string | undefined;

  beforeEach(() => {
    prevUser = process.env.IMAP_USER;
    prevPass = process.env.IMAP_APP_PASSWORD;
    delete process.env.IMAP_USER;
    delete process.env.IMAP_APP_PASSWORD;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "fin-app-offline-test-"));
    process.env.DATABASE_PATH = path.join(tempDir, "offline.db");
    closeDb();
    const db = getDb();
    migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    seedDatabase(db, "2026-12-01T00:00:00Z");
  });

  afterEach(() => {
    closeDb();
    delete process.env.DATABASE_PATH;
    if (prevUser !== undefined) process.env.IMAP_USER = prevUser;
    if (prevPass !== undefined) process.env.IMAP_APP_PASSWORD = prevPass;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("returns structured 400 JSON from POST /api/sync without creating a failed sync_runs row", async () => {
    const res = await postSync();
    expect(res.status).toBe(400);

    const json = (await res.json()) as { error?: string };
    expect(json.error).toMatch(/IMAP_USER|IMAP_APP_PASSWORD/i);

    expect(getDb().select().from(syncRuns).all()).toHaveLength(0);
  });
});
