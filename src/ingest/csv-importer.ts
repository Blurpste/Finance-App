import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FinanceDb } from "@/db";
import {
  accounts,
  balanceAnchors,
  reconciledFingerprints,
  syncRuns,
  transactions,
  type Institution,
} from "@/db/schema";
import { applyMerchantRules } from "@/ledger/categorize";
import { createCsvFingerprint } from "@/ledger/fingerprint";
import { reconcileTransactions } from "@/ledger/reconcile";

export interface ParsedStatementRow {
  dateYyyyMmDd: string;
  occurredAt: string;
  /** Standardized integer cents: + inflow, - outflow. */
  amountCents: number;
  rawDescription: string;
}

/**
 * Parses a signed money string (e.g. "-48.00", "($12.50)", "$1,850.25") into
 * integer cents without floating-point math.
 */
function parseSignedMoneyToCents(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let negative = false;
  let body = trimmed;
  if (body.startsWith("(") && body.endsWith(")")) {
    negative = true;
    body = body.slice(1, -1).trim();
  }
  if (body.startsWith("-")) {
    negative = true;
    body = body.slice(1).trim();
  } else if (body.startsWith("+")) {
    body = body.slice(1).trim();
  }
  body = body.replace(/^\$/, "").trim();

  const match = body.match(/^([\d,]+)(?:\.(\d{1,2}))?$/);
  if (!match) return null;

  const wholePart = (match[1] ?? "").replace(/,/g, "");
  const fracRaw = match[2] ?? "";
  const centsPart = fracRaw.padEnd(2, "0");
  const abs = Number(wholePart) * 100 + Number(centsPart);
  if (!Number.isSafeInteger(abs)) return null;

  return negative ? -abs : abs;
}

function parseDateToYyyyMmDd(raw: string): string | null {
  const trimmed = raw.trim();
  // YYYY-MM-DD or YYYYMMDD...
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }
  const compactMatch = trimmed.match(/^(\d{4})(\d{2})(\d{2})/);
  if (compactMatch) {
    return `${compactMatch[1]}-${compactMatch[2]}-${compactMatch[3]}`;
  }
  // MM/DD/YYYY or M/D/YYYY
  const usMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (usMatch) {
    const mm = String(usMatch[1]).padStart(2, "0");
    const dd = String(usMatch[2]).padStart(2, "0");
    return `${usMatch[3]}-${mm}-${dd}`;
  }
  return null;
}

/**
 * RFC-4180-compatible CSV line parser supporting quoted commas & escaped quotes.
 */
function parseCsvLines(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  const text = csvText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n") {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) {
    rows.push(row);
  }
  return rows;
}

export function parseCsvStatement(csvText: string): ParsedStatementRow[] {
  const table = parseCsvLines(csvText);
  if (table.length < 2) {
    return [];
  }

  const headers = table[0]!.map((h) => h.toLowerCase().trim());
  const findCol = (names: readonly string[]) =>
    headers.findIndex((h) => names.some((n) => h === n || h.includes(n)));

  const dateCol = findCol(["transaction date", "posted date", "posting date", "date"]);
  const descCol = findCol(["description", "memo", "merchant", "name", "payee"]);
  const amountCol = findCol(["amount"]);
  const debitCol = findCol(["debit", "withdrawal"]);
  const creditCol = findCol(["credit", "deposit"]);

  if (dateCol < 0 || descCol < 0 || (amountCol < 0 && debitCol < 0 && creditCol < 0)) {
    throw new Error(
      "CSV must include date, description, and amount (or debit/credit) columns"
    );
  }

  const parsed: ParsedStatementRow[] = [];

  for (let r = 1; r < table.length; r += 1) {
    const cols = table[r]!;
    const dateYyyyMmDd = parseDateToYyyyMmDd(cols[dateCol] ?? "");
    const rawDescription = (cols[descCol] ?? "").trim();
    if (!dateYyyyMmDd || !rawDescription) {
      continue;
    }

    let amountCents: number | null = null;
    if (amountCol >= 0 && (cols[amountCol] ?? "").trim().length > 0) {
      amountCents = parseSignedMoneyToCents(cols[amountCol]!);
    } else {
      const debitRaw = debitCol >= 0 ? (cols[debitCol] ?? "").trim() : "";
      const creditRaw = creditCol >= 0 ? (cols[creditCol] ?? "").trim() : "";
      if (debitRaw) {
        const debitVal = parseSignedMoneyToCents(debitRaw);
        if (debitVal !== null && debitVal !== 0) {
          amountCents = debitVal > 0 ? -debitVal : debitVal;
        }
      } else if (creditRaw) {
        const creditVal = parseSignedMoneyToCents(creditRaw);
        if (creditVal !== null && creditVal !== 0) {
          amountCents = Math.abs(creditVal);
        }
      }
    }

    if (amountCents === null || amountCents === 0) {
      continue;
    }

    parsed.push({
      dateYyyyMmDd,
      occurredAt: `${dateYyyyMmDd}T12:00:00.000Z`,
      amountCents,
      rawDescription,
    });
  }

  return parsed;
}

