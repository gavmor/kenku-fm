export type LlmProviderId =
  | "openai-compatible"
  | "gemini-live"
  | "ollama-local"
  | "pi";

export interface Utterance {
  guildId: string;
  userId: string;
  displayName: string;
  startedAt: number;
  durationMs: number;
  /** 48 kHz signed 16-bit little-endian mono PCM; dropped immediately after STT. */
  pcm: Buffer;
}

export interface Transcript {
  utterance: Omit<Utterance, "pcm">;
  text: string;
}

export interface HarnessSttConfig {
  /** OpenAI-compatible transcription endpoint URL (e.g. https://api.openai.com/v1/audio/transcriptions or http://127.0.0.1:8000/v1/audio/transcriptions). */
  url: string;
  model: string;
  /** Reference to a secret in safeStorage (e.g. "stt_api_key") or "env:OPENAI_API_KEY". Never a raw key. */
  apiKeyRef: string;
}

export interface HarnessLlmConfig {
  provider: LlmProviderId;
  model: string;
  /** Optional custom API base URL (e.g. http://127.0.0.1:11434/v1 for Ollama). */
  baseUrl?: string;
  /** Reference to a secret in safeStorage (e.g. "llm_api_key") or "env:GEMINI_API_KEY". Never a raw key. */
  apiKeyRef?: string;
}

export interface HarnessConfig {
  enabled: boolean;
  textChannelId: string;
  stt: HarnessSttConfig;
  llm: HarnessLlmConfig;
  wakeWord?: string;
  /** Milliseconds of silence before closing an utterance (default 1000). */
  silenceMs: number;
  /** Hard cap on utterance length in ms (default 30000). */
  maxUtteranceMs: number;
  /** Optional 0..1 music volume while a participant is speaking. */
  duckVolume?: number;
}

export type HarnessState =
  | "off"
  | "idle"
  | "listening"
  | "transcribing"
  | "thinking"
  | "acting";

export type HarnessEvent =
  | { t: "state"; state: HarnessState }
  | { t: "transcript"; speaker: string; text: string }
  | { t: "tool"; name: string; args: unknown; ok: boolean }
  | {
      t: "error";
      where: "stt" | "llm" | "tool" | "voice";
      message: string;
    };

export const DEFAULT_HARNESS_CONFIG: HarnessConfig = {
  enabled: false,
  textChannelId: "",
  stt: {
    url: "https://api.openai.com/v1/audio/transcriptions",
    model: "whisper-1",
    apiKeyRef: "env:OPENAI_API_KEY",
  },
  llm: {
    provider: "openai-compatible",
    model: "gpt-4o-mini",
    apiKeyRef: "env:OPENAI_API_KEY",
  },
  silenceMs: 1000,
  maxUtteranceMs: 30000,
};
