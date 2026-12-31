import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as postImport } from "@/app/api/import/route";
import { GET as getSummary } from "@/app/api/summary/route";
import { GET as getTransactions } from "@/app/api/transactions/route";
import { closeDb, getDb } from "@/db";
import { seedDatabase } from "@/db/seed";

const MIGRATIONS_FOLDER = path.resolve(__dirname, "../drizzle");

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "fin-app-import-test-"));
  process.env.DATABASE_PATH = path.join(tempDir, "test-import.db");
  closeDb();
  const db = getDb();
  migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  seedDatabase(db, "2026-12-01T00:00:00Z");
});

afterEach(() => {
  closeDb();
  delete process.env.DATABASE_PATH;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("POST /api/import CSV & QFX reconciliation", () => {
  it("handles multipart CSV upload with Debit/Credit columns, quoted commas, and identical same-day purchases", async () => {
    const csvContent = [
      "Date,Description,Debit,Credit",
      '12/18/2026,"CORNER CAFE, SLC",5.50,',
      '12/18/2026,"CORNER CAFE, SLC",5.50,',
      '12/19/2026,"ACME CORP, PAYROLL",,1850.25',
    ].join("\n");

    const buildForm = (includeAnchor: boolean) => {
      const form = new FormData();
      form.append(
        "file",
        new File([csvContent], "afcu-export.csv", { type: "text/csv" })
      );
      form.append("accountId", "afcu_classic_checking");
      if (includeAnchor) {
        form.append("anchorBalanceCents", "250000");
        form.append("anchorDate", "2026-12-20T00:00:00Z");
      }
      return form;
    };

    const firstRes = await postImport(
      new Request("http://127.0.0.1:3000/api/import", {
        method: "POST",
        body: buildForm(true),
      })
    );
    expect(firstRes.status).toBe(201);
    const firstJson = (await firstRes.json()) as {
      rowsParsed: number;
      txnsInserted: number;
      txnsSkippedDuplicate: number;
      anchorUpdated: boolean;
    };
    expect(firstJson.rowsParsed).toBe(3);
    expect(firstJson.txnsInserted).toBe(3);
    expect(firstJson.txnsSkippedDuplicate).toBe(0);
    expect(firstJson.anchorUpdated).toBe(true);

    // Re-uploading the exact same file inserts zero duplicates
    const secondRes = await postImport(
      new Request("http://127.0.0.1:3000/api/import", {
        method: "POST",
        body: buildForm(false),
      })
    );
    expect(secondRes.status).toBe(201);
    const secondJson = (await secondRes.json()) as {
      txnsInserted: number;
      txnsSkippedDuplicate: number;
    };
    expect(secondJson.txnsInserted).toBe(0);
    expect(secondJson.txnsSkippedDuplicate).toBe(3);

    const summaryRes = await getSummary(
      new Request("http://127.0.0.1:3000/api/summary?month=2026-12")
    );
    const summaryJson = (await summaryRes.json()) as {
      afcuTotalCashCents: number;
      cashflow: { inflowsCents: number; outflowsCents: number };
    };
    // Anchor was set to 2026-12-20T00:00:00Z (after all rows) -> live = anchor
    expect(summaryJson.afcuTotalCashCents).toBe(250000);
    expect(summaryJson.cashflow.inflowsCents).toBe(185025);
    expect(summaryJson.cashflow.outflowsCents).toBe(1100);
  });

  it("handles multipart QFX/OFX upload, pairs autopay across accounts, and stays idempotent", async () => {
    // First import AFCU ACH -$500.00 payment to Capital One
    const afcuQfx = [
      "<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>",
      "<STMTTRN><DTPOSTED>20261216<TRNAMT>-500.00<NAME>CAPITAL ONE CRCARDPMT</STMTTRN>",
      "</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>",
    ].join("\n");

    const caponeQfx = [
      "<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><BANKTRANLIST>",
      "<STMTTRN><DTPOSTED>20261217<TRNAMT>500.00<NAME>CAPITAL ONE ONLINE PYMT</STMTTRN>",
      "<STMTTRN><DTPOSTED>20261218<TRNAMT>-62.40<NAME>TRADER JOE S #123</STMTTRN>",
      "</BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>",
    ].join("\n");

    const upload = (content: string, filename: string, accountId: string) => {
      const form = new FormData();
      form.append("file", new File([content], filename));
      form.append("accountId", accountId);
      return postImport(
        new Request("http://127.0.0.1:3000/api/import", {
          method: "POST",
          body: form,
        })
      );
    };

    const res1 = await upload(afcuQfx, "afcu.qfx", "afcu_classic_checking");
    expect(res1.status).toBe(201);

    const res2 = await upload(caponeQfx, "capone.qfx", "capone_credit_card");
    expect(res2.status).toBe(201);
    const json2 = (await res2.json()) as {
      rowsParsed: number;
      txnsInserted: number;
      transfersPaired: number;
    };
    expect(json2.rowsParsed).toBe(2);
    expect(json2.txnsInserted).toBe(2);
    expect(json2.transfersPaired).toBe(1);

    // Re-importing QFX yields zero duplicates
    const res3 = await upload(caponeQfx, "capone.qfx", "capone_credit_card");
    const json3 = (await res3.json()) as {
      txnsInserted: number;
      txnsSkippedDuplicate: number;
    };
    expect(json3.txnsInserted).toBe(0);
    expect(json3.txnsSkippedDuplicate).toBe(2);

    const txnsRes = await getTransactions(
      new Request("http://127.0.0.1:3000/api/transactions?direction=transfer")
    );
    const txnsJson = (await txnsRes.json()) as {
      transactions: { transferPairId: string | null }[];
    };
    expect(txnsJson.transactions).toHaveLength(2);
    expect(txnsJson.transactions[0]?.transferPairId).toBeTruthy();
    expect(txnsJson.transactions[0]?.transferPairId).toBe(
      txnsJson.transactions[1]?.transferPairId
    );
  });
});
