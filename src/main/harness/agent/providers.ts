import type { Api, KnownProvider, Model } from "@mariozechner/pi-ai";
import type { StreamFn } from "@mariozechner/pi-agent-core";

import {
  DEFAULT_GEMINI_LIVE_MODEL,
  HarnessLlmConfig,
} from "../../../types/harness";
import {
  createGeminiLiveStreamFn,
  DEFAULT_GEMINI_LIVE_WS_URL,
} from "./geminiLive";
import { loadPiAi, PiAiModule } from "./piLoader";

let builtinsRegistered = false;

function ensureBuiltins(piAi: PiAiModule) {
  if (!builtinsRegistered) {
    piAi.registerBuiltInApiProviders();
    builtinsRegistered = true;
  }
}

export interface ResolvedProvider {
  model: Model<Api>;
  streamFn: StreamFn;
  /** Default fallback key when local endpoints (e.g. Ollama) do not require one. */
  defaultApiKey?: string;
}

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

function makeOpenAiCompatibleModel(
  provider: string,
  modelId: string,
  baseUrl: string
): Model<"openai-completions"> {
  return {
    id: modelId,
    name: modelId,
    api: "openai-completions",
    provider,
    baseUrl,
    reasoning: false,
    input: ["text"],
    cost: ZERO_COST,
    contextWindow: 128000,
    maxTokens: 4096,
  };
}

/**
 * Resolve `HarnessLlmConfig` to a concrete `pi-ai` `Model` + `StreamFn`.
 * Supports:
 * - `openai-compatible`: OpenAI, Groq, OpenRouter, vLLM, LM Studio, custom baseUrl
 * - `ollama-local`: local Ollama OpenAI-compatible endpoint (`http://127.0.0.1:11434/v1`)
 * - `gemini-live`: Google Gemini Live (BidiGenerateContent WebSocket; text-turn fallback)
 * - `pi`: any model in `@mariozechner/pi-ai`'s catalog (`provider/model` or `openai/<model>`)
 */
export async function resolveLlmProvider(
  config: HarnessLlmConfig
): Promise<ResolvedProvider> {
  const piAi = await loadPiAi();
  ensureBuiltins(piAi);
  const modelId = config.model?.trim() || DEFAULT_GEMINI_LIVE_MODEL;

  switch (config.provider) {
    case "gemini-live": {
      const model: Model<Api> = {
        id: config.model?.trim() || DEFAULT_GEMINI_LIVE_MODEL,
        name: config.model?.trim() || DEFAULT_GEMINI_LIVE_MODEL,
        api: "gemini-live",
        provider: "google",
        baseUrl: config.baseUrl?.trim() || DEFAULT_GEMINI_LIVE_WS_URL,
        reasoning: false,
        input: ["text"],
        cost: ZERO_COST,
        contextWindow: 131072,
        maxTokens: 65536,
      };
      return {
        model,
        streamFn: createGeminiLiveStreamFn(piAi, { wsBaseUrl: model.baseUrl }),
      };
    }

    case "ollama-local": {
      const baseUrl = config.baseUrl?.trim() || "http://127.0.0.1:11434/v1";
      return {
        model: makeOpenAiCompatibleModel("ollama", modelId, baseUrl),
        streamFn: piAi.streamSimple,
        defaultApiKey: "ollama",
      };
    }

    case "pi": {
      let catalogProvider: KnownProvider = "openai";
      let catalogModel = modelId;
      const slash = modelId.indexOf("/");
      if (slash > 0) {
        catalogProvider = modelId.slice(0, slash) as KnownProvider;
        catalogModel = modelId.slice(slash + 1);
      }
      const found = piAi.getModel(catalogProvider, catalogModel as never);
      if (found) {
        const overridden = config.baseUrl?.trim()
          ? { ...found, baseUrl: config.baseUrl.trim() }
          : found;
        return { model: overridden, streamFn: piAi.streamSimple };
      }
      return {
        model: makeOpenAiCompatibleModel(
          catalogProvider,
          catalogModel,
          config.baseUrl?.trim() || "https://api.openai.com/v1"
        ),
        streamFn: piAi.streamSimple,
      };
    }

    case "openai-compatible":
    default: {
      const baseUrl = config.baseUrl?.trim() || "https://api.openai.com/v1";
      return {
        model: makeOpenAiCompatibleModel("openai", modelId, baseUrl),
        streamFn: piAi.streamSimple,
      };
    }
  }
}
