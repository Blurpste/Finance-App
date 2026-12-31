import { desc, eq, sql } from "drizzle-orm";
import { createGeminiProvider } from "@/ai/gemini";
import { createOllamaProvider } from "@/ai/ollama";
import type { LLMProvider } from "@/ai/provider";
import type { FinanceDb } from "@/db";
import { rawEmails, syncRuns, transactions, type SyncRun } from "@/db/schema";
import {
  createGmailImapConnector,
  getLastImapUid,
  readGmailImapConfigFromEnv,
} from "@/ingest/gmail-imap";
import { ingestWithLlmFallback } from "@/ingest/parsers/llm-fallback";
import { ingestRawEmails } from "@/ingest/router";
import type { BankConnector, IngestEmailsSummary } from "@/ingest/types";
import {
  categorizeTransactions,
  type CategorizeSummary,
} from "@/ledger/categorize";
import { reconcileTransactions } from "@/ledger/reconcile";

export class SyncAlreadyRunningError extends Error {
  constructor() {
    super("A sync run is already in progress");
    this.name = "SyncAlreadyRunningError";
  }
}

interface SyncLockState {
  running: boolean;
  startedAt: string | null;
}

const GLOBAL_LOCK_KEY = "__finAppSyncLock";

function getLockState(): SyncLockState {
  const g = globalThis as Record<string, unknown>;
  if (!g[GLOBAL_LOCK_KEY]) {
    g[GLOBAL_LOCK_KEY] = { running: false, startedAt: null } satisfies SyncLockState;
  }
  return g[GLOBAL_LOCK_KEY] as SyncLockState;
}

export function isSyncRunning(): boolean {
  return getLockState().running;
}

export function createOptionalLlmProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env
): LLMProvider | undefined {
  const kind = (env.LLM_PROVIDER?.trim().toLowerCase() || "gemini");
  if (kind === "ollama") {
    return createOllamaProvider({
      baseUrl: env.OLLAMA_BASE_URL?.trim() || undefined,
      model: env.OLLAMA_MODEL?.trim() || undefined,
    });
  }
  if (env.GEMINI_API_KEY?.trim()) {
    return createGeminiProvider({
      apiKey: env.GEMINI_API_KEY.trim(),
      model: env.GEMINI_MODEL?.trim() || undefined,
    });
  }
  return undefined;
}

export interface RunSyncOptions {
  connector?: BankConnector;
  provider?: LLMProvider;
  nowIso?: string;
}

export interface RunSyncResult extends IngestEmailsSummary {
  syncRunId: number;
  lastImapUid: number | null;
  fallbackExtracted: number;
  categorize: CategorizeSummary;
}

/**
 * Runs a single-flight sync pipeline:
 *  1. Acquires global single-flight lock (rejects overlapping concurrent runs).
 *  2. Fetches new emails via BankConnector (defaults to Gmail IMAP).
 *  3. Persists raw emails + runs deterministic fixture parsers.
 *  4. Optionally runs LLM fallback on newly flagged needs_parser emails.
 *  5. Reconciles pending->posted & pairs internal transfers/autopay.
 *  6. Runs Tier 1 rules (+ Tier 2 LLM if provider available).
 *  7. Records final sync_runs metrics.
 */
