import fs from "node:fs";
import path from "node:path";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { createDatabase } from "@/db";
import { rawEmails, transactions } from "@/db/schema";
import { seedDatabase } from "@/db/seed";
import { htmlToPlainText, parseMimeEmail } from "@/ingest/gmail-imap";
import { parseMoneyToCents } from "@/ingest/parsers/utils";
import { ingestRawEmails, routeRawEmail } from "@/ingest/router";
import type { RawEmailInput } from "@/ingest/types";
import {
  createCsvFingerprint,
  createEmailFingerprint,
  normalizeDescription,
} from "@/ledger/fingerprint";

const FIXTURES_DIR = path.resolve(__dirname, "./fixtures");
const MIGRATIONS_FOLDER = path.resolve(__dirname, "../drizzle");

interface ExpectedTransaction {
  accountId: string;
  institution: "afcu" | "capital_one";
  amountCents: number;
  status: "pending" | "posted";
  alertType: string;
  isTransfer: boolean;
  rawDescription: string;
}

interface EmailFixture {
  description: string;
  email: RawEmailInput;
  expected: ExpectedTransaction[];
}

function loadFixture(fileName: string): EmailFixture {
  const fullPath = path.join(FIXTURES_DIR, fileName);
  return JSON.parse(fs.readFileSync(fullPath, "utf8")) as EmailFixture;
}

const ALL_FIXTURE_FILES = [
  "afcu-pos.json",
  "afcu-ach.json",
  "afcu-atm.json",
  "afcu-direct-deposit.json",
  "afcu-cross-transfer.json",
  "capone-purchase.json",
  "capone-payment.json",
] as const;

describe("money parsing without floating-point arithmetic", () => {
  it("parses formatted dollar values into exact integer cents", () => {
    expect(parseMoneyToCents("$40.00")).toBe(4000);
    expect(parseMoneyToCents("$1,850.25")).toBe(185025);
    expect(parseMoneyToCents("19.99")).toBe(1999);
    expect(parseMoneyToCents("$1,234.5")).toBe(123450);
    expect(parseMoneyToCents("$200")).toBe(20000);
    expect(parseMoneyToCents("0.01")).toBe(1);
    expect(parseMoneyToCents("invalid")).toBeNull();
  });
});

describe("fingerprinting & idempotency keys", () => {
  it("normalizes merchant descriptions consistently", () => {
    expect(normalizeDescription("  Trader Joe's #123 - SLC!  ")).toBe(
      "TRADER JOE S 123 SLC"
    );
  });

  it("generates deterministic email fingerprints sensitive to account and amount", () => {
    const base = createEmailFingerprint({
      institution: "afcu",
      accountId: "afcu_classic_checking",
      rawEmailId: "<msg-1>",
      amountCents: -4000,
    });
    const same = createEmailFingerprint({
      institution: "afcu",
      accountId: "afcu_classic_checking",
      rawEmailId: "<msg-1>",
      amountCents: -4000,
    });
    const diffAccount = createEmailFingerprint({
      institution: "afcu",
      accountId: "afcu_share_savings",
      rawEmailId: "<msg-1>",
      amountCents: -4000,
    });
    const diffAmount = createEmailFingerprint({
      institution: "afcu",
      accountId: "afcu_classic_checking",
      rawEmailId: "<msg-1>",
      amountCents: 4000,
    });

    expect(base).toMatch(/^[a-f0-9]{64}$/);
    expect(base).toBe(same);
    expect(base).not.toBe(diffAccount);
    expect(base).not.toBe(diffAmount);
  });

  it("generates deterministic CSV fingerprints distinguishing same-day occurrences", () => {
    const first = createCsvFingerprint({
      institution: "capital_one",
      accountId: "capone_credit_card",
      dateYyyyMmDd: "2026-12-19",
      amountCents: -550,
      rawDescription: "COFFEE SHOP #1",
      occurrenceIndexSameDay: 0,
    });
    const second = createCsvFingerprint({
      institution: "capital_one",
      accountId: "capone_credit_card",
      dateYyyyMmDd: "2026-12-19",
      amountCents: -550,
      rawDescription: "COFFEE SHOP #1",
      occurrenceIndexSameDay: 1,
    });
    const normalizedMatch = createCsvFingerprint({
      institution: "capital_one",
      accountId: "capone_credit_card",
      dateYyyyMmDd: "2026-12-19",
      amountCents: -550,
      rawDescription: "  coffee   shop  #1  ",
      occurrenceIndexSameDay: 0,
    });

    expect(first).toBe(normalizedMatch);
    expect(first).not.toBe(second);
  });

  it("rejects invalid CSV date formats", () => {
    expect(() =>
      createCsvFingerprint({
        institution: "afcu",
        accountId: "afcu_classic_checking",
        dateYyyyMmDd: "12/19/2026",
        amountCents: -100,
        rawDescription: "TEST",
        occurrenceIndexSameDay: 0,
      })
    ).toThrow(/YYYY-MM-DD/);
  });
});

