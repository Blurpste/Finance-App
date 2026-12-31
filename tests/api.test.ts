import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as postAnchor } from "@/app/api/accounts/[id]/anchor/route";
import { GET as getImport, POST as postImport } from "@/app/api/import/route";
import {
  DELETE as deleteRule,
  GET as getRules,
  POST as postRule,
} from "@/app/api/rules/route";
import { GET as getSummary } from "@/app/api/summary/route";
import { GET as getSync } from "@/app/api/sync/route";
import { PATCH as patchTransaction } from "@/app/api/transactions/[id]/route";
import {
  GET as getTransactions,
  POST as postTransaction,
} from "@/app/api/transactions/route";
import { closeDb, getDb } from "@/db";
import { seedDatabase } from "@/db/seed";
import type { BankConnector } from "@/ingest/types";
import {
  getPollerStatus,
  startAutoSyncPoller,
  stopAutoSyncPoller,
} from "@/lib/poller";
import { runSync, SyncAlreadyRunningError } from "@/lib/sync-service";

const MIGRATIONS_FOLDER = path.resolve(__dirname, "../drizzle");
const FIXTURES_DIR = path.resolve(__dirname, "./fixtures");

function loadFixtureEmail(fileName: string) {
  return (
    JSON.parse(
      fs.readFileSync(path.join(FIXTURES_DIR, fileName), "utf8")
    ) as { email: Parameters<BankConnector["fetchNew"]> extends never[] ? never : unknown }
  ).email as {
    id: string;
    imapUid: number;
    fromAddress: string;
    subject: string;
    receivedAt: string;
    bodyText: string;
  };
}

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "fin-app-api-test-"));
  process.env.DATABASE_PATH = path.join(tempDir, "test-finance.db");
  closeDb();
  const db = getDb();
  migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  seedDatabase(db, "2026-12-01T00:00:00Z");
});

afterEach(() => {
  stopAutoSyncPoller();
  closeDb();
  delete process.env.DATABASE_PATH;
  delete process.env.ENABLE_AUTO_SYNC;
  delete process.env.SYNC_INTERVAL_SEC;
  fs.rmSync(tempDir, { recursive: true, force: true });
  vi.useRealTimers();
});

describe("API: accounts anchor & summary", () => {
  it("sets verified balance anchors and computes real-time Net Liquid", async () => {
    const res1 = await postAnchor(
      new Request("http://127.0.0.1:3000/api/accounts/afcu_classic_checking/anchor", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          balanceCents: 200000,
          anchoredAt: "2026-12-10T00:00:00Z",
          note: "Verified checking",
        }),
      }),
      { params: Promise.resolve({ id: "afcu_classic_checking" }) }
    );
    expect(res1.status).toBe(201);

    await postAnchor(
      new Request("http://127.0.0.1:3000/api/accounts/afcu_share_savings/anchor", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          balanceCents: 500000,
          anchoredAt: "2026-12-10T00:00:00Z",
        }),
      }),
      { params: Promise.resolve({ id: "afcu_share_savings" }) }
    );

    await postAnchor(
      new Request("http://127.0.0.1:3000/api/accounts/capone_credit_card/anchor", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          balanceCents: 75000,
          anchoredAt: "2026-12-10T00:00:00Z",
        }),
      }),
      { params: Promise.resolve({ id: "capone_credit_card" }) }
    );

    // Post-anchor manual transaction on checking (-$50.00)
    const manualRes = await postTransaction(
      new Request("http://127.0.0.1:3000/api/transactions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          accountId: "afcu_classic_checking",
          occurredAt: "2026-12-12T12:00:00Z",
          amountCents: -5000,
          rawDescription: "CASH PURCHASE COFFEE",
          categoryId: "dining",
        }),
      })
    );
    expect(manualRes.status).toBe(201);

    const summaryRes = await getSummary(
      new Request("http://127.0.0.1:3000/api/summary?month=2026-12")
    );
    expect(summaryRes.status).toBe(200);
    const summary = (await summaryRes.json()) as {
      afcuTotalCashCents: number;
      capitalOneOwedCents: number;
      netLiquidCents: number;
      cashflow: { inflowsCents: number; outflowsCents: number; netSavingsCents: number };
    };

    // Checking 195000 + Share 500000 = 695000; CapOne owed 75000; Net Liquid = 620000
    expect(summary.afcuTotalCashCents).toBe(695000);
    expect(summary.capitalOneOwedCents).toBe(75000);
    expect(summary.netLiquidCents).toBe(620000);
    expect(summary.cashflow.outflowsCents).toBe(5000);
  });

  it("rejects unknown accounts and float balanceCents", async () => {
    const missingRes = await postAnchor(
      new Request("http://127.0.0.1:3000/api/accounts/does_not_exist/anchor", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ balanceCents: 1000 }),
      }),
      { params: Promise.resolve({ id: "does_not_exist" }) }
    );
    expect(missingRes.status).toBe(404);

    const floatRes = await postAnchor(
      new Request("http://127.0.0.1:3000/api/accounts/afcu_classic_checking/anchor", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ balanceCents: 100.5 }),
      }),
      { params: Promise.resolve({ id: "afcu_classic_checking" }) }
    );
    expect(floatRes.status).toBe(400);
  });
});

