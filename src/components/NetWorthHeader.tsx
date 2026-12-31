"use client";

import { useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  CreditCard,
  Landmark,
  RefreshCw,
} from "lucide-react";
import { formatCents, formatRelativeTime } from "@/lib/money";
import type { SummaryResponseDTO } from "@/lib/types";

interface NetWorthHeaderProps {
  summary: SummaryResponseDTO;
  syncing: boolean;
  syncError: string | null;
  onSyncNow: () => void;
}

export function NetWorthHeader({
  summary,
  syncing,
  syncError,
  onSyncNow,
}: NetWorthHeaderProps) {
  const [showAfcuBreakdown, setShowAfcuBreakdown] = useState(false);

  const afcuAccounts = summary.accounts.filter(
    (a) => a.institution === "afcu" && a.isActive
  );
  const netPositive = summary.netLiquidCents >= 0;
  const savingsPositive = summary.cashflow.netSavingsCents >= 0;

  return (
    <section className="space-y-3">
      {/* Action strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-xs text-neutral-500 dark:text-neutral-400">
          <span>
            Last synced:{" "}
            <strong className="font-medium text-neutral-700 dark:text-neutral-200">
              {formatRelativeTime(summary.lastSyncRun?.finishedAt ?? summary.lastSyncRun?.startedAt)}
            </strong>
          </span>
          {summary.lastSyncRun?.status === "error" && (
            <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
              <AlertTriangle className="h-3 w-3" />
              Last sync failed
            </span>
          )}
          {summary.needsParserCount > 0 && (
            <Link
              href="/import"
              className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 hover:bg-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:hover:bg-amber-900/60"
            >
              <AlertTriangle className="h-3 w-3" />
              {summary.needsParserCount} unparsed email
              {summary.needsParserCount === 1 ? "" : "s"}
            </Link>
          )}
        </div>

        <button
          type="button"
          onClick={onSyncNow}
          disabled={syncing}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
          {syncing ? "Syncing…" : "Sync Now"}
        </button>
      </div>

      {syncError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
          {syncError}
        </div>
      )}

      {/* Summary metric grid */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {/* Net Liquid */}
        <div className="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-neutral-500">
            Net Liquid Finances
          </p>
          <p
            className={`mt-1.5 font-mono text-3xl font-bold tracking-tight ${
              netPositive
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-rose-600 dark:text-rose-400"
            }`}
          >
            {formatCents(summary.netLiquidCents)}
          </p>
          <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
            AFCU Cash − Capital One Owed
          </p>
        </div>

        {/* AFCU Total Cash (expandable) */}
        <div className="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
          <button
            type="button"
            onClick={() => setShowAfcuBreakdown((prev) => !prev)}
            className="flex w-full items-center justify-between text-left"
          >
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-neutral-500">
              <Landmark className="h-3.5 w-3.5" />
              AFCU Total Cash
            </span>
            {showAfcuBreakdown ? (
              <ChevronUp className="h-4 w-4 text-neutral-400" />
            ) : (
              <ChevronDown className="h-4 w-4 text-neutral-400" />
            )}
          </button>
          <p className="mt-1.5 font-mono text-2xl font-bold tracking-tight text-neutral-900 dark:text-neutral-100">
            {formatCents(summary.afcuTotalCashCents)}
          </p>
          {showAfcuBreakdown ? (
            <ul className="mt-2 space-y-1 border-t border-neutral-100 pt-2 text-xs dark:border-neutral-800">
              {afcuAccounts.map((acc) => (
                <li
                  key={acc.accountId}
                  className="flex items-center justify-between text-neutral-600 dark:text-neutral-300"
                >
                  <span>{acc.name}</span>
                  <span className="font-mono font-medium">
                    {formatCents(acc.liveBalanceCents)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
              Click to expand {afcuAccounts.length} accounts
            </p>
          )}
        </div>

        {/* Capital One Balance Owed */}
        <div className="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
          <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-neutral-500">
            <CreditCard className="h-3.5 w-3.5" />
            Capital One Owed
          </p>
          <p className="mt-1.5 font-mono text-2xl font-bold tracking-tight text-neutral-900 dark:text-neutral-100">
            {formatCents(summary.capitalOneOwedCents)}
          </p>
          <div className="mt-1 flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
            {summary.capitalOnePendingChargesCents > 0 ? (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 font-mono text-[11px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                {formatCents(summary.capitalOnePendingChargesCents)} pending
              </span>
            ) : (
              <span>No pending charges</span>
            )}
          </div>
        </div>

        {/* Monthly Cashflow */}
        <div className="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-neutral-500">
            Cashflow ({summary.month})
          </p>
          <div className="mt-1.5 flex items-baseline justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-0.5 font-mono font-semibold text-emerald-600 dark:text-emerald-400">
              <ArrowUpRight className="h-3.5 w-3.5" />
              {formatCents(summary.cashflow.inflowsCents, { showSign: true })}
            </span>
            <span className="inline-flex items-center gap-0.5 font-mono font-semibold text-rose-600 dark:text-rose-400">
              <ArrowDownRight className="h-3.5 w-3.5" />
              {formatCents(-summary.cashflow.outflowsCents)}
            </span>
          </div>
          <p
            className={`mt-1.5 font-mono text-lg font-bold ${
              savingsPositive
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-rose-600 dark:text-rose-400"
            }`}
          >
            {formatCents(summary.cashflow.netSavingsCents, { showSign: true })}
            <span className="ml-1.5 font-sans text-[11px] font-normal text-neutral-500">
              net savings
            </span>
          </p>
        </div>
      </div>
    </section>
  );
}