describe("fixture-driven institution parsers", () => {
  for (const fileName of ALL_FIXTURE_FILES) {
    it(`parses fixture ${fileName}`, () => {
      const fixture = loadFixture(fileName);
      const routed = routeRawEmail(fixture.email);

      expect(routed.parseStatus).toBe("parsed");
      expect(routed.parseError).toBeNull();
      expect(routed.transactions).toHaveLength(fixture.expected.length);

      for (let i = 0; i < fixture.expected.length; i += 1) {
        const actual = routed.transactions[i]!;
        const expected = fixture.expected[i]!;

        expect(actual.accountId).toBe(expected.accountId);
        expect(actual.institution).toBe(expected.institution);
        expect(actual.amountCents).toBe(expected.amountCents);
        expect(actual.status).toBe(expected.status);
        expect(actual.alertType).toBe(expected.alertType);
        expect(actual.isTransfer).toBe(expected.isTransfer);
        expect(actual.rawDescription).toBe(expected.rawDescription);
        expect(actual.occurredAt).toBe(fixture.email.receivedAt);
        expect(actual.rawFingerprint).toMatch(/^[a-f0-9]{64}$/);
      }
    });
  }

  it("parses forwarded Capital One purchase alerts", () => {
    const routed = routeRawEmail({
      id: "<fwd-capone-001@gmail.com>",
      fromAddress: "User Name <user@gmail.com>",
      subject: "Fwd: A new transaction was charged to your account",
      receivedAt: "2026-12-20T15:00:00Z",
      bodyText:
        "---------- Forwarded message ---------\nFrom: Capital One <capitalone@notification.capitalone.com>\nA purchase was authorized on your card.\nMerchant: TARGET T-1234\nAmount: $34.19",
    });

    expect(routed.institution).toBe("capital_one");
    expect(routed.parseStatus).toBe("parsed");
    expect(routed.transactions).toHaveLength(1);
    expect(routed.transactions[0]?.amountCents).toBe(-3419);
    expect(routed.transactions[0]?.alertType).toBe("card_purchase");
  });

  it("ignores non-transaction bank noise emails", () => {
    const noiseEmails: RawEmailInput[] = [
      {
        id: "<noise-1>",
        fromAddress: "alerts@americafirst.com",
        subject: "Daily Balance Alert",
        receivedAt: "2026-12-15T12:00:00Z",
        bodyText: "Your current balance is $1,234.56.",
      },
      {
        id: "<noise-2>",
        fromAddress: "capitalone@notification.capitalone.com",
        subject: "Your monthly statement is ready",
        receivedAt: "2026-12-15T12:00:00Z",
        bodyText: "Sign in to view your statement.",
      },
      {
        id: "<noise-3>",
        fromAddress: "capitalone@notification.capitalone.com",
        subject: "Payment due reminder",
        receivedAt: "2026-12-15T12:00:00Z",
        bodyText: "Your minimum payment due is $35.00.",
      },
      {
        id: "<noise-4>",
        fromAddress: "alerts@americafirst.com",
        subject: "Your PIN has been changed",
        receivedAt: "2026-12-15T12:00:00Z",
        bodyText: "If you did not request this, contact us.",
      },
      {
        id: "<noise-5>",
        fromAddress: "offers@capitalone.com",
        subject: "Special offer: Earn 5% bonus cash",
        receivedAt: "2026-12-15T12:00:00Z",
        bodyText: "You are pre-approved for a new card.",
      },
    ];

    for (const email of noiseEmails) {
      const routed = routeRawEmail(email);
      expect(routed.parseStatus).toBe("ignored");
      expect(routed.transactions).toHaveLength(0);
    }
  });

  it("marks unrecognized bank alert templates as needs_parser", () => {
    const routed = routeRawEmail({
      id: "<unknown-afcu-001>",
      fromAddress: "alerts@americafirst.com",
      subject: "Zelle Activity Notification",
      receivedAt: "2026-12-20T12:00:00Z",
      bodyText: "Something unusual happened with your account: reference XYZ.",
    });

    expect(routed.institution).toBe("afcu");
    expect(routed.parseStatus).toBe("needs_parser");
    expect(routed.transactions).toHaveLength(0);
  });

  it("converts HTML email bodies to readable plain text and parses MIME messages", async () => {
    const plain = htmlToPlainText(
      "<html><head><style>.a{color:red}</style></head><body><div>Account: CLASSIC CHECKING</div><p>Amount: $42.50&nbsp;</p><br>Merchant: JOE&#39;S &amp; CO</body></html>"
    );
    expect(plain).toBe(
      "Account: CLASSIC CHECKING\nAmount: $42.50\nMerchant: JOE'S & CO"
    );

    const rawMime = [
      "Message-ID: <mime-test-001@americafirst.com>",
      "From: America First <alerts@americafirst.com>",
      "Subject: POS Transaction Alert - Classic Checking",
      "Date: Tue, 15 Dec 2026 18:42:10 +0000",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<div><p>A POS transaction occurred.</p><p>Account: CLASSIC CHECKING</p><p>Amount: $12.34</p><p>Merchant: CORNER CAFE</p></div>",
    ].join("\r\n");

    const parsedEmail = await parseMimeEmail(rawMime, 77);
    expect(parsedEmail.id).toBe("<mime-test-001@americafirst.com>");
    expect(parsedEmail.imapUid).toBe(77);

    const routed = routeRawEmail(parsedEmail);
    expect(routed.parseStatus).toBe("parsed");
    expect(routed.transactions[0]?.amountCents).toBe(-1234);
    expect(routed.transactions[0]?.rawDescription).toBe("CORNER CAFE");
  });
});

