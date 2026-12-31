import { eq, sql } from "drizzle-orm";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import type { FinanceDb } from "@/db";
import { syncRuns } from "@/db/schema";
import { ingestRawEmails } from "./router";
import type {
  BankConnector,
  BankConnectorResult,
  IngestEmailsSummary,
  RawEmailInput,
} from "./types";

export interface GmailImapConfig {
  host: string;
  port: number;
  user: string;
  appPassword: string;
  mailbox?: string;
}

export function readGmailImapConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): GmailImapConfig {
  const user = env.IMAP_USER?.trim();
  const appPassword = env.IMAP_APP_PASSWORD?.trim();
  if (!user || !appPassword) {
    throw new Error(
      "Missing IMAP_USER or IMAP_APP_PASSWORD environment variables"
    );
  }

  const portRaw = env.IMAP_PORT?.trim();
  const port = portRaw ? Number.parseInt(portRaw, 10) : 993;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid IMAP_PORT value: "${portRaw}"`);
  }

  return {
    host: env.IMAP_HOST?.trim() || "imap.gmail.com",
    port,
    user,
    appPassword,
    mailbox: "INBOX",
  };
}

/**
 * Converts HTML email content into clean line-by-line plain text.
 */
export function htmlToPlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<\/td>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

/**
 * Parses a raw RFC-822 MIME buffer/string into a normalized RawEmailInput.
 */
export async function parseMimeEmail(
  source: Buffer | string,
  imapUid: number
): Promise<RawEmailInput> {
  const parsed = await simpleParser(source);

  const messageId = parsed.messageId?.trim() || `imap-uid:${imapUid}`;
  const fromAddress = parsed.from?.text?.trim() || "";
  const subject = parsed.subject?.trim() || "";
  const receivedAt = (parsed.date ?? new Date()).toISOString();

  const textBody = parsed.text?.trim();
  const bodyText =
    textBody && textBody.length > 0
      ? textBody
          .replace(/\r/g, "")
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
          .join("\n")
      : typeof parsed.html === "string"
        ? htmlToPlainText(parsed.html)
        : "";

  return {
    id: messageId,
    imapUid,
    fromAddress,
    subject,
    receivedAt,
    bodyText,
  };
}

export function getLastImapUid(db: FinanceDb): number {
  const row = db
    .select({
      maxUid: sql<number | null>`max(${syncRuns.lastImapUid})`,
    })
    .from(syncRuns)
    .get();
  return row?.maxUid ?? 0;
}

export function createGmailImapConnector(
  config: GmailImapConfig,
  lastUid: number = 0
): BankConnector {
  return {
    name: "gmail_imap",

    async fetchNew(): Promise<BankConnectorResult> {
      const client = new ImapFlow({
        host: config.host,
        port: config.port,
        secure: true,
        auth: {
          user: config.user,
          pass: config.appPassword,
        },
        logger: false,
      });

      const emails: RawEmailInput[] = [];
      let highestUid: number | null = lastUid > 0 ? lastUid : null;

      await client.connect();
      try {
        const mailboxName = config.mailbox ?? "INBOX";
        const lock = await client.getMailboxLock(mailboxName, { readOnly: true });
        try {
          const searchRange = `${lastUid + 1}:*`;
          const matchedUids = await client.search(
            { uid: searchRange },
            { uid: true }
          );

          // IMAP `X:*` returns the highest message even when its UID < X,
          // so explicitly filter to strictly greater UIDs.
          const newUids = (Array.isArray(matchedUids) ? matchedUids : [])
            .filter((uid) => uid > lastUid)
            .sort((a, b) => a - b);

          if (newUids.length > 0) {
            for await (const msg of client.fetch(
              newUids,
              { uid: true, source: true },
              { uid: true }
            )) {
              if (!msg.source) continue;
              const email = await parseMimeEmail(msg.source, msg.uid);
              emails.push(email);
              if (highestUid === null || msg.uid > highestUid) {
                highestUid = msg.uid;
              }
            }
          }
        } finally {
          lock.release();
        }
      } finally {
        await client.logout();
      }

      return {
        source: "gmail_imap",
        emails,
        highestUid,
      };
    },
  };
}

export interface GmailSyncResult extends IngestEmailsSummary {
  syncRunId: number;
  lastImapUid: number | null;
}

/**
 * Runs a full checkpointed Gmail IMAP sync cycle recorded in sync_runs.
 */
export async function syncGmailInbox(
  db: FinanceDb,
  config: GmailImapConfig = readGmailImapConfigFromEnv()
): Promise<GmailSyncResult> {
  const startedAt = new Date().toISOString();
  const previousUid = getLastImapUid(db);

  const insertedRun = db
    .insert(syncRuns)
    .values({
      source: "gmail_imap",
      startedAt,
      status: "running",
      lastImapUid: previousUid,
    })
    .returning({ id: syncRuns.id })
    .get();

  const syncRunId = insertedRun.id;

  try {
    const connector = createGmailImapConnector(config, previousUid);
    const fetched = await connector.fetchNew();
    const ingestSummary = ingestRawEmails(db, fetched.emails);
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
  }
}
