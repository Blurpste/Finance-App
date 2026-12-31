"use client";

import { useState, type KeyboardEvent } from "react";
import { ArrowLeftRight, CheckCircle2, Sparkles } from "lucide-react";
import {
  formatCents,
  formatShortDate,
  suggestClientRulePattern,
} from "@/lib/money";
import type { CategoryDTO, LedgerTransactionDTO } from "@/lib/types";

interface NeedsReviewQueueProps {
  items: LedgerTransactionDTO[];
  categories: CategoryDTO[];
  onApprove: (
    txnId: string,
    payload: {
      cleanName: string;
      categoryId: string | null;
      isTransfer: boolean;
      applyRuleToSimilar: boolean;
      pattern: string;
    }
  ) => Promise<{ backfilledCount: number }>;
}

interface RowDraft {
  cleanName: string;
  categoryId: string;
  isTransfer: boolean;
  applyRule: boolean;
  pattern: string;
}

export function NeedsReviewQueue({
  items,
  categories,
  onApprove,
}: NeedsReviewQueueProps) {
  const [drafts, setDrafts] = useState<Record<string, RowDraft>>({});
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  if (items.length === 0) {
    return null;
  }

  const getDraft = (txn: LedgerTransactionDTO): RowDraft => {
    const existing = drafts[txn.id];
    if (existing) return existing;
    return {
      cleanName: txn.cleanName ?? txn.rawDescription,
      categoryId:
        txn.categoryId ?? (txn.isTransfer ? "transfer" : categories[0]?.id ?? ""),
      isTransfer: txn.isTransfer === 1,
      applyRule: true,
      pattern: suggestClientRulePattern(txn.rawDescription),
    };
  };

  const updateDraft = (
    txn: LedgerTransactionDTO,
    patch: Partial<RowDraft>
  ) => {
    setDrafts((prev) => ({
      ...prev,
      [txn.id]: { ...getDraft(txn), ...patch },
    }));
  };

  const handleSubmit = async (txn: LedgerTransactionDTO) => {
    const draft = getDraft(txn);
    const cleanName = draft.cleanName.trim();
    if (!cleanName) {
      setError("Please enter a clean merchant name before approving.");
      return;
    }
    if (!draft.categoryId) {
      setError("Please select a category before approving.");
      return;
    }

    setError(null);
    setBusyIds((prev) => ({ ...prev, [txn.id]: true }));
    try {
      const result = await onApprove(txn.id, {
        cleanName,
        categoryId: draft.categoryId,
        isTransfer: draft.isTransfer,
        applyRuleToSimilar: draft.applyRule,
        pattern: draft.pattern.trim() || suggestClientRulePattern(txn.rawDescription),
      });
      if (result.backfilledCount > 0) {
        setToast(
          `Approved "${cleanName}" and auto-applied rule to ${result.backfilledCount} similar transaction${result.backfilledCount === 1 ? "" : "s"}.`
        );
      } else {
        setToast(`Approved "${cleanName}".`);
      }
      setTimeout(() => setToast(null), 4000);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyIds((prev) => {
        const next = { ...prev };
        delete next[txn.id];
        return next;
      });
    }
  };

  const handleKeyDown = (
    event: KeyboardEvent<HTMLElement>,
    txn: LedgerTransactionDTO
  ) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void handleSubmit(txn);
    }
  };

  return (
    <section className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 shadow-sm dark:border-amber-900/70 dark:bg-amber-950/20">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-amber-600 dark:text-amber-400" />
          <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
            Needs Review ({items.length})
          </h2>
          <span className="text-xs text-neutral-500 dark:text-neutral-400">
            Rename, categorize, and press Enter to approve
          </span>
        </div>
        {toast && (
          <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300">
            {toast}
          </span>
        )}
      </div>

      {error && (
        <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
          {error}
        </div>
      )}

      <div className="space-y-2">
        {items.map((txn) => {
          const draft = getDraft(txn);
          const busy = Boolean(busyIds[txn.id]);
          const isAfcu = txn.institution === "afcu";

          return (
            <div
              key={txn.id}
              onKeyDown={(e) => handleKeyDown(e, txn)}
              className="rounded-lg border border-neutral-200 bg-white p-3 shadow-xs dark:border-neutral-800 dark:bg-neutral-900"
            >
              <div className="grid gap-3 lg:grid-cols-[120px_1fr_170px_auto] lg:items-center">
                {/* Date + Account */}
                <div className="space-y-1">
                  <p className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                    {formatShortDate(txn.occurredAt)}
                  </p>
                  <span
                    className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                      isAfcu
                        ? "bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                        : "bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300"
                    }`}
                  >
                    {isAfcu ? "AFCU" : "CapOne"} · {txn.accountName}
                  </span>
                </div>

                {/* Clean name input + raw subtitle */}
                <div className="space-y-1">
                  <input
                    type="text"
                    value={draft.cleanName}
                    onChange={(e) =>
                      updateDraft(txn, { cleanName: e.target.value })
                    }
                    aria-label="Clean merchant name"
                    placeholder="Clean merchant name"
                    className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm font-medium text-neutral-900 outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                  />
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-neutral-500 dark:text-neutral-400">
                    <span className="truncate font-mono">{txn.rawDescription}</span>
                    {txn.aiConfidence !== null && (
                      <span className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[10px] dark:bg-neutral-800">
                        AI {Math.round(txn.aiConfidence * 100)}%
                      </span>
                    )}
                  </div>
                </div>

                {/* Category select */}
                <div>
                  <select
                    value={draft.categoryId}
                    onChange={(e) => {
                      const nextCat = e.target.value;
                      updateDraft(txn, {
                        categoryId: nextCat,
                        isTransfer: nextCat === "transfer" ? true : draft.isTransfer,
                      });
                    }}
                    aria-label="Category"
                    className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-900 outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                  >
                    <option value="">Select category…</option>
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Amount + Approve */}
                <div className="flex items-center justify-between gap-3 lg:justify-end">
                  <span
                    className={`font-mono text-sm font-bold ${
                      txn.amountCents >= 0
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-rose-600 dark:text-rose-400"
                    }`}
                  >
                    {formatCents(txn.amountCents, { showSign: true })}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleSubmit(txn)}
                    disabled={busy}
                    className="inline-flex items-center gap-1 rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-600 disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-emerald-500 dark:hover:text-white"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Approve
                  </button>
                </div>
              </div>

              {/* Second strip: transfer toggle + rule checkbox */}
              <div className="mt-2.5 flex flex-wrap items-center gap-4 border-t border-neutral-100 pt-2 text-xs text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={draft.isTransfer}
                    onChange={(e) =>
                      updateDraft(txn, {
                        isTransfer: e.target.checked,
                        categoryId: e.target.checked
                          ? "transfer"
                          : draft.categoryId === "transfer"
                            ? ""
                            : draft.categoryId,
                      })
                    }
                    className="rounded border-neutral-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <ArrowLeftRight className="h-3 w-3" />
                  <span>Transfer</span>
                </label>

                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={draft.applyRule}
                    onChange={(e) =>
                      updateDraft(txn, { applyRule: e.target.checked })
                    }
                    className="rounded border-neutral-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>Always apply rule to similar</span>
                </label>

                {draft.applyRule && (
                  <input
                    type="text"
                    value={draft.pattern}
                    onChange={(e) =>
                      updateDraft(txn, { pattern: e.target.value })
                    }
                    aria-label="Rule pattern"
                    placeholder="Contains pattern"
                    className="rounded border border-neutral-200 bg-neutral-50 px-2 py-0.5 font-mono text-[11px] text-neutral-700 outline-none focus:border-emerald-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300"
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
