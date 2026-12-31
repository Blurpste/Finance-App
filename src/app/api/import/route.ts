import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { INSTITUTIONS, rawEmails } from "@/db/schema";
import { importStatement } from "@/ingest/csv-importer";
import { jsonError, parseJsonBody } from "@/lib/api-utils";

export const dynamic = "force-dynamic";

const JsonImportSchema = z.object({
  accountId: z.string().min(1),
  institution: z.enum(INSTITUTIONS).optional(),
  format: z.enum(["csv", "qfx", "ofx"]).optional(),
  content: z.string().min(1),
  anchorBalanceCents: z
    .number()
    .int()
    .refine((v) => Number.isSafeInteger(v), "anchorBalanceCents must be a safe integer")
    .optional(),
  anchorDate: z
    .string()
    .min(1)
    .refine((v) => Number.isFinite(Date.parse(v)), "Must be a valid ISO-8601 timestamp")
    .optional(),
  anchorNote: z.string().max(500).optional(),
});

export async function GET() {
  const db = getDb();
  const unparsedEmails = db
    .select()
    .from(rawEmails)
    .where(eq(rawEmails.parseStatus, "needs_parser"))
    .orderBy(desc(rawEmails.receivedAt))
    .limit(100)
    .all();

  return NextResponse.json({ unparsedEmails });
}

export async function POST(request: Request) {
  const db = getDb();
  const contentType = request.headers.get("content-type") ?? "";

  try {
    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      const accountId = String(form.get("accountId") ?? "").trim();
      const institutionRaw = String(form.get("institution") ?? "").trim();
      const anchorRaw = String(form.get("anchorBalanceCents") ?? "").trim();
      const anchorDateRaw = String(form.get("anchorDate") ?? "").trim();

      if (!accountId) {
        return jsonError("Missing accountId form field", 400);
      }
      if (!(file instanceof File)) {
        return jsonError("Missing file upload", 400);
      }

      const content = await file.text();
      const lowerName = file.name.toLowerCase();
      const format: "csv" | "qfx" | "ofx" = lowerName.endsWith(".qfx")
        ? "qfx"
        : lowerName.endsWith(".ofx")
          ? "ofx"
          : "csv";

      let anchorBalanceCents: number | undefined;
      if (anchorRaw.length > 0) {
        const parsedAnchor = Number(anchorRaw);
        if (!Number.isSafeInteger(parsedAnchor)) {
          return jsonError("anchorBalanceCents must be a safe integer", 400);
        }
        anchorBalanceCents = parsedAnchor;
      }

      const summary = importStatement(db, {
        accountId,
        institution:
          institutionRaw === "afcu" || institutionRaw === "capital_one"
            ? institutionRaw
            : undefined,
        format,
        content,
        anchorBalanceCents,
        anchorDate: anchorDateRaw.length > 0 ? anchorDateRaw : undefined,
      });

      return NextResponse.json(summary, { status: 201 });
    }

    const parsed = await parseJsonBody(request, JsonImportSchema);
    if (!parsed.ok) return parsed.response;

    const summary = importStatement(db, parsed.data);
    return NextResponse.json(summary, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = /Account not found/i.test(message) ? 404 : 400;
    return jsonError(message, status);
  }
}