describe("API: sync pipeline, single-flight lock, and status", () => {
  it("syncs fixtures end-to-end, pairs transfers, reports status, and prevents overlapping runs", async () => {
    const db = getDb();
    const emails = [
      loadFixtureEmail("afcu-pos.json"),
      loadFixtureEmail("afcu-ach.json"),
      loadFixtureEmail("capone-payment.json"),
      loadFixtureEmail("capone-purchase.json"),
      {
        id: "<unknown-afcu-template>",
        imapUid: 150,
        fromAddress: "alerts@americafirst.com",
        subject: "New Alert Type",
        receivedAt: "2026-12-20T10:00:00Z",
        bodyText: "Unrecognized bank alert body.",
      },
    ];

    const connector: BankConnector = {
      name: "mock_imap",
      async fetchNew() {
        return { source: "gmail_imap", emails, highestUid: 150 };
      },
    };

    const syncResult = await runSync(db, { connector });
    expect(syncResult.emailsScanned).toBe(5);
    expect(syncResult.txnsInserted).toBe(4);
    expect(syncResult.transfersPaired).toBe(1);
    expect(syncResult.lastImapUid).toBe(150);
    expect(syncResult.emailsNeedsParser).toBe(1);

    const statusRes = await getSync();
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as {
      isRunning: boolean;
      needsParserCount: number;
      needsReviewCount: number;
      lastRun: { status: string; lastImapUid: number };
    };
    expect(status.isRunning).toBe(false);
    expect(status.needsParserCount).toBe(1);
    expect(status.needsReviewCount).toBe(4);
    expect(status.lastRun.status).toBe("success");
    expect(status.lastRun.lastImapUid).toBe(150);

    // /api/import GET lists the needs_parser raw email
    const unparsedRes = await getImport();
    const unparsedJson = (await unparsedRes.json()) as {
      unparsedEmails: { id: string }[];
    };
    expect(unparsedJson.unparsedEmails.map((e) => e.id)).toContain(
      "<unknown-afcu-template>"
    );

    // Verify single-flight lock prevents overlapping sync_runs
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const slowConnector: BankConnector = {
      name: "slow_imap",
      async fetchNew() {
        await gate;
        return { source: "gmail_imap", emails: [], highestUid: 150 };
      },
    };

    const firstPromise = runSync(db, { connector: slowConnector });
    await expect(runSync(db, { connector })).rejects.toBeInstanceOf(
      SyncAlreadyRunningError
    );
    releaseFirst();
    await firstPromise;
  });
});

