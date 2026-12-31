import {
  index,
  integer,
  real,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

export const INSTITUTIONS = ["afcu", "capital_one"] as const;
export type Institution = (typeof INSTITUTIONS)[number];

export const RAW_EMAIL_INSTITUTIONS = ["afcu", "capital_one", "unknown"] as const;
export type RawEmailInstitution = (typeof RAW_EMAIL_INSTITUTIONS)[number];

export const ACCOUNT_TYPES = ["checking", "savings", "credit_card"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const ANCHOR_SOURCES = ["manual", "csv_import", "connector"] as const;
export type AnchorSource = (typeof ANCHOR_SOURCES)[number];

export const CATEGORY_KINDS = ["income", "expense", "transfer"] as const;
export type CategoryKind = (typeof CATEGORY_KINDS)[number];

export const PARSE_STATUSES = [
  "parsed",
  "ignored",
  "needs_parser",
  "error",
] as const;
export type ParseStatus = (typeof PARSE_STATUSES)[number];

export const TRANSACTION_STATUSES = ["pending", "posted"] as const;
export type TransactionStatus = (typeof TRANSACTION_STATUSES)[number];

export const ALERT_TYPES = [
  "pos",
  "ach",
  "atm",
  "direct_deposit",
  "cross_transfer",
  "card_purchase",
  "card_payment",
] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

export const RAW_SOURCES = ["email_alert", "csv_import", "manual"] as const;
export type RawSource = (typeof RAW_SOURCES)[number];

export const CATEGORIZED_BY_VALUES = [
  "rule",
  "ai",
  "manual",
  "unassigned",
] as const;
export type CategorizedBy = (typeof CATEGORIZED_BY_VALUES)[number];

export const MATCH_TYPES = ["contains", "exact", "regex"] as const;
export type MatchType = (typeof MATCH_TYPES)[number];

export const SYNC_SOURCES = ["gmail_imap", "csv_import"] as const;
export type SyncSource = (typeof SYNC_SOURCES)[number];

export const SYNC_STATUSES = ["running", "success", "error"] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

export const accounts = sqliteTable("accounts", {
  id: text("id").primaryKey(),
  institution: text("institution").$type<Institution>().notNull(),
  name: text("name").notNull(),
  type: text("type").$type<AccountType>().notNull(),
  mask: text("mask"),
  isActive: integer("is_active").notNull().default(1),
  createdAt: text("created_at").notNull(),
});

export const balanceAnchors = sqliteTable(
  "balance_anchors",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    balanceCents: integer("balance_cents").notNull(),
    anchoredAt: text("anchored_at").notNull(),
    source: text("source").$type<AnchorSource>().notNull(),
    note: text("note"),
  },
  (table) => [
    index("balance_anchors_account_anchored_idx").on(
      table.accountId,
      table.anchoredAt
    ),
  ]
);

export const categories = sqliteTable("categories", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind").$type<CategoryKind>().notNull(),
  color: text("color").notNull(),
  icon: text("icon"),
});

export const rawEmails = sqliteTable(
  "raw_emails",
  {
    id: text("id").primaryKey(),
    imapUid: integer("imap_uid"),
    fromAddress: text("from_address").notNull(),
    subject: text("subject").notNull(),
    receivedAt: text("received_at").notNull(),
    bodyText: text("body_text").notNull(),
    institution: text("institution").$type<RawEmailInstitution>(),
    parseStatus: text("parse_status").$type<ParseStatus>().notNull(),
    parseError: text("parse_error"),
    processedAt: text("processed_at").notNull(),
  },
  (table) => [index("raw_emails_parse_status_idx").on(table.parseStatus)]
);

export const transactions = sqliteTable(
  "transactions",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    occurredAt: text("occurred_at").notNull(),
    postedAt: text("posted_at"),
    amountCents: integer("amount_cents").notNull(),
    status: text("status")
      .$type<TransactionStatus>()
      .notNull()
      .default("pending"),
    alertType: text("alert_type").$type<AlertType>(),
    isTransfer: integer("is_transfer").notNull().default(0),
    transferPairId: text("transfer_pair_id"),
    rawSource: text("raw_source").$type<RawSource>().notNull(),
    rawFingerprint: text("raw_fingerprint").notNull().unique(),
    rawDescription: text("raw_description").notNull(),
    cleanName: text("clean_name"),
    categoryId: text("category_id").references(() => categories.id),
    notes: text("notes"),
    aiConfidence: real("ai_confidence"),
    categorizedBy: text("categorized_by")
      .$type<CategorizedBy>()
      .notNull()
      .default("unassigned"),
    needsReview: integer("needs_review").notNull().default(1),
    rawEmailId: text("raw_email_id").references(() => rawEmails.id),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("transactions_account_occurred_idx").on(
      table.accountId,
      table.occurredAt
    ),
    index("transactions_needs_review_idx").on(table.needsReview),
    index("transactions_transfer_pair_idx").on(table.transferPairId),
  ]
);

export const merchantRules = sqliteTable("merchant_rules", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  institution: text("institution").$type<Institution>(),
  matchType: text("match_type")
    .$type<MatchType>()
    .notNull()
    .default("contains"),
  pattern: text("pattern").notNull(),
  cleanName: text("clean_name").notNull(),
  categoryId: text("category_id")
    .notNull()
    .references(() => categories.id),
  isTransfer: integer("is_transfer").notNull().default(0),
  priority: integer("priority").notNull().default(100),
  createdAt: text("created_at").notNull(),
});

export const syncRuns = sqliteTable("sync_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  source: text("source").$type<SyncSource>().notNull(),
  startedAt: text("started_at").notNull(),
  finishedAt: text("finished_at"),
  status: text("status").$type<SyncStatus>().notNull(),
  emailsScanned: integer("emails_scanned").notNull().default(0),
  txnsInserted: integer("txns_inserted").notNull().default(0),
  txnsReconciled: integer("txns_reconciled").notNull().default(0),
  lastImapUid: integer("last_imap_uid"),
  errorMessage: text("error_message"),
});

/**
 * Tracks raw_fingerprints of posted rows absorbed into existing pending rows
 * during reconciliation so re-importing the same CSV/email remains 100%
 * idempotent without false positives on identical same-day purchases.
 */
export const reconciledFingerprints = sqliteTable("reconciled_fingerprints", {
  rawFingerprint: text("raw_fingerprint").primaryKey(),
  targetTransactionId: text("target_transaction_id")
    .notNull()
    .references(() => transactions.id, { onDelete: "cascade" }),
  mergedAt: text("merged_at").notNull(),
});

export type Account = typeof accounts.$inferSelect;
export type NewAccount = typeof accounts.$inferInsert;

export type BalanceAnchor = typeof balanceAnchors.$inferSelect;
export type NewBalanceAnchor = typeof balanceAnchors.$inferInsert;

export type Category = typeof categories.$inferSelect;
export type NewCategory = typeof categories.$inferInsert;

export type RawEmail = typeof rawEmails.$inferSelect;
export type NewRawEmail = typeof rawEmails.$inferInsert;

export type Transaction = typeof transactions.$inferSelect;
export type NewTransaction = typeof transactions.$inferInsert;

export type MerchantRule = typeof merchantRules.$inferSelect;
export type NewMerchantRule = typeof merchantRules.$inferInsert;

export type SyncRun = typeof syncRuns.$inferSelect;
export type NewSyncRun = typeof syncRuns.$inferInsert;
