"use client";

import { useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { centsToDollarInput, formatCents, parseDollarsToCents } from "@/lib/money";
import type { AccountSummaryDTO } from "@/lib/types";

interface AccountBalanceModalProps {
  account: AccountSummaryDTO | null;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}

export function AccountBalanceModal({
  account,
  onClose,
  onSaved,
}: AccountBalanceModalProps) {
  const [dollarsInput, setDollarsInput] = useState(
    account ? centsToDollarInput(account.liveBalanceCents) : ""
  );
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!account) {
    return null;
  }

  const isCard = account.type === "credit_card";

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const balanceCents = parseDollarsToCents(dollarsInput);
    if (balanceCents === null) {
      setError("Enter a valid dollar amount (e.g., 1250.50).");
      return;
    }

    setError(null);
    setSaving(true);
    try {
      const response = await fetch(`/api/accounts/${account.accountId}/anchor`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          balanceCents,
          anchoredAt: new Date().toISOString(),
          source: "manual",
          note: note.trim() || "Reconciled against live bank view",
        }),
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? "Failed to update balance anchor");
      }
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-xl border border-neutral-200 bg-white p-5 shadow-xl dark:border-neutral-800 dark:bg-neutral-900">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
              Set Current Balance
            </h3>
            <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
              {account.name} · Current computed:{" "}
              <span className="font-mono font-medium">
                {formatCents(account.liveBalanceCents)}
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-md p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <p className="rounded-lg bg-neutral-50 px-3 py-2 text-xs text-neutral-600 dark:bg-neutral-950 dark:text-neutral-400">
            {isCard
              ? "For credit cards, enter the total amount owed as a positive dollar figure (e.g., 420.50). Only transactions occurring after right now will adjust this balance."
              : "Enter your current available cash balance from your bank app. Only transactions occurring after right now will adjust this balance."}
          </p>

          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-700 dark:text-neutral-300">
              {isCard ? "Amount Owed ($)" : "Current Balance ($)"}
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={dollarsInput}
              onChange={(e) => setDollarsInput(e.target.value)}
              placeholder={isCard ? "420.50" : "1500.00"}
              autoFocus
              className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-base font-semibold text-neutral-900 outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-700 dark:text-neutral-300">
              Note (optional)
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Matched bank app"
              className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
            />
          </div>

          {error && (
            <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-neutral-300 px-3.5 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {saving ? "Saving…" : "Save Balance Anchor"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