describe("API: approve transaction with rule creation + automatic backfill", () => {
  it("creates a merchant rule on approval and backfills matching unreviewed transactions", async () => {
    const db = getDb();
    const connector: BankConnector = {
      name: "mock_imap",
      async fetchNew() {
        return {
          source: "gmail_imap",
          highestUid: 203,
          emails: [
            {
              id: "<tj-1>",
              imapUid: 201,
              fromAddress: "capitalone@notification.capitalone.com",
              subject: "A new transaction was charged to your account",
              receivedAt: "2026-12-15T12:00:00Z",
              bodyText:
                "A purchase was authorized.\nMerchant: TRADER JOE S #123 SALT LAKE UT\nAmount: $42.00",
            },
            {
              id: "<tj-2>",
              imapUid: 202,
              fromAddress: "capitalone@notification.capitalone.com",
              subject: "A new transaction was charged to your account",
              receivedAt: "2026-12-16T12:00:00Z",
              bodyText:
                "A purchase was authorized.\nMerchant: TRADER JOE S #456 OREM UT\nAmount: $61.50",
            },
            {
              id: "<other-1>",
              imapUid: 203,
              fromAddress: "capitalone@notification.capitalone.com",
              subject: "A new transaction was charged to your account",
              receivedAt: "2026-12-17T12:00:00Z",
              bodyText:
                "A purchase was authorized.\nMerchant: DELTA AIR LINES\nAmount: $240.00",
            },
          ],
        };
      },
    };

    await runSync(db, { connector });

    const listRes = await getTransactions(
      new Request("http://127.0.0.1:3000/api/transactions?needsReview=true")
    );
    const listJson = (await listRes.json()) as {
      transactions: { id: string; rawDescription: string }[];
    };
    expect(listJson.transactions).toHaveLength(3);

    const firstTj = listJson.transactions.find((t) =>
      t.rawDescription.includes("#123")
    )!;

    // Approve first Trader Joe's transaction with "Always apply rule"
    const patchRes = await patchTransaction(
      new Request(`http://127.0.0.1:3000/api/transactions/${firstTj.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cleanName: "Trader Joe's",
          categoryId: "groceries",
          approve: true,
          applyRuleToSimilar: true,
          createRule: { pattern: "TRADER JOE" },
        }),
      }),
      { params: Promise.resolve({ id: firstTj.id }) }
    );

    expect(patchRes.status).toBe(200);
    const patchJson = (await patchRes.json()) as {
      transaction: { cleanName: string; categoryId: string; needsReview: number };
      ruleCreated: { id: number; pattern: string };
      backfilledCount: number;
    };

    expect(patchJson.transaction.cleanName).toBe("Trader Joe's");
    expect(patchJson.transaction.categoryId).toBe("groceries");
    expect(patchJson.transaction.needsReview).toBe(0);
    expect(patchJson.ruleCreated.pattern).toBe("TRADER JOE");
    expect(patchJson.backfilledCount).toBe(1);

    // Only Delta should remain in needsReview
    const remainingRes = await getTransactions(
      new Request("http://127.0.0.1:3000/api/transactions?needsReview=true")
    );
    const remainingJson = (await remainingRes.json()) as {
      transactions: { rawDescription: string }[];
    };
    expect(remainingJson.transactions).toHaveLength(1);
    expect(remainingJson.transactions[0]?.rawDescription).toContain("DELTA");

    // Verify /api/rules GET, POST backfill, and DELETE
    const rulesRes = await getRules();
    const rulesJson = (await rulesRes.json()) as { rules: { id: number }[] };
    expect(rulesJson.rules).toHaveLength(1);

    const newRuleRes = await postRule(
      new Request("http://127.0.0.1:3000/api/rules", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          pattern: "DELTA AIR",
          cleanName: "Delta Air Lines",
          categoryId: "gas_transit",
        }),
      })
    );
    expect(newRuleRes.status).toBe(201);

    const backfillRes = await postRule(
      new Request("http://127.0.0.1:3000/api/rules", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "backfill" }),
      })
    );
    const backfillJson = (await backfillRes.json()) as { ruleMatched: number };
    expect(backfillJson.ruleMatched).toBe(1);

    const deleteRes = await deleteRule(
      new Request(
        `http://127.0.0.1:3000/api/rules?id=${patchJson.ruleCreated.id}`,
        { method: "DELETE" }
      )
    );
    expect(deleteRes.status).toBe(200);
  });
});

