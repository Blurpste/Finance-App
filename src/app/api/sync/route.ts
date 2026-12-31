import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { jsonError } from "@/lib/api-utils";
import { getPollerStatus } from "@/lib/poller";
import {
  getSyncStatus,
  runSync,
  SyncAlreadyRunningError,
} from "@/lib/sync-service";

export const dynamic = "force-dynamic";

export async function GET() {
  const db = getDb();
  const status = getSyncStatus(db);
  return NextResponse.json({
    ...status,
    poller: getPollerStatus(),
  });
}

export async function POST() {
  const db = getDb();
  try {
    const result = await runSync(db);
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    if (err instanceof SyncAlreadyRunningError) {
      return jsonError(err.message, 409);
    }
    const message = err instanceof Error ? err.message : String(err);
    const status = /Missing IMAP_/i.test(message) ? 400 : 500;
    return jsonError(message, status);
  }
}
