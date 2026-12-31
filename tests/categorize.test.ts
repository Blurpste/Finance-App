import path from "node:path";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGeminiProvider, type GeminiClientLike } from "@/ai/gemini";
import { createOllamaProvider } from "@/ai/ollama";
import { scrubPII } from "@/ai/pii-scrubber";
import type {
  CategorizationItemInput,
  CategoryOption,
  EmailExtractionInput,
  LLMProvider,
} from "@/ai/provider";
import { createDatabase } from "@/db";
import {
  categories,
  merchantRules,
  rawEmails,
  transactions,
  type NewTransaction,
} from "@/db/schema";
import { seedDatabase } from "@/db/seed";
import { ingestWithLlmFallback } from "@/ingest/parsers/llm-fallback";
import {
  categorizeTransactions,
  matchesMerchantRule,
} from "@/ledger/categorize";

const MIGRATIONS_FOLDER = path.resolve(__dirname, "../drizzle");

function setupTestDb() {
  const handle = createDatabase(":memory:");
  migrate(handle.db, { migrationsFolder: MIGRATIONS_FOLDER });
  seedDatabase(handle.db, "2026-12-01T00:00:00Z");
  return handle;
}

function makeTxn(
  overrides: Partial<NewTransaction> &
    Pick<
      NewTransaction,
      "id" | "accountId" | "amountCents" | "rawFingerprint" | "rawDescription"
    >
): NewTransaction {
  return {
    occurredAt: "2026-12-15T12:00:00Z",
    postedAt: null,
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
    createdAt: "2026-12-15T12:00:00Z",
    updatedAt: "2026-12-15T12:00:00Z",
    ...overrides,
  };
}

describe("scrubPII", () => {
  afterEach(() => {
    delete process.env.PII_REDACT_NAMES;
  });

  it("redacts emails, phone numbers, card/account numbers, SSN, tokens, and names", () => {
    process.env.PII_REDACT_NAMES = "Jane Doe, Doe";

    const raw =
      "Card ending in 9876 for Jane Doe (jane.doe@example.com, (801) 555-1234). " +
      "Account XXXX1234, Card 4111-2222-3333-4444, SSN 123-45-6789, " +
      "ACH trace 9988776655, token=AbCdEfGhIj1234, https://bank.example/view?session=secret999";

    const scrubbed = scrubPII(raw, { names: ["John Smith"] });

    expect(scrubbed).not.toContain("jane.doe@example.com");
    expect(scrubbed).not.toContain("801");
    expect(scrubbed).not.toContain("9876");
    expect(scrubbed).not.toContain("XXXX1234");
    expect(scrubbed).not.toContain("4111-2222-3333-4444");
    expect(scrubbed).not.toContain("123-45-6789");
    expect(scrubbed).not.toContain("9988776655");
    expect(scrubbed).not.toContain("Jane Doe");
    expect(scrubbed).not.toContain("AbCdEfGhIj1234");
    expect(scrubbed).not.toContain("secret999");

    expect(scrubbed).toContain("[EMAIL]");
    expect(scrubbed).toContain("[PHONE]");
    expect(scrubbed).toContain("[ACCOUNT]");
    expect(scrubbed).toContain("[NAME]");
    expect(scrubbed).toContain("?[REDACTED]");
  });

  it("preserves dollar amounts, dates, and short store numbers", () => {
    const raw =
      "SMITHS GROCERY #102 spent $40.00 and $1,850.25 on 2026-12-15 and 12/15/2026";
    const scrubbed = scrubPII(raw);

    expect(scrubbed).toContain("SMITHS GROCERY #102");
    expect(scrubbed).toContain("$40.00");
    expect(scrubbed).toContain("$1,850.25");
    expect(scrubbed).toContain("2026-12-15");
    expect(scrubbed).toContain("12/15/2026");
  });
});