describe("API: CSV/QFX import & reconciliation", () => {
  it("imports CSV idempotently, settles pending tip variance, and updates balance anchor", async () => {
    const db = getDb();
    await runSync(db, {
      connector: {
        name: "mock_imap",
        async fetchNew() {
          return {
            source: "gmail_imap",
            emails: [loadFixtureEmail("afcu-pos.json")], // Pending $40.00 Bistro on Main
            highestUid: 101,
          };
        },
      },
    });

    const csv = [
      "Date,Description,Amount",
      "2026-12-17,BISTRO ON MAIN SALT LAKE UT,-48.00",
      "2026-12-18,CITY UTILITIES,-120.50",
    ].join("\n");

    const firstRes = await postImport(
      new Request("http://127.0.0.1:3000/api/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          accountId: "afcu_classic_checking",
          format: "csv",
          content: csv,
          anchorBalanceCents: 150000,
          anchorDate: "2026-12-18T23:59:59Z",
        }),
      })
    );
    expect(firstRes.status).toBe(201);
    const firstJson = (await firstRes.json()) as {
      rowsParsed: number;
      txnsInserted: number;
      txnsReconciled: number;
      anchorUpdated: boolean;
    };
    expect(firstJson.rowsParsed).toBe(2);
    expect(firstJson.txnsInserted).toBe(2);
    expect(firstJson.txnsReconciled).toBe(1); // Tip settled $40 -> $48
    expect(firstJson.anchorUpdated).toBe(true);

    // Re-importing same CSV inserts zero duplicates
    const secondRes = await postImport(
      new Request("http://127.0.0.1:3000/api/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          accountId: "afcu_classic_checking",
          format: "csv",
          content: csv,
        }),
      })
    );
    const secondJson = (await secondRes.json()) as {
      txnsInserted: number;
      txnsSkippedDuplicate: number;
    };
    expect(secondJson.txnsInserted).toBe(0);
    expect(secondJson.txnsSkippedDuplicate).toBe(2);

    // Ledger now has settled Bistro (-4800) + City Utilities (-12050)
    const txnsRes = await getTransactions(
      new Request("http://127.0.0.1:3000/api/transactions")
    );
    const txnsJson = (await txnsRes.json()) as {
      transactions: { rawDescription: string; amountCents: number; status: string }[];
    };
    expect(txnsJson.transactions).toHaveLength(2);
    const bistro = txnsJson.transactions.find((t) =>
      t.rawDescription.includes("BISTRO")
    );
    expect(bistro?.amountCents).toBe(-4800);
    expect(bistro?.status).toBe("posted");
  });
});

describe("auto-sync background poller", () => {
  it("stays disabled when ENABLE_AUTO_SYNC is false and schedules ticks when enabled", async () => {
    vi.useFakeTimers();

    const disabled = startAutoSyncPoller({
      config: { enabled: false, intervalSec: 60 },
      tickFn: vi.fn(async () => undefined),
    });
    expect(disabled).toBe(false);
    expect(getPollerStatus().active).toBe(false);

    const tickFn = vi.fn(async () => undefined);
    const started = startAutoSyncPoller({
      config: { enabled: true, intervalSec: 10 },
      tickFn,
    });
    expect(started).toBe(true);
    expect(getPollerStatus().active).toBe(true);

    // Second start is idempotent (no duplicate interval)
    expect(
      startAutoSyncPoller({
        config: { enabled: true, intervalSec: 10 },
        tickFn,
      })
    ).toBe(false);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(tickFn).toHaveBeenCalledTimes(2);

    stopAutoSyncPoller();
    expect(getPollerStatus().active).toBe(false);
  });
});
