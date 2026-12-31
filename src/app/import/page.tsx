"use client";

import { useCallback, useEffect, useState, type DragEvent } from "react";
import { Check, Copy, FileUp, MailWarning } from "lucide-react";
import { AppNav } from "@/components/AppNav";
import { formatShortDate, parseDollarsToCents } from "@/lib/money";
import type {
  AccountSummaryDTO,
  RawEmailDTO,
  SummaryResponseDTO,
} from "@/lib/types";

interface ImportResult {
  rowsParsed: number;
  txnsInserted: number;
  txnsSkippedDuplicate: number;
  txnsReconciled: number;
  transfersPaired: number;
  rulesMatched: number;
  anchorUpdated: boolean;
}

function anonymizeForFixture(email: RawEmailDTO): string {
  const redact = (text: string) =>
    text
      .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "alerts@example.com")
      .replace(/\b(?:X{2,}|\*{2,})\d{2,}\b/gi, "XXXX0000")
      .replace(/(?<!\$)\b\d{4,}\b/g, "0000");

  return JSON.stringify(
    {
      description: "Anonymized fixture copied from Raw Email Inspector",
      email: {
        id: `<fixture-${email.imapUid ?? "000"}@example.com>`,
        imapUid: email.imapUid ?? 0,
        fromAddress: email.fromAddress,
        subject: redact(email.subject),
        receivedAt: email.receivedAt,
        bodyText: redact(email.bodyText),
      },
      expected: [],
    },
    null,
    2
  );
}