describe("Tier 1 merchant rules", () => {
  it("supports contains, exact, regex, institution scoping, and invalid regex safety", () => {
    expect(
      matchesMerchantRule("TRADER JOE S #123", "capital_one", {
        institution: "capital_one",
        matchType: "contains",
        pattern: "trader joe",
      })
    ).toBe(true);

    expect(
      matchesMerchantRule("TRADER JOE S #123", "afcu", {
        institution: "capital_one",
        matchType: "contains",
        pattern: "trader joe",
      })
    ).toBe(false);

    expect(
      matchesMerchantRule("Spotify USA", "capital_one", {
        institution: null,
        matchType: "exact",
        pattern: "spotify usa",
      })
    ).toBe(true);

    expect(
      matchesMerchantRule("AMZN MKTP US*AB123", "capital_one", {
        institution: null,
        matchType: "regex",
        pattern: "^amzn\\s+mktp",
      })
    ).toBe(true);

    expect(
      matchesMerchantRule("ANYTHING", "afcu", {
        institution: null,
        matchType: "regex",
        pattern: "[invalid(regex",
      })
    ).toBe(false);
  });

  it("applies rules by priority and completely bypasses LLM calls when all rows match", async () => {
    const { db, sqlite } = setupTestDb();
    try {
      db.insert(merchantRules)
        .values([
          {
            institution: null,
            matchType: "contains",
            pattern: "SMITHS",
            cleanName: "Smith's General",
            categoryId: "shopping",
            isTransfer: 0,
            priority: 200,
            createdAt: "2026-12-01T00:00:00Z",
          },
          {
            institution: "afcu",
            matchType: "contains",
            pattern: "SMITHS",
            cleanName: "Smith's Grocery",
            categoryId: "groceries",
            isTransfer: 0,
            priority: 10,
            createdAt: "2026-12-01T00:00:00Z",
          },
        ])
        .run();

      db.insert(transactions)
        .values(
          makeTxn({
            id: "txn-rule-1",
            accountId: "afcu_classic_checking",
            amountCents: -5432,
            rawFingerprint: "fp-rule-1",
            rawDescription: "SMITHS GROCERY #441 SLC",
          })
        )
        .run();

      const categorizeSpy = vi.fn<LLMProvider["categorizeTransactions"]>();
      const mockProvider: LLMProvider = {
        name: "mock",
        categorizeTransactions: categorizeSpy,
      };

      const summary = await categorizeTransactions(db, {
        provider: mockProvider,
      });

      expect(summary.totalScanned).toBe(1);
      expect(summary.ruleMatched).toBe(1);
      expect(summary.llmBatches).toBe(0);
      expect(summary.remainingUnassigned).toBe(0);
      expect(categorizeSpy).not.toHaveBeenCalled();

      const row = db
        .select()
        .from(transactions)
        .where(eq(transactions.id, "txn-rule-1"))
        .get();
      expect(row?.cleanName).toBe("Smith's Grocery");
      expect(row?.categoryId).toBe("groceries");
      expect(row?.categorizedBy).toBe("rule");
      expect(row?.aiConfidence).toBe(1.0);
      expect(row?.needsReview).toBe(0);
    } finally {
      sqlite.close();
    }
  });
});

