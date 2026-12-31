"use client";

import { useMemo, useState, type FormEvent } from "react";
import {
  ArrowLeftRight,
  Link2,
  Plus,
  Search,
  Unlink,
  X,
} from "lucide-react";
import { formatCents, formatShortDate, parseDollarsToCents } from "@/lib/money";
import type {
  AccountSummaryDTO,
  CategoryDTO,
  LedgerTransactionDTO,
} from "@/lib/types";

interface TransactionTableProps {
  transactions: LedgerTransactionDTO[];
  accounts: AccountSummaryDTO[];
  categories: CategoryDTO[];
  onRefresh: () => Promise<void> | void;
}

interface InlineEditDraft {
  cleanName: string;
  categoryId: string;
  notes: string;
  isTransfer: boolean;
  linkPartnerId: string;
}

export function TransactionTable({
  transactions,
  accounts,
  categories,
  onRefresh,
}: TransactionTableProps) {
  const [search, setSearch] = useState("");
  const [accountFilter, setAccountFilter] = useState("");
  const [institutionFilter, setInstitutionFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [directionFilter, setDirectionFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<InlineEditDraft | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const [showManualModal, setShowManualModal] = useState(false);
  const [manualAccountId, setManualAccountId] = useState(
    accounts[0]?.accountId ?? "afcu_classic_checking"
  );
  const [manualDate, setManualDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [manualAmount, setManualAmount] = useState("");
  const [manualDirection, setManualDirection] = useState<"outflow" | "inflow">(
    "outflow"
  );
  const [manualDescription, setManualDescription] = useState("");
  const [manualCategoryId, setManualCategoryId] = useState("");
  const [manualNotes, setManualNotes] = useState("");
  const [manualError, setManualError] = useState<string | null>(null);
  const [savingManual, setSavingManual] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return transactions.filter((txn) => {
      if (q) {
        const hay = `${txn.cleanName ?? ""} ${txn.rawDescription} ${txn.notes ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (accountFilter && txn.accountId !== accountFilter) return false;
      if (institutionFilter && txn.institution !== institutionFilter) return false;
      if (categoryFilter && (txn.categoryId ?? "uncategorized") !== categoryFilter) {
        return false;
      }
      if (directionFilter === "inflow" && (txn.isTransfer === 1 || txn.amountCents <= 0)) {
        return false;
      }
      if (directionFilter === "outflow" && (txn.isTransfer === 1 || txn.amountCents >= 0)) {
        return false;
      }
      if (directionFilter === "transfer" && txn.isTransfer !== 1) return false;
      if (statusFilter && txn.status !== statusFilter) return false;
      if (fromDate && txn.occurredAt.slice(0, 10) < fromDate) return false;
      if (toDate && txn.occurredAt.slice(0, 10) > toDate) return false;
      return true;
    });
  }, [
    transactions,
    search,
    accountFilter,
    institutionFilter,
    categoryFilter,
    directionFilter,
    statusFilter,
    fromDate,
    toDate,
  ]);

  const startEdit = (txn: LedgerTransactionDTO) => {
    if (editingId === txn.id) {
      setEditingId(null);
      setEditDraft(null);
      return;
    }
    setEditingId(txn.id);
    setEditDraft({
      cleanName: txn.cleanName ?? txn.rawDescription,
      categoryId: txn.categoryId ?? "",
      notes: txn.notes ?? "",
      isTransfer: txn.isTransfer === 1,
      linkPartnerId: "",
    });
  };

  const candidatePartners = (txn: LedgerTransactionDTO) =>
    transactions.filter(
      (other) =>
        other.id !== txn.id &&
        other.accountId !== txn.accountId &&
        other.transferPairId === null &&
        other.amountCents === -txn.amountCents
    );

  const saveInlineEdit = async (txn: LedgerTransactionDTO) => {
    if (!editDraft) return;
    setSavingEdit(true);
    try {
      const pairId = editDraft.linkPartnerId
        ? crypto.randomUUID()
        : undefined;

      const res = await fetch(`/api/transactions/${txn.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cleanName: editDraft.cleanName.trim() || txn.rawDescription,
          categoryId: editDraft.categoryId || null,
          notes: editDraft.notes.trim() || null,
          isTransfer: editDraft.isTransfer || Boolean(pairId),
          transferPairId: pairId,
        }),
      });
      if (!res.ok) {
        const err = (await res.json()) as { error?: string };
        throw new Error(err.error ?? "Failed to update transaction");
      }

      if (pairId && editDraft.linkPartnerId) {
        await fetch(`/api/transactions/${editDraft.linkPartnerId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            isTransfer: true,
            categoryId: "transfer",
            transferPairId: pairId,
          }),
        });
      }

      setEditingId(null);
      setEditDraft(null);
      await onRefresh();
    } finally {
      setSavingEdit(false);
    }
  };

  const unlinkTransfer = async (txn: LedgerTransactionDTO) => {
    setSavingEdit(true);
    try {
      await fetch(`/api/transactions/${txn.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ unlinkTransfer: true }),
      });
      setEditingId(null);
      setEditDraft(null);
      await onRefresh();
    } finally {
      setSavingEdit(false);
    }
  };

  const submitManual = async (event: FormEvent) => {
    event.preventDefault();
    const absCents = parseDollarsToCents(manualAmount);
    if (absCents === null || absCents <= 0) {
      setManualError("Enter a positive dollar amount (e.g., 14.50).");
      return;
    }
    if (!manualDescription.trim()) {
      setManualError("Enter a description.");
      return;
    }

    setManualError(null);
    setSavingManual(true);
    try {
      const signedCents = manualDirection === "inflow" ? absCents : -absCents;
      const res = await fetch("/api/transactions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          accountId: manualAccountId,
          occurredAt: `${manualDate}T12:00:00.000Z`,
          amountCents: signedCents,
          rawDescription: manualDescription.trim(),
          cleanName: manualDescription.trim(),
          categoryId: manualCategoryId || null,
          notes: manualNotes.trim() || null,
          status: "posted",
        }),
      });
      if (!res.ok) {
        const json = (await res.json()) as { error?: string };
        throw new Error(json.error ?? "Failed to create transaction");
      }

      setManualAmount("");
      setManualDescription("");
      setManualNotes("");
      setShowManualModal(false);
      await onRefresh();
    } catch (err) {
      setManualError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingManual(false);
    }
  };

  return (
    <section className="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
            Transaction Ledger ({filtered.length})
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Click any row to edit details or link/unlink transfers
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowManualModal(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-neutral-700 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-300"
        >
          <Plus className="h-3.5 w-3.5" />
          Add Manual Transaction
        </button>
      </div>

      {/* Filter bar */}
      <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
        <div className="relative xl:col-span-2">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search merchant or description…"
            className="w-full rounded-md border border-neutral-300 bg-white py-1.5 pl-8 pr-2.5 text-xs outline-none focus:border-emerald-500 dark:border-neutral-700 dark:bg-neutral-950"
          />
        </div>

        <select
          value={accountFilter}
          onChange={(e) => setAccountFilter(e.target.value)}
          className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-xs dark:border-neutral-700 dark:bg-neutral-950"
        >
          <option value="">All accounts</option>
          {accounts.map((a) => (
            <option key={a.accountId} value={a.accountId}>
              {a.name}
            </option>
          ))}
        </select>

        <select
          value={institutionFilter}
          onChange={(e) => setInstitutionFilter(e.target.value)}
          className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-xs dark:border-neutral-700 dark:bg-neutral-950"
        >
          <option value="">All banks</option>
          <option value="afcu">AFCU</option>
          <option value="capital_one">Capital One</option>
        </select>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-xs dark:border-neutral-700 dark:bg-neutral-950"
        >
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>

        <select
          value={directionFilter}
          onChange={(e) => setDirectionFilter(e.target.value)}
          className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-xs dark:border-neutral-700 dark:bg-neutral-950"
        >
          <option value="">All directions</option>
          <option value="inflow">Inflow (+)</option>
          <option value="outflow">Outflow (−)</option>
          <option value="transfer">Transfer</option>
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-xs dark:border-neutral-700 dark:bg-neutral-950"
        >
          <option value="">All statuses</option>
          <option value="pending">Pending</option>
          <option value="posted">Posted</option>
        </select>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-neutral-500">
        <span>Date range:</span>
        <input
          type="date"
          value={fromDate}
          onChange={(e) => setFromDate(e.target.value)}
          className="rounded border border-neutral-300 bg-white px-2 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-950"
        />
        <span>to</span>
        <input
          type="date"
          value={toDate}
          onChange={(e) => setToDate(e.target.value)}
          className="rounded border border-neutral-300 bg-white px-2 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-950"
        />
        {(search ||
          accountFilter ||
          institutionFilter ||
          categoryFilter ||
          directionFilter ||
          statusFilter ||
          fromDate ||
          toDate) && (
          <button
            type="button"
            onClick={() => {
              setSearch("");
              setAccountFilter("");
              setInstitutionFilter("");
              setCategoryFilter("");
              setDirectionFilter("");
              setStatusFilter("");
              setFromDate("");
              setToDate("");
            }}
            className="ml-auto text-xs font-medium text-emerald-600 hover:underline dark:text-emerald-400"
          >
            Clear filters
          </button>
        )}
      </div>

      {/* Table */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[700px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-neutral-200 text-[11px] font-semibold uppercase tracking-wider text-neutral-500 dark:border-neutral-800">
              <th className="py-2 pr-3">Date</th>
              <th className="py-2 pr-3">Account</th>
              <th className="py-2 pr-3">Merchant</th>
              <th className="py-2 pr-3">Category</th>
              <th className="py-2 pr-3">Status</th>
              <th className="py-2 text-right">Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/70">
            {filtered.length === 0 ? (
              <tr>
                <td
                  colSpan={6}
                  className="py-10 text-center text-xs text-neutral-400"
                >
                  No transactions match the current filters.
                </td>
              </tr>
            ) : (
              filtered.map((txn) => {
                const isEditing = editingId === txn.id && editDraft !== null;
                const partners = isEditing ? candidatePartners(txn) : [];

                return (
                  <FragmentRow key={txn.id}>
                    <tr
                      onClick={() => startEdit(txn)}
                      className={`cursor-pointer transition-colors hover:bg-neutral-50 dark:hover:bg-neutral-800/50 ${
                        isEditing ? "bg-neutral-50 dark:bg-neutral-800/50" : ""
                      }`}
                    >
                      <td className="whitespace-nowrap py-2.5 pr-3 text-neutral-600 dark:text-neutral-300">
                        {formatShortDate(txn.occurredAt)}
                      </td>
                      <td className="whitespace-nowrap py-2.5 pr-3">
                        <span
                          className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            txn.institution === "afcu"
                              ? "bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                              : "bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300"
                          }`}
                        >
                          {txn.accountName}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="flex items-center gap-1.5 font-medium text-neutral-900 dark:text-neutral-100">
                          {txn.isTransfer === 1 && (
                            <ArrowLeftRight className="h-3 w-3 shrink-0 text-neutral-400" />
                          )}
                          <span>{txn.cleanName ?? txn.rawDescription}</span>
                        </div>
                        {txn.cleanName && (
                          <div className="truncate font-mono text-[10px] text-neutral-400">
                            {txn.rawDescription}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap py-2.5 pr-3">
                        {txn.categoryName ? (
                          <span
                            className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold text-white"
                            style={{
                              backgroundColor: txn.categoryColor ?? "#64748b",
                            }}
                          >
                            {txn.categoryName}
                          </span>
                        ) : (
                          <span className="text-neutral-400">Uncategorized</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap py-2.5 pr-3">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            txn.status === "pending"
                              ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                              : "bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                          }`}
                        >
                          {txn.status}
                        </span>
                      </td>
                      <td
                        className={`whitespace-nowrap py-2.5 text-right font-mono font-semibold ${
                          txn.isTransfer === 1
                            ? "text-neutral-500"
                            : txn.amountCents >= 0
                              ? "text-emerald-600 dark:text-emerald-400"
                              : "text-rose-600 dark:text-rose-400"
                        }`}
                      >
                        {formatCents(txn.amountCents, { showSign: true })}
                      </td>
                    </tr>

                    {isEditing && editDraft && (
                      <tr className="bg-neutral-50 dark:bg-neutral-950/60">
                        <td colSpan={6} className="p-3">
                          <div className="grid gap-3 md:grid-cols-4">
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-neutral-500">
                                Clean Name
                              </label>
                              <input
                                type="text"
                                value={editDraft.cleanName}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    cleanName: e.target.value,
                                  })
                                }
                                className="w-full rounded border border-neutral-300 bg-white px-2 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-900"
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-neutral-500">
                                Category
                              </label>
                              <select
                                value={editDraft.categoryId}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    categoryId: e.target.value,
                                  })
                                }
                                className="w-full rounded border border-neutral-300 bg-white px-2 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-900"
                              >
                                <option value="">None</option>
                                {categories.map((cat) => (
                                  <option key={cat.id} value={cat.id}>
                                    {cat.name}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="md:col-span-2">
                              <label className="mb-1 block text-[11px] font-medium text-neutral-500">
                                Notes
                              </label>
                              <input
                                type="text"
                                value={editDraft.notes}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    notes: e.target.value,
                                  })
                                }
                                placeholder="Add a note…"
                                className="w-full rounded border border-neutral-300 bg-white px-2 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-900"
                              />
                            </div>
                          </div>

                          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                            <div className="flex flex-wrap items-center gap-3">
                              <label className="inline-flex items-center gap-1.5 text-xs">
                                <input
                                  type="checkbox"
                                  checked={editDraft.isTransfer}
                                  onChange={(e) =>
                                    setEditDraft({
                                      ...editDraft,
                                      isTransfer: e.target.checked,
                                    })
                                  }
                                />
                                Mark as transfer
                              </label>

                              {txn.transferPairId ? (
                                <button
                                  type="button"
                                  disabled={savingEdit}
                                  onClick={() => void unlinkTransfer(txn)}
                                  className="inline-flex items-center gap-1 rounded border border-amber-300 px-2 py-1 text-xs text-amber-800 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300"
                                >
                                  <Unlink className="h-3 w-3" />
                                  Unlink transfer pair
                                </button>
                              ) : (
                                partners.length > 0 && (
                                  <div className="inline-flex items-center gap-1.5">
                                    <Link2 className="h-3.5 w-3.5 text-neutral-400" />
                                    <select
                                      value={editDraft.linkPartnerId}
                                      onChange={(e) =>
                                        setEditDraft({
                                          ...editDraft,
                                          linkPartnerId: e.target.value,
                                        })
                                      }
                                      className="rounded border border-neutral-300 bg-white px-2 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-900"
                                    >
                                      <option value="">
                                        Link opposite transaction…
                                      </option>
                                      {partners.map((p) => (
                                        <option key={p.id} value={p.id}>
                                          {formatShortDate(p.occurredAt)} ·{" "}
                                          {p.accountName} ·{" "}
                                          {formatCents(p.amountCents, {
                                            showSign: true,
                                          })}{" "}
                                          ({p.cleanName ?? p.rawDescription})
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                )
                              )}
                            </div>

                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingId(null);
                                  setEditDraft(null);
                                }}
                                className="rounded border border-neutral-300 px-2.5 py-1 text-xs dark:border-neutral-700"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={savingEdit}
                                onClick={() => void saveInlineEdit(txn)}
                                className="rounded bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                              >
                                {savingEdit ? "Saving…" : "Save"}
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </FragmentRow>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Add Manual Transaction Modal */}
      {showManualModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-xl border border-neutral-200 bg-white p-5 shadow-xl dark:border-neutral-800 dark:bg-neutral-900">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold">Add Manual Transaction</h3>
              <button
                type="button"
                onClick={() => setShowManualModal(false)}
                className="rounded p-1 text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={submitManual} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium">Account</label>
                  <select
                    value={manualAccountId}
                    onChange={(e) => setManualAccountId(e.target.value)}
                    className="w-full rounded border border-neutral-300 bg-white px-2.5 py-1.5 dark:border-neutral-700 dark:bg-neutral-950"
                  >
                    {accounts.map((a) => (
                      <option key={a.accountId} value={a.accountId}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium">Date</label>
                  <input
                    type="date"
                    value={manualDate}
                    onChange={(e) => setManualDate(e.target.value)}
                    className="w-full rounded border border-neutral-300 bg-white px-2.5 py-1.5 dark:border-neutral-700 dark:bg-neutral-950"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium">Direction</label>
                  <select
                    value={manualDirection}
                    onChange={(e) =>
                      setManualDirection(e.target.value as "outflow" | "inflow")
                    }
                    className="w-full rounded border border-neutral-300 bg-white px-2.5 py-1.5 dark:border-neutral-700 dark:bg-neutral-950"
                  >
                    <option value="outflow">Outflow (−)</option>
                    <option value="inflow">Inflow (+)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium">Amount ($)</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={manualAmount}
                    onChange={(e) => setManualAmount(e.target.value)}
                    placeholder="14.50"
                    className="w-full rounded border border-neutral-300 bg-white px-2.5 py-1.5 font-mono dark:border-neutral-700 dark:bg-neutral-950"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium">Description</label>
                <input
                  type="text"
                  value={manualDescription}
                  onChange={(e) => setManualDescription(e.target.value)}
                  placeholder="Coffee shop cash purchase"
                  className="w-full rounded border border-neutral-300 bg-white px-2.5 py-1.5 dark:border-neutral-700 dark:bg-neutral-950"
                />
              </div>

              <div>
                <label className="mb-1 block font-medium">Category</label>
                <select
                  value={manualCategoryId}
                  onChange={(e) => setManualCategoryId(e.target.value)}
                  className="w-full rounded border border-neutral-300 bg-white px-2.5 py-1.5 dark:border-neutral-700 dark:bg-neutral-950"
                >
                  <option value="">Uncategorized</option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block font-medium">Notes (optional)</label>
                <input
                  type="text"
                  value={manualNotes}
                  onChange={(e) => setManualNotes(e.target.value)}
                  className="w-full rounded border border-neutral-300 bg-white px-2.5 py-1.5 dark:border-neutral-700 dark:bg-neutral-950"
                />
              </div>

              {manualError && (
                <p className="rounded bg-rose-50 px-2.5 py-1.5 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300">
                  {manualError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowManualModal(false)}
                  className="rounded-lg border border-neutral-300 px-3 py-1.5 dark:border-neutral-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingManual}
                  className="rounded-lg bg-emerald-600 px-4 py-1.5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {savingManual ? "Saving…" : "Add Transaction"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}

function FragmentRow({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
