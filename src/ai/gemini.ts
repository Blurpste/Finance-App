import { GoogleGenAI, Type, type Schema } from "@google/genai";
import { ALERT_TYPES } from "@/db/schema";
import {
  buildCategorizationPrompt,
  buildEmailExtractionPrompt,
  CategorizationBatchResponseSchema,
  ExtractedEmailTransactionSchema,
  parseJsonSafe,
  TRACKED_ACCOUNT_IDS,
  type CategorizationItemInput,
  type CategorizationResult,
  type CategoryOption,
  type EmailExtractionInput,
  type ExtractedEmailTransaction,
  type LLMProvider,
} from "./provider";

export const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";

export interface GeminiClientLike {
  models: {
    generateContent(params: {
      model: string;
      contents: string;
      config?: {
        responseMimeType?: string;
        responseSchema?: Schema;
      };
    }): Promise<{ text?: string }>;
  };
}

export interface GeminiProviderConfig {
  apiKey?: string;
  model?: string;
  client?: GeminiClientLike;
}

export function buildCategorizationResponseSchema(
  categoryIds: readonly string[]
): Schema {
  return {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        id: { type: Type.STRING },
        clean_name: { type: Type.STRING },
        category_id: {
          type: Type.STRING,
          enum: [...categoryIds],
        },
        is_transfer: { type: Type.BOOLEAN },
        confidence: { type: Type.NUMBER },
      },
      required: ["id", "clean_name", "category_id", "is_transfer", "confidence"],
    },
  };
}

export function buildEmailExtractionResponseSchema(): Schema {
  return {
    type: Type.OBJECT,
    nullable: true,
    properties: {
      amount_cents: { type: Type.INTEGER },
      direction: { type: Type.STRING, enum: ["inflow", "outflow"] },
      occurred_at: { type: Type.STRING },
      raw_description: { type: Type.STRING },
      account_id: { type: Type.STRING, enum: [...TRACKED_ACCOUNT_IDS] },
      alert_type: { type: Type.STRING, enum: [...ALERT_TYPES] },
      confidence: { type: Type.NUMBER },
    },
    required: [
      "amount_cents",
      "direction",
      "occurred_at",
      "raw_description",
      "account_id",
    ],
  };
}

export function createGeminiProvider(
  config: GeminiProviderConfig = {}
): LLMProvider {
  const model =
    config.model ?? (process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL);

  let client: GeminiClientLike | null = config.client ?? null;

  const getClient = (): GeminiClientLike => {
    if (client) return client;
    const apiKey = config.apiKey ?? process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      throw new Error("Missing GEMINI_API_KEY environment variable");
    }
    client = new GoogleGenAI({ apiKey });
    return client;
  };

  return {
    name: "gemini",

    async categorizeTransactions(
      items: readonly CategorizationItemInput[],
      categories: readonly CategoryOption[]
    ): Promise<CategorizationResult[]> {
      if (items.length === 0) {
        return [];
      }
      if (categories.length === 0) {
        throw new Error("Cannot categorize transactions without valid categories");
      }

      const categoryIds = categories.map((c) => c.id);
      const response = await getClient().models.generateContent({
        model,
        contents: buildCategorizationPrompt(items, categories),
        config: {
          responseMimeType: "application/json",
          responseSchema: buildCategorizationResponseSchema(categoryIds),
        },
      });

      const rawText = response.text?.trim();
      if (!rawText) {
        throw new Error("Gemini returned an empty response");
      }

      const parsed = parseJsonSafe(rawText);
      return CategorizationBatchResponseSchema.parse(parsed);
    },

    async extractTransactionFromEmail(
      input: EmailExtractionInput
    ): Promise<ExtractedEmailTransaction | null> {
      const response = await getClient().models.generateContent({
        model,
        contents: buildEmailExtractionPrompt(input),
        config: {
          responseMimeType: "application/json",
          responseSchema: buildEmailExtractionResponseSchema(),
        },
      });

      const rawText = response.text?.trim();
      if (!rawText || rawText === "null") {
        return null;
      }

      const parsed = parseJsonSafe(rawText);
      return ExtractedEmailTransactionSchema.nullable().parse(parsed);
    },
  };
}