export async function runSync(
  db: FinanceDb,
  options: RunSyncOptions = {}
): Promise<RunSyncResult> {
  const lock = getLockState();
  if (lock.running) {
    throw new SyncAlreadyRunningError();
  }

  const startedAt = options.nowIso ?? new Date().toISOString();
  const previousUid = getLastImapUid(db);

  // Validate IMAP credentials before acquiring the lock or creating a failed
  // sync_runs row so offline setups get a clean 400 response.
  const connector =
    options.connector ??
    createGmailImapConnector(readGmailImapConfigFromEnv(), previousUid);

  lock.running = true;
  lock.startedAt = startedAt;

  const runRow = db
    .insert(syncRuns)
    .values({
      source: "gmail_imap",
      startedAt,
      status: "running",
      lastImapUid: previousUid,
    })
    .returning({ id: syncRuns.id })
    .get();

  const syncRunId = runRow.id;

  try {
    const provider = options.provider ?? createOptionalLlmProviderFromEnv();

    const fetched = await connector.fetchNew();
    const ingestSummary = ingestRawEmails(db, fetched.emails, {
      runReconcile: false,
      nowIso: startedAt,
    });

    let fallbackExtracted = 0;
    if (provider?.extractTransactionFromEmail && ingestSummary.emailsNeedsParser > 0) {
      const pendingFallback = db
        .select()
        .from(rawEmails)
        .where(eq(rawEmails.parseStatus, "needs_parser"))
        .all();

      const fetchedIds = new Set(fetched.emails.map((e) => e.id));
      for (const emailRow of pendingFallback) {
        if (!fetchedIds.has(emailRow.id)) continue;
        const fb = await ingestWithLlmFallback(
          db,
          {
            id: emailRow.id,
            imapUid: emailRow.imapUid,
            fromAddress: emailRow.fromAddress,
            subject: emailRow.subject,
            receivedAt: emailRow.receivedAt,
            bodyText: emailRow.bodyText,
          },
          provider,
          { institution: emailRow.institution ?? "unknown", nowIso: startedAt }
        );
        if (fb.txnInserted) {
          fallbackExtracted += 1;
          ingestSummary.txnsInserted += 1;
        }
      }
    }

    const reconcileSummary = reconcileTransactions(db, startedAt);
    ingestSummary.txnsReconciled = reconcileSummary.totalReconciled;
    ingestSummary.transfersPaired = reconcileSummary.transfersPairedCount;

    const categorizeSummary = await categorizeTransactions(db, {
      provider,
      nowIso: startedAt,
    });

    const finishedAt = new Date().toISOString();
    const nextUid = fetched.highestUid ?? previousUid;

    db.update(syncRuns)
      .set({
        finishedAt,
        status: "success",
        emailsScanned: ingestSummary.emailsScanned,
        txnsInserted: ingestSummary.txnsInserted,
        txnsReconciled: ingestSummary.txnsReconciled,
        lastImapUid: nextUid,
      })
      .where(eq(syncRuns.id, syncRunId))
      .run();

    return {
      syncRunId,
      lastImapUid: nextUid,
      fallbackExtracted,
      categorize: categorizeSummary,
      ...ingestSummary,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    db.update(syncRuns)
      .set({
        finishedAt: new Date().toISOString(),
        status: "error",
        errorMessage: message,
      })
      .where(eq(syncRuns.id, syncRunId))
      .run();
    throw err;
  } finally {
    lock.running = false;
    lock.startedAt = null;
  }
}

export interface SyncStatusSnapshot {
  isRunning: boolean;
  runningSince: string | null;
  lastRun: SyncRun | null;
  recentRuns: SyncRun[];
  needsParserCount: number;
  needsReviewCount: number;
}

export function getSyncStatus(
  db: FinanceDb,
  limit: number = 10
): SyncStatusSnapshot {
  const lock = getLockState();
  const recentRuns = db
    .select()
    .from(syncRuns)
    .orderBy(desc(syncRuns.id))
    .limit(limit)
    .all();

  const needsParserRow = db
    .select({ count: sql<number>`count(*)` })
    .from(rawEmails)
    .where(eq(rawEmails.parseStatus, "needs_parser"))
    .get();

  const needsReviewRow = db
    .select({ count: sql<number>`count(*)` })
    .from(transactions)
    .where(eq(transactions.needsReview, 1))
    .get();

  return {
    isRunning: lock.running,
    runningSince: lock.startedAt,
    lastRun: recentRuns[0] ?? null,
    recentRuns,
    needsParserCount: needsParserRow?.count ?? 0,
    needsReviewCount: needsReviewRow?.count ?? 0,
  };
}