describe("ingestRawEmails idempotency", () => {
  it("inserts zero duplicate raw emails or transactions when re-run normally or replayed", () => {
    const { db, sqlite } = createDatabase(":memory:");
    try {
      migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
      seedDatabase(db, "2026-12-01T00:00:00Z");

      const emails = ALL_FIXTURE_FILES.map((file) => loadFixture(file).email);
      const expectedTxnCount = ALL_FIXTURE_FILES.reduce(
        (sum, file) => sum + loadFixture(file).expected.length,
        0
      );

      // First run: ingests all 7 fixture emails -> 8 transactions (cross transfer emits 2 legs)
      const first = ingestRawEmails(db, emails, {
        nowIso: "2026-12-20T00:00:00Z",
      });
      expect(first.emailsScanned).toBe(7);
      expect(first.emailsParsed).toBe(7);
      expect(first.txnsInserted).toBe(expectedTxnCount);
      expect(first.txnsSkippedDuplicate).toBe(0);
      // Cross transfer (2 legs) + AFCU ACH <-> CapOne payment = 2 pairs
      expect(first.transfersPaired).toBe(2);

      // Second run (normal re-sync): skips already-processed emails
      const second = ingestRawEmails(db, emails, {
        nowIso: "2026-12-20T00:05:00Z",
      });
      expect(second.emailsSkippedExisting).toBe(7);
      expect(second.txnsInserted).toBe(0);
      expect(second.transfersPaired).toBe(0);

      // Third run (offline replay=true): re-parses, fingerprint blocks duplicates
      const replay = ingestRawEmails(db, emails, {
        replay: true,
        nowIso: "2026-12-20T00:10:00Z",
      });
      expect(replay.emailsParsed).toBe(7);
      expect(replay.txnsInserted).toBe(0);
      expect(replay.txnsSkippedDuplicate).toBe(expectedTxnCount);
      expect(replay.transfersPaired).toBe(0);

      expect(db.select().from(rawEmails).all()).toHaveLength(7);
      expect(db.select().from(transactions).all()).toHaveLength(expectedTxnCount);
    } finally {
      sqlite.close();
    }
  });
});
