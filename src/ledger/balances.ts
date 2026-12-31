import { getDb, type FinanceDb } from "@/db";
import {
  accounts,
  balanceAnchors,
  transactions,
  type AccountType,
  type Institution,
  type TransactionStatus,
} from "@/db/schema";

export interface AnchorInput {
  id?: number;
  balanceCents: number;
  anchoredAt: string;
}

export interface TransactionDeltaInput {
  occurredAt: string;
  amountCents: number;
  status: TransactionStatus;
}

export interface CashflowTransactionInput {
  occurredAt: string;
  amountCents: number;
  isTransfer: number | boolean;
}

export interface AccountBalanceInput {
  id: string;
  institution: Institution;
  name: string;
  type: AccountType;
  isActive: number | boolean;
  anchors: readonly AnchorInput[];
  transactions: readonly TransactionDeltaInput[];
}

export interface AccountBalanceSummary {
  accountId: string;
  institution: Institution;
  name: string;
  type: AccountType;
  isActive: boolean;
  /**
   * Assets (checking, savings): positive = cash available.
   * Liabilities (credit_card): positive = amount owed; negative = credit balance.
   */
  liveBalanceCents: number;
  anchorBalanceCents: number;
  anchoredAt: string | null;
  deltaSinceAnchorCents: number;
  postedDeltaSinceAnchorCents: number;
  pendingDeltaSinceAnchorCents: number;
  /**
   * Absolute value (positive integer cents) of pending outflows after anchor.
   * Useful for displaying pending charges on credit cards.
   */
  pendingChargesCents: number;
  pendingCount: number;
}

export interface NetFinancesSummary {
  netLiquidCents: number;
  totalAssetsCents: number;
  totalLiabilitiesCents: number;
  afcuTotalCashCents: number;
  capitalOneOwedCents: number;
  capitalOnePendingChargesCents: number;
  accounts: AccountBalanceSummary[];
}

export interface PeriodCashflowSummary {
  inflowsCents: number;
  /** Positive integer representing total non-transfer money leaving accounts. */
  outflowsCents: number;
  /** inflowsCents - outflowsCents. */
  netSavingsCents: number;
  excludedTransferCount: number;
}

