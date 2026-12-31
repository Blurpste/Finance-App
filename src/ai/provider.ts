import { z } from "zod";
import {
  ALERT_TYPES,
  type AccountType,
  type AlertType,
  type CategoryKind,
} from "@/db/schema";

export const TRACKED_ACCOUNT_IDS = [
  "afcu_classic_checking",
  "afcu_share_savings",
  "afcu_student_savings",
  "capone_credit_card",
] as const;

export const CategorizationResultSchema = z.object({
  id: z.string().min(1),
  clean_name: z.string().min(1),
  category_id: z.string().min(1),
  is_transfer: z.boolean(),
  confidence: z.number().min(0).max(1),
});

export type CategorizationResult = z.infer<typeof CategorizationResultSchema>;

export const CategorizationBatchResponseSchema = z.array(
  CategorizationResultSchema
);

export const ExtractedEmailTransactionSchema = z.object({
  amount_cents: z.number().int().positive(),
  direction: z.enum(["inflow", "outflow"]),
  occurred_at: z.string().min(1),
  raw_description: z.string().min(1),
  account_id: z.enum(TRACKED_ACCOUNT_IDS),
  alert_type: z.enum(ALERT_TYPES).optional(),
  confidence: z.number().min(0).max(1).optional(),
});

export type ExtractedEmailTransaction = z.infer<
  typeof ExtractedEmailTransactionSchema
>;

export interface CategorizationItemInput {
  id: string;
  sanitizedDescription: string;
  amountCents: number;
  accountType: AccountType;
  alertType: AlertType | null;
}

export interface CategoryOption {
  id: string;
  name: string;
  kind: CategoryKind;
}

export interface EmailExtractionInput {
  institution: "afcu" | "capital_one" | "unknown";
  sanitizedSubject: string;
  sanitizedBody: string;
  receivedAt: string;
}

export interface LLMProvider {
  readonly name: string;
  categorizeTransactions(
    items: readonly CategorizationItemInput[],
    categories: readonly CategoryOption[]
  ): Promise<CategorizationResult[]>;
  extractTransactionFromEmail?(
    input: EmailExtractionInput
  ): Promise<ExtractedEmailTransaction | null>;
}

export function buildCategorizationPrompt(
  items: readonly CategorizationItemInput[],
  categories: readonly CategoryOption[]
): string {
  const categoryList = categories
    .map((c) => `- ${c.id} (${c.kind}): ${c.name}`)
    .join("\n");

  return [
    "You are a personal finance transaction categorizer.",
    "For each transaction, produce a clean human-readable merchant name, select the single best category_id from the allowed list below, determine is_transfer (true for internal bank transfers or credit card payments), and provide a confidence score from 0.0 to 1.0.",
    "Return ONLY a JSON array matching the required schema. Do not invent category_id values.",
    "",
    "Allowed categories:",
    categoryList,
    "",
    "Transactions (JSON):",
    JSON.stringify(items),
  ].join("\n");
}

export function buildEmailExtractionPrompt(
  input: EmailExtractionInput
): string {
  return [
    "Extract a single financial transaction from this sanitized bank alert email.",
    "Return JSON with fields: amount_cents (positive integer cents), direction ('inflow' or 'outflow'), occurred_at (ISO-8601 timestamp; default to receivedAt if absent), raw_description (concise merchant or transfer text), account_id (one of: afcu_classic_checking, afcu_share_savings, afcu_student_savings, capone_credit_card), optional alert_type, and optional confidence (0.0 to 1.0).",
    "If no concrete transaction is present, return null.",
    "",
    `Institution hint: ${input.institution}`,
    `Received at: ${input.receivedAt}`,
    `Subject: ${input.sanitizedSubject}`,
    `Body:\n${input.sanitizedBody}`,
  ].join("\n");
}

export function parseJsonSafe(rawText: string): unknown {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const jsonText = fenced?.[1] ?? trimmed;
  return JSON.parse(jsonText);
}
