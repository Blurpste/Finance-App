import type {
  AccountType,
  AlertType,
  CategorizedBy,
  CategoryKind,
  Institution,
  MatchType,
  RawSource,
  SyncStatus,
  TransactionStatus,
} from "@/db/schema";

export interface CategoryDTO {
  id: string;
  name: string;
  kind: CategoryKind;
  color: string;
  icon: string | null;
}

export interface AccountSummaryDTO {
  accountId: string;
  institution: Institution;
  name: string;
  type: AccountType;
  isActive: boolean;
  liveBalanceCents: number;
  anchorBalanceCents: number;
  anchoredAt: string | null;
  deltaSinceAnchorCents: number;
  postedDeltaSinceAnchorCents: number;
  pendingDeltaSinceAnchorCents: number;
  pendingChargesCents: number;
  pendingCount: number;
}

export interface SyncRunDTO {
  id: number;
  source: "gmail_imap" | "csv_import";
  startedAt: string;
  finishedAt: string | null;
  status: SyncStatus;
  emailsScanned: number;
  txnsInserted: number;
  txnsReconciled: number;
  lastImapUid: number | null;
  errorMessage: string | null;
}

export interface SummaryResponseDTO {
  netLiquidCents: number;
  totalAssetsCents: number;
  totalLiabilitiesCents: number;
  afcuTotalCashCents: number;
  capitalOneOwedCents: number;
  capitalOnePendingChargesCents: number;
  accounts: AccountSummaryDTO[];
  month: string;
  cashflow: {
    inflowsCents: number;
    outflowsCents: number;
    netSavingsCents: number;
    excludedTransferCount: number;
  };
  needsReviewCount: number;
  needsParserCount: number;
  lastSyncRun: SyncRunDTO | null;
  categories: CategoryDTO[];
}

export interface LedgerTransactionDTO {
  id: string;
  accountId: string;
  accountName: string;
  institution: Institution;
  accountType: AccountType;
  occurredAt: string;
  postedAt: string | null;
  amountCents: number;
  status: TransactionStatus;
  alertType: AlertType | null;
  isTransfer: number;
  transferPairId: string | null;
  rawSource: RawSource;
  rawDescription: string;
  cleanName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  categoryColor: string | null;
  categoryKind: CategoryKind | null;
  notes: string | null;
  aiConfidence: number | null;
  categorizedBy: CategorizedBy;
  needsReview: number;
  rawEmailId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MerchantRuleDTO {
  id: number;
  institution: Institution | null;
  matchType: MatchType;
  pattern: string;
  cleanName: string;
  categoryId: string;
  isTransfer: number;
  priority: number;
  createdAt: string;
}

export interface RawEmailDTO {
  id: string;
  imapUid: number | null;
  fromAddress: string;
  subject: string;
  receivedAt: string;
  bodyText: string;
  institution: "afcu" | "capital_one" | "unknown" | null;
  parseStatus: "parsed" | "ignored" | "needs_parser" | "error";
  parseError: string | null;
  processedAt: string;
}
