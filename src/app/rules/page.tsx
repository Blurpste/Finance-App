"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Play, Plus, Trash2 } from "lucide-react";
import { AppNav } from "@/components/AppNav";
import type {
  CategoryDTO,
  MerchantRuleDTO,
  SummaryResponseDTO,
} from "@/lib/types";

export default function RulesPage() {
  const [rules, setRules] = useState<MerchantRuleDTO[]>([]);
  const [categories, setCategories] = useState<CategoryDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [institution, setInstitution] = useState("");
  const [matchType, setMatchType] = useState<"contains" | "exact" | "regex">(
    "contains"
  );
  const [pattern, setPattern] = useState("");
  const [cleanName, setCleanName] = useState("");
  const [categoryId, setCategoryId] = useState("groceries");
  const [isTransfer, setIsTransfer] = useState(false);
  const [priority, setPriority] = useState("100");
  const [submitting, setSubmitting] = useState(false);
  const [backfilling, setBackfilling] = useState(false);

  const loadData = useCallback(async () => {
    setError(null);
    const [rulesRes, summaryRes] = await Promise.all([
      fetch("/api/rules", { cache: "no-store" }),
      fetch("/api/summary", { cache: "no-store" }),
    ]);
    if (!rulesRes.ok) throw new Error("Failed to load rules");
    if (!summaryRes.ok) throw new Error("Failed to load categories");

    const rulesJson = (await rulesRes.json()) as { rules: MerchantRuleDTO[] };
    const summaryJson = (await summaryRes.json()) as SummaryResponseDTO;
    setRules(rulesJson.rules);
    setCategories(summaryJson.categories);
  }, []);

  useEffect(() => {
    void loadData()
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [loadData]);

  const handleAdd = async (event: FormEvent) => {
    event.preventDefault();
    if (!pattern.trim() || !cleanName.trim() || !categoryId) {
      setError("Pattern, clean name, and category are required.");
      return;
    }

    const parsedPriority = Number.parseInt(priority, 10);
    setSubmitting(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/rules", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          institution:
            institution === "afcu" || institution === "capital_one"
              ? institution
              : null,
          matchType,
          pattern: pattern.trim(),
          cleanName: cleanName.trim(),
          categoryId,
          isTransfer,
          priority: Number.isInteger(parsedPriority) ? parsedPriority : 100,
          backfill: true,
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        backfilledCount?: number;
      };
      if (!res.ok) {
        throw new Error(json.error ?? "Failed to create rule");
      }

      setPattern("");
      setCleanName("");
      setIsTransfer(false);
      setMessage(
        `Rule created${json.backfilledCount ? ` and applied to ${json.backfilledCount} unreviewed transaction(s)` : ""}.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id: number) => {
    setError(null);
    setMessage(null);
    const res = await fetch(`/api/rules?id=${id}`, { method: "DELETE" });
    if (!res.ok) {
      const json = (await res.json()) as { error?: string };
      setError(json.error ?? "Failed to delete rule");
      return;
    }
    setMessage("Rule deleted.");
    await loadData();
  };

  const handleBackfill = async () => {
    setBackfilling(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/rules", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "backfill" }),
      });
      const json = (await res.json()) as {
        error?: string;
        totalScanned?: number;
        ruleMatched?: number;
      };
      if (!res.ok) {
        throw new Error(json.error ?? "Backfill failed");
      }
      setMessage(
        `Scanned ${json.totalScanned ?? 0} unreviewed transaction(s); matched ${json.ruleMatched ?? 0}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBackfilling(false);
    }
  };

  const categoryNameById = new Map(categories.map((c) => [c.id, c.name]));

  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
      <AppNav />

      <main className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">
              Merchant Rules
            </h1>
            <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
              Tier 1 deterministic rules run before AI categorization (lower
              priority number runs first).
            </p>
          </div>
          <button
            type="button"
            disabled={backfilling}
            onClick={() => void handleBackfill()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {backfilling ? "Running…" : "Re-run Rules on Unreviewed"}
          </button>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
            {error}
          </div>
        )}
        {message && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
            {message}
          </div>
        )}

        {/* Create rule form */}
        <form
          onSubmit={handleAdd}
          className="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900"
        >
          <h2 className="mb-3 text-sm font-semibold">Add Rule</h2>
          <div className="grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-6">
            <div>
              <label className="mb-1 block font-medium text-neutral-500">
                Bank Scope
              </label>
              <select
                value={institution}
                onChange={(e) => setInstitution(e.target.value)}
                className="w-full rounded border border-neutral-300 bg-white px-2 py-1.5 dark:border-neutral-700 dark:bg-neutral-950"
              >
                <option value="">All banks</option>
                <option value="afcu">AFCU</option>
                <option value="capital_one">Capital One</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block font-medium text-neutral-500">
                Match Type
              </label>
              <select
                value={matchType}
                onChange={(e) =>
                  setMatchType(e.target.value as "contains" | "exact" | "regex")
                }
                className="w-full rounded border border-neutral-300 bg-white px-2 py-1.5 dark:border-neutral-700 dark:bg-neutral-950"
              >
                <option value="contains">Contains</option>
                <option value="exact">Exact</option>
                <option value="regex">Regex</option>
              </select>
            </div>
            <div className="lg:col-span-2">
              <label className="mb-1 block font-medium text-neutral-500">
                Pattern
              </label>
              <input
                type="text"
                value={pattern}
                onChange={(e) => setPattern(e.target.value)}
                placeholder="TRADER JOE"
                className="w-full rounded border border-neutral-300 bg-white px-2 py-1.5 font-mono dark:border-neutral-700 dark:bg-neutral-950"
              />
            </div>
            <div className="lg:col-span-2">
              <label className="mb-1 block font-medium text-neutral-500">
                Clean Name
              </label>
              <input
                type="text"
                value={cleanName}
                onChange={(e) => setCleanName(e.target.value)}
                placeholder="Trader Joe's"
                className="w-full rounded border border-neutral-300 bg-white px-2 py-1.5 dark:border-neutral-700 dark:bg-neutral-950"
              />
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-end gap-3 text-xs">
            <div className="min-w-[180px]">
              <label className="mb-1 block font-medium text-neutral-500">
                Category
              </label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full rounded border border-neutral-300 bg-white px-2 py-1.5 dark:border-neutral-700 dark:bg-neutral-950"
              >
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="w-24">
              <label className="mb-1 block font-medium text-neutral-500">
                Priority
              </label>
              <input
                type="number"
                min={1}
                max={10000}
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
                className="w-full rounded border border-neutral-300 bg-white px-2 py-1.5 font-mono dark:border-neutral-700 dark:bg-neutral-950"
              />
            </div>
            <label className="mb-1.5 inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={isTransfer}
                onChange={(e) => setIsTransfer(e.target.checked)}
              />
              Transfer
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="ml-auto inline-flex items-center gap-1 rounded-lg bg-neutral-900 px-3.5 py-1.5 font-semibold text-white hover:bg-neutral-700 disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900"
            >
              <Plus className="h-3.5 w-3.5" />
              {submitting ? "Adding…" : "Add Rule"}
            </button>
          </div>
        </form>

        {/* Rules table */}
        <div className="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
          {loading ? (
            <p className="text-xs text-neutral-500">Loading rules…</p>
          ) : rules.length === 0 ? (
            <p className="py-8 text-center text-xs text-neutral-400">
              No rules yet. Approve a transaction in the Needs Review queue or
              add one above.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-neutral-200 text-[11px] font-semibold uppercase tracking-wider text-neutral-500 dark:border-neutral-800">
                    <th className="py-2 pr-3">Priority</th>
                    <th className="py-2 pr-3">Scope</th>
                    <th className="py-2 pr-3">Match</th>
                    <th className="py-2 pr-3">Pattern</th>
                    <th className="py-2 pr-3">Clean Name</th>
                    <th className="py-2 pr-3">Category</th>
                    <th className="py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                  {rules.map((rule) => (
                    <tr key={rule.id}>
                      <td className="py-2.5 pr-3 font-mono text-neutral-500">
                        {rule.priority}
                      </td>
                      <td className="py-2.5 pr-3 uppercase text-neutral-600 dark:text-neutral-300">
                        {rule.institution ?? "all"}
                      </td>
                      <td className="py-2.5 pr-3 text-neutral-500">
                        {rule.matchType}
                      </td>
                      <td className="py-2.5 pr-3 font-mono font-medium">
                        {rule.pattern}
                      </td>
                      <td className="py-2.5 pr-3 font-medium">
                        {rule.cleanName}
                      </td>
                      <td className="py-2.5 pr-3">
                        {categoryNameById.get(rule.categoryId) ?? rule.categoryId}
                        {rule.isTransfer === 1 ? " (transfer)" : ""}
                      </td>
                      <td className="py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => void handleDelete(rule.id)}
                          aria-label={`Delete rule ${rule.pattern}`}
                          className="rounded p-1 text-neutral-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
