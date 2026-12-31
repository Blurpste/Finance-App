"use client";

import { useCallback, useEffect, useState } from "react";
import { CashflowCharts } from "@/components/CashflowCharts";
import { NeedsReviewQueue } from "@/components/NeedsReviewQueue";
import { NetWorthHeader } from "@/components/NetWorthHeader";
import { TransactionTable } from "@/components/TransactionTable";
import type { LedgerTransactionDTO, SummaryResponseDTO } from "@/lib/types";

export function DashboardClient() {
  const [summary, setSummary] = useState<SummaryResponseDTO | null>(null);
  const [transactions, setTransactions] = useState<LedgerTransactionDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoadError(null);
    const [summaryRes, txnsRes] = await Promise.all([
      fetch("/api/summary", { cache: "no-store" }),
      fetch("/api/transactions?limit=500", { cache: "no-store" }),
    ]);

    if (!summaryRes.ok) {
      const json = (await summaryRes.json()) as { error?: string };
      throw new Error(json.error ?? "Failed to load summary");
    }
    if (!txnsRes.ok) {
      const json = (await txnsRes.json()) as { error?: string };
      throw new Error(json.error ?? "Failed to load transactions");
    }

    const summaryData = (await summaryRes.json()) as SummaryResponseDTO;
    const txnsData = (await txnsRes.json()) as {
      transactions: LedgerTransactionDTO[];
    };

    setSummary(summaryData);
    setTransactions(txnsData.transactions);
  }, []);

  useEffect(() => {
    void loadAll()
      .catch((err) => {
        setLoadError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => setLoading(false));
  }, [loadAll]);

  const handleSyncNow = async () => {
    setSyncing(true);
    setSyncError(null);
    try {
      const res = await fetch("/api/sync", { method: "POST" });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(json.error ?? "Sync failed");
      }
      await loadAll();
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleApproveReviewItem = async (
    txnId: string,
    payload: {
      cleanName: string;
      categoryId: string | null;
      isTransfer: boolean;
      applyRuleToSimilar: boolean;
      pattern: string;
    }
  ): Promise<{ backfilledCount: number }> => {
    const previousTxns = transactions;
    const previousSummary = summary;

    // Optimistic update: immediately clear needsReview and update label/category
    setTransactions((prev) =>
      prev.map((row) =>
        row.id === txnId
          ? {
              ...row,
              cleanName: payload.cleanName,
              categoryId: payload.categoryId,
              isTransfer: payload.isTransfer ? 1 : 0,
              needsReview: 0,
              categorizedBy: "manual",
            }
          : row
      )
    );
    if (previousSummary) {
      setSummary({
        ...previousSummary,
        needsReviewCount: Math.max(0, previousSummary.needsReviewCount - 1),
      });
    }

    try {
      const res = await fetch(`/api/transactions/${txnId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cleanName: payload.cleanName,
          categoryId: payload.categoryId,
          isTransfer: payload.isTransfer,
          approve: true,
          applyRuleToSimilar: payload.applyRuleToSimilar,
          createRule: payload.applyRuleToSimilar
            ? { pattern: payload.pattern }
            : undefined,
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        backfilledCount?: number;
      };
      if (!res.ok) {
        throw new Error(json.error ?? "Failed to approve transaction");
      }

      // Refresh authoritative summary + backfilled transactions
      await loadAll();
      return { backfilledCount: json.backfilledCount ?? 0 };
    } catch (err) {
      // Roll back optimistic state on error
      setTransactions(previousTxns);
      setSummary(previousSummary);
      throw err;
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-7xl px-4 py-12 text-center text-sm text-neutral-500 sm:px-6">
        Loading your finance ledger…
      </div>
    );
  }

  if (loadError || !summary) {
    return (
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6">
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
          {loadError ?? "Unable to load summary data."}
        </div>
      </div>
    );
  }

  const needsReviewItems = transactions.filter((t) => t.needsReview === 1);

  return (
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      <NetWorthHeader
        summary={summary}
        syncing={syncing}
        syncError={syncError}
        onSyncNow={() => void handleSyncNow()}
      />

      <NeedsReviewQueue
        items={needsReviewItems}
        categories={summary.categories}
        onApprove={handleApproveReviewItem}
      />

      <CashflowCharts
        transactions={transactions}
        categories={summary.categories}
        month={summary.month}
        currentNetLiquidCents={summary.netLiquidCents}
      />

      <TransactionTable
        transactions={transactions}
        accounts={summary.accounts}
        categories={summary.categories}
        onRefresh={loadAll}
      />
    </main>
  );
}
