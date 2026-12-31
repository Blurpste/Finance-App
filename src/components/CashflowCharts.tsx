"use client";

import { useMemo } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatCents } from "@/lib/money";
import type { CategoryDTO, LedgerTransactionDTO } from "@/lib/types";

interface CashflowChartsProps {
  transactions: LedgerTransactionDTO[];
  categories: CategoryDTO[];
  month: string;
  currentNetLiquidCents: number;
}

export function CashflowCharts({
  transactions,
  categories,
  month,
  currentNetLiquidCents,
}: CashflowChartsProps) {
  const categorySpending = useMemo(() => {
    const byCat = new Map<string, number>();
    const catMeta = new Map(categories.map((c) => [c.id, c]));

    for (const txn of transactions) {
      if (txn.isTransfer === 1 || txn.amountCents >= 0) continue;
      if (!txn.occurredAt.startsWith(month)) continue;
      const key = txn.categoryId ?? "uncategorized";
      byCat.set(key, (byCat.get(key) ?? 0) + -txn.amountCents);
    }

    return Array.from(byCat.entries())
      .map(([id, cents]) => {
        const meta = catMeta.get(id);
        return {
          id,
          name: meta?.name ?? "Uncategorized",
          amountCents: cents,
          color: meta?.color ?? "#64748b",
        };
      })
      .sort((a, b) => b.amountCents - a.amountCents)
      .slice(0, 8);
  }, [transactions, categories, month]);

  const netTrend = useMemo(() => {
    // Build a daily net liquid delta series working backwards from live Net Liquid
    // using non-transfer transactions (transfers cancel out across accounts).
    const dailyDelta = new Map<string, number>();
    for (const txn of transactions) {
      if (txn.isTransfer === 1) continue;
      const day = txn.occurredAt.slice(0, 10);
      dailyDelta.set(day, (dailyDelta.get(day) ?? 0) + txn.amountCents);
    }

    const sortedDays = Array.from(dailyDelta.keys()).sort();
    if (sortedDays.length === 0) {
      return [];
    }

    let running = currentNetLiquidCents;
    const points: { date: string; netLiquidCents: number }[] = [];
    for (let i = sortedDays.length - 1; i >= 0; i -= 1) {
      const day = sortedDays[i]!;
      points.push({ date: day.slice(5), netLiquidCents: running });
      running -= dailyDelta.get(day) ?? 0;
    }

    return points.reverse().slice(-30);
  }, [transactions, currentNetLiquidCents]);

  return (
    <section className="grid gap-4 lg:grid-cols-2">
      {/* Spending by Category */}
      <div className="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
        <div className="mb-3">
          <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
            Spending by Category ({month})
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Excludes internal transfers &amp; credit card autopay
          </p>
        </div>
        {categorySpending.length === 0 ? (
          <div className="flex h-56 items-center justify-center rounded-lg border border-dashed border-neutral-200 text-xs text-neutral-400 dark:border-neutral-800">
            No categorized expenses for {month} yet.
          </div>
        ) : (
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={categorySpending}
                layout="vertical"
                margin={{ top: 4, right: 16, left: 8, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" opacity={0.2} horizontal={false} />
                <XAxis
                  type="number"
                  tickFormatter={(value: number) =>
                    formatCents(Math.round(value), { hideDecimalsWhenWhole: true })
                  }
                  tick={{ fontSize: 11 }}
                />
                <YAxis
                  type="category"
                  dataKey="name"
                  width={118}
                  tick={{ fontSize: 11 }}
                />
                <Tooltip
                  formatter={(value) => [
                    formatCents(Math.round(Number(value ?? 0))),
                    "Spent",
                  ]}
                  contentStyle={{
                    borderRadius: 8,
                    fontSize: 12,
                    borderColor: "#e5e5e5",
                  }}
                />
                <Bar dataKey="amountCents" radius={[0, 4, 4, 0]}>
                  {categorySpending.map((entry) => (
                    <Cell key={entry.id} fill={entry.color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Net Liquid Trend */}
      <div className="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
        <div className="mb-3">
          <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
            Net Liquid Trend
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Reconstructed daily balance from live Net Liquid &amp; non-transfer activity
          </p>
        </div>
        {netTrend.length === 0 ? (
          <div className="flex h-56 items-center justify-center rounded-lg border border-dashed border-neutral-200 text-xs text-neutral-400 dark:border-neutral-800">
            Sync or add transactions to plot your Net Liquid trend.
          </div>
        ) : (
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={netTrend}
                margin={{ top: 8, right: 16, left: 8, bottom: 4 }}
              >
                <defs>
                  <linearGradient id="netLiquidGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#16a34a" stopOpacity={0.3} />
                    <stop offset="95%" stopColor="#16a34a" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                <YAxis
                  tickFormatter={(value: number) =>
                    formatCents(Math.round(value), { hideDecimalsWhenWhole: true })
                  }
                  tick={{ fontSize: 11 }}
                  width={72}
                />
                <Tooltip
                  formatter={(value) => [
                    formatCents(Math.round(Number(value ?? 0))),
                    "Net Liquid",
                  ]}
                  contentStyle={{
                    borderRadius: 8,
                    fontSize: 12,
                    borderColor: "#e5e5e5",
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="netLiquidCents"
                  stroke="#16a34a"
                  strokeWidth={2}
                  fill="url(#netLiquidGrad)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </section>
  );
}