export function assertIntegerCents(value: number, label: string): number {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label} must be a safe integer in cents, received ${value}`);
  }
  return value;
}

export function parseTimestampMs(isoTimestamp: string, label: string): number {
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms)) {
    throw new Error(`${label} must be a valid ISO-8601 timestamp, received "${isoTimestamp}"`);
  }
  return ms;
}

export function isLiabilityAccount(type: AccountType): boolean {
  return type === "credit_card";
}

export function getLatestAnchor(
  anchors: readonly AnchorInput[]
): AnchorInput | null {
  let latest: AnchorInput | null = null;
  let latestMs = -Infinity;

  for (const anchor of anchors) {
    assertIntegerCents(anchor.balanceCents, "balance_anchors.balance_cents");
    const anchorMs = parseTimestampMs(
      anchor.anchoredAt,
      "balance_anchors.anchored_at"
    );

    if (
      latest === null ||
      anchorMs > latestMs ||
      (anchorMs === latestMs && (anchor.id ?? -1) > (latest.id ?? -1))
    ) {
      latest = anchor;
      latestMs = anchorMs;
    }
  }

  return latest;
}

export function computeAccountBalance(
  account: Pick<AccountBalanceInput, "id" | "institution" | "name" | "type" | "isActive">,
  anchors: readonly AnchorInput[],
  accountTransactions: readonly TransactionDeltaInput[]
): AccountBalanceSummary {
  const latestAnchor = getLatestAnchor(anchors);
  const anchorBalanceCents = latestAnchor?.balanceCents ?? 0;
  const anchoredAt = latestAnchor?.anchoredAt ?? null;
  const anchoredAtMs =
    anchoredAt !== null
      ? parseTimestampMs(anchoredAt, "balance_anchors.anchored_at")
      : null;

  let deltaSinceAnchorCents = 0;
  let postedDeltaSinceAnchorCents = 0;
  let pendingDeltaSinceAnchorCents = 0;
  let pendingChargesCents = 0;
  let pendingCount = 0;

  for (const txn of accountTransactions) {
    const amountCents = assertIntegerCents(
      txn.amountCents,
      "transactions.amount_cents"
    );
    const occurredAtMs = parseTimestampMs(
      txn.occurredAt,
      "transactions.occurred_at"
    );

    if (anchoredAtMs !== null && occurredAtMs <= anchoredAtMs) {
      continue;
    }

    deltaSinceAnchorCents += amountCents;
    if (txn.status === "pending") {
      pendingDeltaSinceAnchorCents += amountCents;
      pendingCount += 1;
      if (amountCents < 0) {
        pendingChargesCents += -amountCents;
      }
    } else {
      postedDeltaSinceAnchorCents += amountCents;
    }
  }

  // Asset:       anchor + sum(amount_cents where occurred_at > anchored_at)
  // Credit card: anchor - sum(amount_cents where occurred_at > anchored_at)
  const liveBalanceCents = isLiabilityAccount(account.type)
    ? anchorBalanceCents - deltaSinceAnchorCents
    : anchorBalanceCents + deltaSinceAnchorCents;

  assertIntegerCents(liveBalanceCents, `${account.id}.liveBalanceCents`);

  return {
    accountId: account.id,
    institution: account.institution,
    name: account.name,
    type: account.type,
    isActive: Boolean(account.isActive),
    liveBalanceCents,
    anchorBalanceCents,
    anchoredAt,
    deltaSinceAnchorCents,
    postedDeltaSinceAnchorCents,
    pendingDeltaSinceAnchorCents,
    pendingChargesCents,
    pendingCount,
  };
}

export function computeNetFinances(
  accountInputs: readonly AccountBalanceInput[]
): NetFinancesSummary {
  const summaries = accountInputs.map((input) =>
    computeAccountBalance(input, input.anchors, input.transactions)
  );

  let totalAssetsCents = 0;
  let totalLiabilitiesCents = 0;
  let afcuTotalCashCents = 0;
  let capitalOneOwedCents = 0;
  let capitalOnePendingChargesCents = 0;

  for (const summary of summaries) {
    if (!summary.isActive) {
      continue;
    }

    if (isLiabilityAccount(summary.type)) {
      totalLiabilitiesCents += summary.liveBalanceCents;
      if (summary.institution === "capital_one") {
        capitalOneOwedCents += summary.liveBalanceCents;
        capitalOnePendingChargesCents += summary.pendingChargesCents;
      }
    } else {
      totalAssetsCents += summary.liveBalanceCents;
      if (summary.institution === "afcu") {
        afcuTotalCashCents += summary.liveBalanceCents;
      }
    }
  }

  const netLiquidCents = totalAssetsCents - totalLiabilitiesCents;
  assertIntegerCents(netLiquidCents, "netLiquidCents");

  return {
    netLiquidCents,
    totalAssetsCents,
    totalLiabilitiesCents,
    afcuTotalCashCents,
    capitalOneOwedCents,
    capitalOnePendingChargesCents,
    accounts: summaries,
  };
}

export function computePeriodCashflow(
  txns: readonly CashflowTransactionInput[],
  startIso?: string,
  endIso?: string
): PeriodCashflowSummary {
  const startMs =
    startIso !== undefined ? parseTimestampMs(startIso, "startIso") : null;
  const endMs =
    endIso !== undefined ? parseTimestampMs(endIso, "endIso") : null;

  let inflowsCents = 0;
  let outflowsCents = 0;
  let excludedTransferCount = 0;

  for (const txn of txns) {
    const amountCents = assertIntegerCents(
      txn.amountCents,
      "transactions.amount_cents"
    );
    const occurredAtMs = parseTimestampMs(
      txn.occurredAt,
      "transactions.occurred_at"
    );

    if (startMs !== null && occurredAtMs < startMs) {
      continue;
    }
    if (endMs !== null && occurredAtMs >= endMs) {
      continue;
    }

    if (Boolean(txn.isTransfer)) {
      excludedTransferCount += 1;
      continue;
    }

    if (amountCents > 0) {
      inflowsCents += amountCents;
    } else if (amountCents < 0) {
      outflowsCents += -amountCents;
    }
  }

  return {
    inflowsCents,
    outflowsCents,
    netSavingsCents: inflowsCents - outflowsCents,
    excludedTransferCount,
  };
}

export function calculateLiveBalances(
  db: FinanceDb = getDb()
): NetFinancesSummary {
  const accountRows = db.select().from(accounts).all();
  const anchorRows = db.select().from(balanceAnchors).all();
  const txnRows = db
    .select({
      accountId: transactions.accountId,
      occurredAt: transactions.occurredAt,
      amountCents: transactions.amountCents,
      status: transactions.status,
    })
    .from(transactions)
    .all();

  const anchorsByAccount = new Map<string, AnchorInput[]>();
  for (const anchor of anchorRows) {
    const list = anchorsByAccount.get(anchor.accountId) ?? [];
    list.push({
      id: anchor.id,
      balanceCents: anchor.balanceCents,
      anchoredAt: anchor.anchoredAt,
    });
    anchorsByAccount.set(anchor.accountId, list);
  }

  const txnsByAccount = new Map<string, TransactionDeltaInput[]>();
  for (const txn of txnRows) {
    const list = txnsByAccount.get(txn.accountId) ?? [];
    list.push({
      occurredAt: txn.occurredAt,
      amountCents: txn.amountCents,
      status: txn.status,
    });
    txnsByAccount.set(txn.accountId, list);
  }

  const inputs: AccountBalanceInput[] = accountRows.map((account) => ({
    id: account.id,
    institution: account.institution,
    name: account.name,
    type: account.type,
    isActive: account.isActive,
    anchors: anchorsByAccount.get(account.id) ?? [],
    transactions: txnsByAccount.get(account.id) ?? [],
  }));

  return computeNetFinances(inputs);
}
