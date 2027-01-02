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

export type GeminiLiveAudioMode = "native-audio" | "text";
export type GeminiLiveThinkingLevel = "MINIMAL" | "LOW" | "MEDIUM" | "HIGH";

export interface GeminiLiveConfig {
  /**
   * - `native-audio` (default): stream 16 kHz PCM directly from Discord VoiceReceiver
   *   into a persistent Gemini Live session (no external Whisper STT needed).
   * - `text`: use external STT + pi-agent-core text turns over Gemini Live.
   */
  audioMode?: GeminiLiveAudioMode;
  /** Response modality requested from Gemini Live (default "AUDIO" for native-audio models, with outputAudioTranscription enabled). */
  responseModality?: "AUDIO" | "TEXT";
  /** Let Gemini Live ignore casual table chatter and act only when addressed (RFC 0001 §7 rule 3). */
  proactiveAudio?: boolean;
  /** Optional thinking level supported by gemini-4-live / gemini-live-1. */
  thinkingLevel?: GeminiLiveThinkingLevel;
  /** Keep long 3-5 hr tabletop sessions alive past the 15-min raw audio limit via slidingWindow compression (default true). */
  contextCompression?: boolean;
  /** Automatically reconnect & resume on server goAway / transient drops (default true). */
  sessionResumption?: boolean;
  /** Optional Gemini API version override (default "v1beta"; "v1alpha" enables experimental features like proactiveAudio). */
  apiVersion?: string;
}

export interface HarnessLlmConfig {
  provider: LlmProviderId;
  model: string;
  /** Optional custom API base URL (e.g. http://127.0.0.1:11434/v1 for Ollama, or custom Gemini WS URL). */
  baseUrl?: string;
  /** Reference to a secret in safeStorage (e.g. "llm_api_key") or "env:GEMINI_API_KEY". Never a raw key. */
  apiKeyRef?: string;
  /** Gemini Live-specific session configuration (used when provider === "gemini-live"). */
  geminiLive?: GeminiLiveConfig;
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

export const DEFAULT_GEMINI_LIVE_MODEL = "gemini-live-1";

export const DEFAULT_GEMINI_LIVE_CONFIG: Required<
  Pick<
    GeminiLiveConfig,
    | "audioMode"
    | "responseModality"
    | "proactiveAudio"
    | "contextCompression"
    | "sessionResumption"
  >
> = {
  audioMode: "native-audio",
  responseModality: "AUDIO",
  proactiveAudio: true,
  contextCompression: true,
  sessionResumption: true,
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
    provider: "gemini-live",
    model: DEFAULT_GEMINI_LIVE_MODEL,
    apiKeyRef: "env:GEMINI_API_KEY",
    geminiLive: { ...DEFAULT_GEMINI_LIVE_CONFIG },
  },
  silenceMs: 1000,
  maxUtteranceMs: 30000,
};
