import {
  buildCategorizationPrompt,
  buildEmailExtractionPrompt,
  CategorizationBatchResponseSchema,
  ExtractedEmailTransactionSchema,
  parseJsonSafe,
  type CategorizationItemInput,
  type CategorizationResult,
  type CategoryOption,
  type EmailExtractionInput,
  type ExtractedEmailTransaction,
  type LLMProvider,
} from "./provider";

export const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";
export const DEFAULT_OLLAMA_MODEL = "llama3.2";

export interface OllamaProviderConfig {
  baseUrl?: string;
  model?: string;
  fetchImpl?: typeof fetch;
}

interface OllamaChatResponse {
  message?: {
    content?: string;
  };
}

export function createOllamaProvider(
  config: OllamaProviderConfig = {}
): LLMProvider {
  const baseUrl = (
    config.baseUrl ??
    (process.env.OLLAMA_BASE_URL?.trim() || DEFAULT_OLLAMA_BASE_URL)
  ).replace(/\/+$/, "");

  const model =
    config.model ?? (process.env.OLLAMA_MODEL?.trim() || DEFAULT_OLLAMA_MODEL);

  const fetchImpl = config.fetchImpl ?? fetch;

  const requestJson = async (prompt: string): Promise<unknown> => {
    const response = await fetchImpl(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        format: "json",
        messages: [{ role: "user", content: prompt }],
      }),
    });

    if (!response.ok) {
      throw new Error(
        `Ollama request failed with HTTP ${response.status}: ${response.statusText}`
      );
    }

    const body = (await response.json()) as OllamaChatResponse;
    const content = body.message?.content?.trim();
    if (!content) {
      throw new Error("Ollama returned an empty response");
    }

    return parseJsonSafe(content);
  };

  return {
    name: "ollama",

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

      const parsed = await requestJson(
        buildCategorizationPrompt(items, categories)
      );
      return CategorizationBatchResponseSchema.parse(parsed);
    },

    async extractTransactionFromEmail(
      input: EmailExtractionInput
    ): Promise<ExtractedEmailTransaction | null> {
      const parsed = await requestJson(buildEmailExtractionPrompt(input));
      if (parsed === null) {
        return null;
      }
      return ExtractedEmailTransactionSchema.nullable().parse(parsed);
    },
  };
}