export function parseQfxStatement(qfxText: string): ParsedStatementRow[] {
  const blocks = qfxText.match(/<STMTTRN>[\s\S]*?(?:<\/STMTTRN>|(?=<STMTTRN>)|(?=<\/BANKTRANLIST>))/gi) ?? [];
  const parsed: ParsedStatementRow[] = [];

  const readTag = (block: string, tag: string): string | null => {
    const match = block.match(new RegExp(`<${tag}>\\s*([^<\\r\\n]+)`, "i"));
    return match?.[1]?.trim() ?? null;
  };

  for (const block of blocks) {
    const dtPosted = readTag(block, "DTPOSTED");
    const trnAmt = readTag(block, "TRNAMT");
    const name = readTag(block, "NAME");
    const memo = readTag(block, "MEMO");
    const description = [name, memo].filter(Boolean).join(" ").trim();

    if (!dtPosted || !trnAmt || !description) {
      continue;
    }

    const dateYyyyMmDd = parseDateToYyyyMmDd(dtPosted);
    const amountCents = parseSignedMoneyToCents(trnAmt);
    if (!dateYyyyMmDd || amountCents === null || amountCents === 0) {
      continue;
    }

    parsed.push({
      dateYyyyMmDd,
      occurredAt: `${dateYyyyMmDd}T12:00:00.000Z`,
      amountCents,
      rawDescription: description,
    });
  }

  return parsed;
}

export interface ImportStatementOptions {
  accountId: string;
  institution?: Institution;
  format?: "csv" | "qfx" | "ofx";
  content: string;
  anchorBalanceCents?: number;
  anchorDate?: string;
  anchorNote?: string;
  nowIso?: string;
}

export interface ImportStatementSummary {
  syncRunId: number;
  rowsParsed: number;
  txnsInserted: number;
  txnsSkippedDuplicate: number;
  txnsReconciled: number;
  transfersPaired: number;
  rulesMatched: number;
  anchorUpdated: boolean;
}

export function importStatement(
  db: FinanceDb,
  options: ImportStatementOptions
): ImportStatementSummary {
  const nowIso = options.nowIso ?? new Date().toISOString();

  const account = db
    .select()
    .from(accounts)
    .where(eq(accounts.id, options.accountId))
    .get();

  if (!account) {
    throw new Error(`Account not found: ${options.accountId}`);
  }

  const institution = options.institution ?? account.institution;
  const format =
    options.format ??
    (/<OFX>|<STMTTRN>/i.test(options.content) ? "qfx" : "csv");

  const runRow = db
    .insert(syncRuns)
    .values({
      source: "csv_import",
      startedAt: nowIso,
      status: "running",
    })
    .returning({ id: syncRuns.id })
    .get();

  try {
    const rows =
      format === "csv"
        ? parseCsvStatement(options.content)
        : parseQfxStatement(options.content);

    // Count duplicate occurrences within the same day to compute deterministic index.
    const sameDayCounters = new Map<string, number>();
    let txnsInserted = 0;
    let txnsSkippedDuplicate = 0;

    for (const row of rows) {
      const key = `${row.dateYyyyMmDd}|${row.amountCents}|${row.rawDescription.toUpperCase()}`;
      const occurrenceIndex = sameDayCounters.get(key) ?? 0;
      sameDayCounters.set(key, occurrenceIndex + 1);

      const fingerprint = createCsvFingerprint({
        institution,
        accountId: account.id,
        dateYyyyMmDd: row.dateYyyyMmDd,
        amountCents: row.amountCents,
        rawDescription: row.rawDescription,
        occurrenceIndexSameDay: occurrenceIndex,
      });

      const alreadyReconciled = db
        .select({ rawFingerprint: reconciledFingerprints.rawFingerprint })
        .from(reconciledFingerprints)
        .where(eq(reconciledFingerprints.rawFingerprint, fingerprint))
        .get();
      if (alreadyReconciled) {
        txnsSkippedDuplicate += 1;
        continue;
      }

      const inserted = db
        .insert(transactions)
        .values({
          id: randomUUID(),
          accountId: account.id,
          occurredAt: row.occurredAt,
          postedAt: row.occurredAt,
          amountCents: row.amountCents,
          status: "posted",
          alertType: null,
          isTransfer: 0,
          transferPairId: null,
          rawSource: "csv_import",
          rawFingerprint: fingerprint,
          rawDescription: row.rawDescription,
          cleanName: null,
          categoryId: null,
          notes: null,
          aiConfidence: null,
          categorizedBy: "unassigned",
          needsReview: 1,
          rawEmailId: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .onConflictDoNothing({ target: transactions.rawFingerprint })
        .returning({ id: transactions.id })
        .all();

      if (inserted.length > 0) {
        txnsInserted += 1;
      } else {
        txnsSkippedDuplicate += 1;
      }
    }

    const reconcileSummary = reconcileTransactions(db, nowIso);
    const ruleSummary = applyMerchantRules(db, { nowIso });

    let anchorUpdated = false;
    if (options.anchorBalanceCents !== undefined) {
      db.insert(balanceAnchors)
        .values({
          accountId: account.id,
          balanceCents: options.anchorBalanceCents,
          anchoredAt: options.anchorDate ?? nowIso,
          source: "csv_import",
          note: options.anchorNote ?? `Statement import (${format.toUpperCase()})`,
        })
        .run();
      anchorUpdated = true;
    }

    db.update(syncRuns)
      .set({
        finishedAt: new Date().toISOString(),
        status: "success",
        emailsScanned: rows.length,
        txnsInserted,
        txnsReconciled: reconcileSummary.totalReconciled,
      })
      .where(eq(syncRuns.id, runRow.id))
      .run();

    return {
      syncRunId: runRow.id,
      rowsParsed: rows.length,
      txnsInserted,
      txnsSkippedDuplicate,
      txnsReconciled: reconcileSummary.totalReconciled,
      transfersPaired: reconcileSummary.transfersPairedCount,
      rulesMatched: ruleSummary.ruleMatched,
      anchorUpdated,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    db.update(syncRuns)
      .set({
        finishedAt: new Date().toISOString(),
        status: "error",
        errorMessage: message,
      })
      .where(eq(syncRuns.id, runRow.id))
      .run();
    throw err;
  }
}
