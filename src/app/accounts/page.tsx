"use client";

import { useCallback, useEffect, useState } from "react";
import { CreditCard, Landmark, Scale } from "lucide-react";
import { AccountBalanceModal } from "@/components/AccountBalanceModal";
import { AppNav } from "@/components/AppNav";
import { formatCents, formatShortDate } from "@/lib/money";
import type { AccountSummaryDTO, SummaryResponseDTO } from "@/lib/types";

export default function AccountsPage() {
  const [summary, setSummary] = useState<SummaryResponseDTO | null>(null);
  const [selectedAccount, setSelectedAccount] =
    useState<AccountSummaryDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadSummary = useCallback(async () => {
    setError(null);
    const res = await fetch("/api/summary", { cache: "no-store" });
    if (!res.ok) {
      const json = (await res.json()) as { error?: string };
      throw new Error(json.error ?? "Failed to load accounts");
    }
    setSummary((await res.json()) as SummaryResponseDTO);
  }, []);

  useEffect(() => {
    void loadSummary()
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [loadSummary]);

  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
      <AppNav />

      <main className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">
              Accounts &amp; Balance Anchors
            </h1>
            <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
              Align real-time email-driven totals with your live bank app in
              seconds.
            </p>
          </div>
          {summary && (
            <div className="rounded-lg border border-neutral-200 bg-white px-4 py-2 text-right dark:border-neutral-800 dark:bg-neutral-900">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                Net Liquid
              </p>
              <p className="font-mono text-lg font-bold text-emerald-600 dark:text-emerald-400">
                {formatCents(summary.netLiquidCents)}
              </p>
            </div>
          )}
        </div>

        {loading && (
          <p className="text-sm text-neutral-500">Loading accounts…</p>
        )}

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
            {error}
          </div>
        )}

        {summary && (
          <div className="grid gap-4 sm:grid-cols-2">
            {summary.accounts.map((account) => {
              const isCard = account.type === "credit_card";
              return (
                <div
                  key={account.accountId}
                  className="flex flex-col justify-between rounded-xl border border-neutral-200 bg-white p-5 shadow-sm dark:border-neutral-800 dark:bg-neutral-900"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`inline-flex h-8 w-8 items-center justify-center rounded-lg ${
                            isCard
                              ? "bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300"
                              : "bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                          }`}
                        >
                          {isCard ? (
                            <CreditCard className="h-4 w-4" />
                          ) : (
                            <Landmark className="h-4 w-4" />
                          )}
                        </span>
                        <div>
                          <h2 className="text-sm font-semibold">{account.name}</h2>
                          <p className="text-[11px] uppercase tracking-wider text-neutral-400">
                            {account.institution === "afcu" ? "AFCU" : "Capital One"} ·{" "}
                            {account.type.replace("_", " ")}
                          </p>
                        </div>
                      </div>
                      {account.pendingCount > 0 && (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                          {account.pendingCount} pending
                        </span>
                      )}
                    </div>

                    <p className="mt-4 font-mono text-3xl font-bold tracking-tight">
                      {formatCents(account.liveBalanceCents)}
                    </p>
                    <p className="text-[11px] text-neutral-500">
                      {isCard ? "Live balance owed" : "Live available balance"}
                    </p>

                    <dl className="mt-4 space-y-1.5 border-t border-neutral-100 pt-3 text-xs dark:border-neutral-800">
                      <div className="flex justify-between">
                        <dt className="text-neutral-500">Last anchor</dt>
                        <dd className="font-mono font-medium">
                          {formatCents(account.anchorBalanceCents)}
                          {account.anchoredAt
                            ? ` (${formatShortDate(account.anchoredAt)})`
                            : " (unset)"}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-neutral-500">Delta since anchor</dt>
                        <dd className="font-mono font-medium">
                          {formatCents(account.deltaSinceAnchorCents, {
                            showSign: true,
                          })}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  <button
                    type="button"
                    onClick={() => setSelectedAccount(account)}
                    className="mt-5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-600 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-emerald-500 dark:hover:text-white"
                  >
                    <Scale className="h-3.5 w-3.5" />
                    Set Current Balance
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </main>

      <AccountBalanceModal
        key={selectedAccount?.accountId ?? "closed"}
        account={selectedAccount}
        onClose={() => setSelectedAccount(null)}
        onSaved={loadSummary}
      />
    </div>
  );
}