export default function ImportPage() {
  const [accounts, setAccounts] = useState<AccountSummaryDTO[]>([]);
  const [unparsedEmails, setUnparsedEmails] = useState<RawEmailDTO[]>([]);
  const [accountId, setAccountId] = useState("afcu_classic_checking");
  const [anchorDollars, setAnchorDollars] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    const [summaryRes, importRes] = await Promise.all([
      fetch("/api/summary", { cache: "no-store" }),
      fetch("/api/import", { cache: "no-store" }),
    ]);
    if (summaryRes.ok) {
      const s = (await summaryRes.json()) as SummaryResponseDTO;
      setAccounts(s.accounts);
    }
    if (importRes.ok) {
      const imp = (await importRes.json()) as { unparsedEmails: RawEmailDTO[] };
      setUnparsedEmails(imp.unparsedEmails);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const uploadFile = async (file: File) => {
    setError(null);
    setResult(null);
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("accountId", accountId);

      if (anchorDollars.trim().length > 0) {
        const cents = parseDollarsToCents(anchorDollars);
        if (cents === null) {
          throw new Error("Ending balance anchor must be a valid dollar amount.");
        }
        form.append("anchorBalanceCents", String(cents));
      }

      const res = await fetch("/api/import", {
        method: "POST",
        body: form,
      });
      const json = (await res.json()) as ImportResult & { error?: string };
      if (!res.ok) {
        throw new Error(json.error ?? "Import failed");
      }

      setResult(json);
      setAnchorDollars("");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    const file = event.dataTransfer.files[0];
    if (file) {
      void uploadFile(file);
    }
  };

  const copyFixture = async (email: RawEmailDTO) => {
    await navigator.clipboard.writeText(anonymizeForFixture(email));
    setCopiedId(email.id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
      <AppNav />

      <main className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Statement Import &amp; Parser Diagnostics
          </h1>
          <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
            Upload AFCU or Capital One CSV/QFX/OFX exports to backfill history
            and reconcile pending tip adjustments.
          </p>
        </div>

        {/* Upload card */}
        <section className="rounded-xl border border-neutral-200 bg-white p-5 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
          <div className="mb-4 grid gap-3 text-xs sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-medium text-neutral-600 dark:text-neutral-300">
                Target Account
              </label>
              <select
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 dark:border-neutral-700 dark:bg-neutral-950"
              >
                {accounts.map((a) => (
                  <option key={a.accountId} value={a.accountId}>
                    {a.name} ({a.institution === "afcu" ? "AFCU" : "Capital One"})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-medium text-neutral-600 dark:text-neutral-300">
                Optional Ending Balance Anchor ($)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={anchorDollars}
                onChange={(e) => setAnchorDollars(e.target.value)}
                placeholder="Leave blank to keep existing anchor"
                className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono dark:border-neutral-700 dark:bg-neutral-950"
              />
            </div>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
            className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition ${
              dragActive
                ? "border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/20"
                : "border-neutral-300 bg-neutral-50/50 dark:border-neutral-700 dark:bg-neutral-950/40"
            }`}
          >
            <FileUp className="mb-2 h-8 w-8 text-neutral-400" />
            <p className="text-sm font-medium">
              Drag and drop a CSV, QFX, or OFX file here
            </p>
            <p className="mt-1 text-xs text-neutral-500">
              Re-importing the same file is 100% idempotent (zero duplicates)
            </p>
            <label className="mt-4 inline-flex cursor-pointer items-center rounded-lg bg-neutral-900 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-600 dark:bg-neutral-100 dark:text-neutral-900">
              <span>{uploading ? "Importing…" : "Choose File"}</span>
              <input
                type="file"
                accept=".csv,.qfx,.ofx,text/csv"
                disabled={uploading}
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void uploadFile(file);
                  e.target.value = "";
                }}
              />
            </label>
          </div>

          {error && (
            <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
              {error}
            </div>
          )}

          {result && (
            <div className="mt-4 grid gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 sm:grid-cols-5 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
              <div>
                <p className="text-[10px] uppercase opacity-75">Parsed</p>
                <p className="font-mono text-base font-bold">{result.rowsParsed}</p>
              </div>
              <div>
                <p className="text-[10px] uppercase opacity-75">Inserted</p>
                <p className="font-mono text-base font-bold">{result.txnsInserted}</p>
              </div>
              <div>
                <p className="text-[10px] uppercase opacity-75">Duplicates</p>
                <p className="font-mono text-base font-bold">
                  {result.txnsSkippedDuplicate}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase opacity-75">Reconciled</p>
                <p className="font-mono text-base font-bold">
                  {result.txnsReconciled}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase opacity-75">Rules Applied</p>
                <p className="font-mono text-base font-bold">{result.rulesMatched}</p>
              </div>
            </div>
          )}
        </section>

        {/* Raw unparsed emails inspector */}
        <section className="rounded-xl border border-neutral-200 bg-white p-5 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
          <div className="mb-3 flex items-center gap-2">
            <MailWarning className="h-4 w-4 text-amber-600 dark:text-amber-400" />
            <h2 className="text-sm font-semibold">
              Unparsed Bank Emails ({unparsedEmails.length})
            </h2>
          </div>

          {unparsedEmails.length === 0 ? (
            <p className="py-6 text-center text-xs text-neutral-400">
              No emails are currently flagged as <code>needs_parser</code>.
            </p>
          ) : (
            <div className="space-y-3">
              {unparsedEmails.map((email) => (
                <div
                  key={email.id}
                  className="rounded-lg border border-amber-200 bg-amber-50/40 p-3 dark:border-amber-900/60 dark:bg-amber-950/20"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold">{email.subject}</p>
                      <p className="text-[11px] text-neutral-500">
                        {email.fromAddress} · {formatShortDate(email.receivedAt)} ·{" "}
                        {email.institution ?? "unknown"}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void copyFixture(email)}
                      className="inline-flex items-center gap-1 rounded border border-neutral-300 bg-white px-2.5 py-1 text-[11px] font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900"
                    >
                      {copiedId === email.id ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-600" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          Copy Anonymized Fixture
                        </>
                      )}
                    </button>
                  </div>
                  {email.parseError && (
                    <p className="mt-1.5 text-[11px] text-amber-800 dark:text-amber-300">
                      {email.parseError}
                    </p>
                  )}
                  <pre className="mt-2 max-h-40 overflow-auto rounded border border-neutral-200 bg-white p-2 font-mono text-[11px] text-neutral-700 dark:border-neutral-800 dark:bg-neutral-950 dark:text-neutral-300">
                    {email.bodyText}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