describe("Tier 2 batched LLM categorization", () => {
  it("scrubs PII, respects confidence >= 0.85, and handles invalid category IDs safely", async () => {
    const { db, sqlite } = setupTestDb();
    try {
      db.insert(transactions)
        .values([
          makeTxn({
            id: "txn-high",
            accountId: "capone_credit_card",
            amountCents: -8437,
            rawFingerprint: "fp-high",
            rawDescription:
              "TRADER JOE S #123 card ending in 9876 jane@example.com 444455556666",
          }),
          makeTxn({
            id: "txn-edge",
            accountId: "afcu_classic_checking",
            amountCents: -1599,
            rawFingerprint: "fp-edge",
            rawDescription: "NETFLIX.COM",
          }),
          makeTxn({
            id: "txn-low",
            accountId: "afcu_classic_checking",
            amountCents: -2200,
            rawFingerprint: "fp-low",
            rawDescription: "LOCAL VENDOR LLC",
          }),
          makeTxn({
            id: "txn-bad-cat",
            accountId: "capone_credit_card",
            amountCents: -999,
            rawFingerprint: "fp-bad-cat",
            rawDescription: "MYSTERY CHARGE",
          }),
        ])
        .run();

      const seenItems: CategorizationItemInput[] = [];
      const mockProvider: LLMProvider = {
        name: "mock",
        async categorizeTransactions(items) {
          seenItems.push(...items);
          return [
            {
              id: "txn-high",
              clean_name: "Trader Joe's",
              category_id: "groceries",
              is_transfer: false,
              confidence: 0.94,
            },
            {
              id: "txn-edge",
              clean_name: "Netflix",
              category_id: "subscriptions",
              is_transfer: false,
              confidence: 0.85,
            },
            {
              id: "txn-low",
              clean_name: "Local Vendor",
              category_id: "shopping",
              is_transfer: false,
              confidence: 0.84,
            },
            {
              id: "txn-bad-cat",
              clean_name: "Mystery",
              category_id: "nonexistent_slug",
              is_transfer: false,
              confidence: 0.99,
            },
          ];
        },
      };

      const summary = await categorizeTransactions(db, {
        provider: mockProvider,
      });

      // Verify PII was scrubbed before leaving the ledger engine
      const tjItem = seenItems.find((i) => i.id === "txn-high");
      expect(tjItem?.sanitizedDescription).not.toContain("9876");
      expect(tjItem?.sanitizedDescription).not.toContain("jane@example.com");
      expect(tjItem?.sanitizedDescription).not.toContain("444455556666");

      expect(summary.llmBatches).toBe(1);
      expect(summary.aiAutoApproved).toBe(2); // 0.94 and 0.85
      expect(summary.aiInvalidCategory).toBe(1);
      expect(summary.aiNeedsReview).toBe(2); // 0.84 and invalid category

      const high = db
        .select()
        .from(transactions)
        .where(eq(transactions.id, "txn-high"))
        .get();
      expect(high?.needsReview).toBe(0);
      expect(high?.categoryId).toBe("groceries");
      expect(high?.categorizedBy).toBe("ai");

      const edge = db
        .select()
        .from(transactions)
        .where(eq(transactions.id, "txn-edge"))
        .get();
      expect(edge?.needsReview).toBe(0);
      expect(edge?.categoryId).toBe("subscriptions");

      const low = db
        .select()
        .from(transactions)
        .where(eq(transactions.id, "txn-low"))
        .get();
      expect(low?.needsReview).toBe(1);
      expect(low?.cleanName).toBe("Local Vendor");
      expect(low?.categoryId).toBe("shopping");

      const badCat = db
        .select()
        .from(transactions)
        .where(eq(transactions.id, "txn-bad-cat"))
        .get();
      expect(badCat?.needsReview).toBe(1);
      expect(badCat?.categoryId).toBe("uncategorized");
    } finally {
      sqlite.close();
    }
  });

  it("batches requests at 20 items max per LLM call", async () => {
    const { db, sqlite } = setupTestDb();
    try {
      const rows = Array.from({ length: 25 }, (_, i) =>
        makeTxn({
          id: `txn-${i}`,
          accountId: "afcu_classic_checking",
          amountCents: -(100 + i),
          rawFingerprint: `fp-${i}`,
          rawDescription: `MERCHANT ${i}`,
        })
      );
      db.insert(transactions).values(rows).run();

      const batchSizes: number[] = [];
      const mockProvider: LLMProvider = {
        name: "mock",
        async categorizeTransactions(items) {
          batchSizes.push(items.length);
          return items.map((item) => ({
            id: item.id,
            clean_name: item.sanitizedDescription,
            category_id: "shopping",
            is_transfer: false,
            confidence: 0.9,
          }));
        },
      };

      const summary = await categorizeTransactions(db, {
        provider: mockProvider,
      });

      expect(batchSizes).toEqual([20, 5]);
      expect(summary.llmBatches).toBe(2);
      expect(summary.aiAutoApproved).toBe(25);
    } finally {
      sqlite.close();
    }
  });

  it("rejects malformed LLM payloads via strict Zod validation", async () => {
    const { db, sqlite } = setupTestDb();
    try {
      db.insert(transactions)
        .values(
          makeTxn({
            id: "txn-zod",
            accountId: "afcu_classic_checking",
            amountCents: -500,
            rawFingerprint: "fp-zod",
            rawDescription: "COFFEE",
          })
        )
        .run();

      const invalidProvider: LLMProvider = {
        name: "bad-mock",
        async categorizeTransactions() {
          return [
            {
              id: "txn-zod",
              clean_name: "Coffee",
              category_id: "dining",
              is_transfer: false,
              confidence: 1.5, // Invalid: > 1.0
            },
          ];
        },
      };

      await expect(
        categorizeTransactions(db, { provider: invalidProvider })
      ).rejects.toThrow();
    } finally {
      sqlite.close();
    }
  });
});

describe("Gemini and Ollama provider adapters", () => {
  it("Gemini sends responseMimeType JSON with strict category enum and validates output", async () => {
    const { db, sqlite } = setupTestDb();
    try {
      const catRows: CategoryOption[] = db
        .select({
          id: categories.id,
          name: categories.name,
          kind: categories.kind,
        })
        .from(categories)
        .all();

      const generateContent = vi.fn<GeminiClientLike["models"]["generateContent"]>(
        async () => ({
          text: JSON.stringify([
            {
              id: "txn-1",
              clean_name: "Starbucks",
              category_id: "dining",
              is_transfer: false,
              confidence: 0.96,
            },
          ]),
        })
      );

      const provider = createGeminiProvider({
        model: "gemini-2.5-flash",
        client: { models: { generateContent } },
      });

      const result = await provider.categorizeTransactions(
        [
          {
            id: "txn-1",
            sanitizedDescription: "STARBUCKS STORE #42",
            amountCents: -675,
            accountType: "credit_card",
            alertType: "card_purchase",
          },
        ],
        catRows
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.category_id).toBe("dining");

      const call = generateContent.mock.calls[0]?.[0];
      expect(call?.config?.responseMimeType).toBe("application/json");
      const enumValues = call?.config?.responseSchema?.items?.properties?.category_id?.enum;
      expect(enumValues).toEqual(catRows.map((c) => c.id));
    } finally {
      sqlite.close();
    }
  });

  it("Ollama posts to loopback endpoint and validates JSON response with Zod", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          message: {
            content: JSON.stringify([
              {
                id: "txn-1",
                clean_name: "Shell Gas",
                category_id: "gas_transit",
                is_transfer: false,
                confidence: 0.88,
              },
            ]),
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );

    const provider = createOllamaProvider({ fetchImpl: fetchMock });
    const result = await provider.categorizeTransactions(
      [
        {
          id: "txn-1",
          sanitizedDescription: "SHELL OIL",
          amountCents: -4500,
          accountType: "credit_card",
          alertType: "card_purchase",
        },
      ],
      [{ id: "gas_transit", name: "Gas & Transit", kind: "expense" }]
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "http://127.0.0.1:11434/api/chat"
    );
    expect(result[0]?.category_id).toBe("gas_transit");
  });
});

describe("LLM fallback email extractor", () => {
  it("scrubs PII, inserts transaction with needs_review=1, keeps parse_status='needs_parser', and stays idempotent", async () => {
    const { db, sqlite } = setupTestDb();
    try {
      const seenInputs: EmailExtractionInput[] = [];
      const mockProvider: LLMProvider = {
        name: "mock",
        async categorizeTransactions() {
          return [];
        },
        async extractTransactionFromEmail(input) {
          seenInputs.push(input);
          return {
            amount_cents: 2999,
            direction: "outflow",
            occurred_at: "2026-12-20T16:30:00Z",
            raw_description: "CLOUD BACKUP INC 12345678",
            account_id: "afcu_classic_checking",
            alert_type: "ach",
            confidence: 0.72,
          };
        },
      };

      const email = {
        id: "<unknown-afcu-99>",
        imapUid: 250,
        fromAddress: "alerts@americafirst.com",
        subject: "Unusual Account Notice for Jane Doe",
        receivedAt: "2026-12-20T16:35:00Z",
        bodyText:
          "Hi Jane Doe, account XXXX9988 had an outflow of $29.99 to CLOUD BACKUP INC. Contact jane.doe@example.com.",
      };

      const first = await ingestWithLlmFallback(db, email, mockProvider, {
        institution: "afcu",
        pii: { names: ["Jane Doe"] },
      });

      expect(first.result.status).toBe("extracted");
      expect(first.result.parseStatus).toBe("needs_parser");
      expect(first.txnInserted).toBe(true);

      // Verify PII scrubbed before LLM call
      expect(seenInputs[0]?.sanitizedSubject).not.toContain("Jane Doe");
      expect(seenInputs[0]?.sanitizedBody).not.toContain("XXXX9988");
      expect(seenInputs[0]?.sanitizedBody).not.toContain("jane.doe@example.com");
      expect(seenInputs[0]?.sanitizedBody).toContain("$29.99");

      const emailRow = db
        .select()
        .from(rawEmails)
        .where(eq(rawEmails.id, email.id))
        .get();
      expect(emailRow?.parseStatus).toBe("needs_parser");

      const txnRows = db.select().from(transactions).all();
      expect(txnRows).toHaveLength(1);
      expect(txnRows[0]?.amountCents).toBe(-2999);
      expect(txnRows[0]?.needsReview).toBe(1);
      expect(txnRows[0]?.rawDescription).not.toContain("12345678");

      // Re-running on same email must be idempotent
      const second = await ingestWithLlmFallback(db, email, mockProvider, {
        institution: "afcu",
      });
      expect(second.txnInserted).toBe(false);
      expect(db.select().from(transactions).all()).toHaveLength(1);
    } finally {
      sqlite.close();
    }
  });

  it("handles malformed LLM extraction output safely without inserting a transaction", async () => {
    const { db, sqlite } = setupTestDb();
    try {
      const badProvider: LLMProvider = {
        name: "bad-extractor",
        async categorizeTransactions() {
          return [];
        },
        async extractTransactionFromEmail() {
          return {
            amount_cents: -100, // Invalid: must be positive integer
            direction: "outflow",
            occurred_at: "2026-12-20T12:00:00Z",
            raw_description: "BAD",
            account_id: "afcu_classic_checking",
          };
        },
      };

      const res = await ingestWithLlmFallback(
        db,
        {
          id: "<bad-extract>",
          fromAddress: "alerts@americafirst.com",
          subject: "Unknown Alert",
          receivedAt: "2026-12-20T12:00:00Z",
          bodyText: "Body",
        },
        badProvider,
        { institution: "afcu" }
      );

      expect(res.result.status).toBe("no_extraction");
      expect(res.result.parseStatus).toBe("needs_parser");
      expect(res.txnInserted).toBe(false);
      expect(db.select().from(transactions).all()).toHaveLength(0);
    } finally {
      sqlite.close();
    }
  });
});
