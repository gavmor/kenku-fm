import {
  FunctionDeclaration,
  FunctionResponse,
  GoogleGenAI,
  LiveConnectConfig,
  LiveConnectParameters,
  LiveServerMessage,
  Modality,
  Session,
  Type as GenAiType,
} from "@google/genai";

import {
  DEFAULT_GEMINI_LIVE_CONFIG,
  DEFAULT_GEMINI_LIVE_MODEL,
  HarnessConfig,
} from "../../../types/harness";
import type { PlaylistPlaybackReply } from "../../../types/player";
import { TabletopAudioService } from "../../remote/tabletopaudio/service";
import { HarnessManager } from "../HarnessManager";
import { Pcm48kTo16kResampler } from "../pcmResample";
import { VOICE_AGENT_SYSTEM_PROMPT } from "./VoiceAgentHarness";

export interface LiveSessionLike {
  sendRealtimeInput: Session["sendRealtimeInput"];
  sendClientContent: Session["sendClientContent"];
  sendToolResponse: Session["sendToolResponse"];
  close: Session["close"];
}

export type LiveConnector = (params: {
  apiKey: string;
  apiVersion?: string;
  connectParams: LiveConnectParameters;
}) => Promise<LiveSessionLike>;

export interface GeminiLiveSessionOptions {
  guildId: string;
  manager: HarnessManager;
  service: TabletopAudioService;
  sendTextMessage: (channelId: string, content: string) => Promise<void>;
  getLivePlayback?: () => Promise<PlaylistPlaybackReply | null>;
  /** Optional sink for 24 kHz PCM audio output from Gemini Live (e.g. spoken DJ audio). */
  onOutputAudio?: (pcm24k: Buffer, mimeType: string) => void;
  /** Injectable `@google/genai` connector for unit tests. */
  connectLive?: LiveConnector;
  /** Base reconnect backoff delay in ms (default 1000). */
  reconnectBaseMs?: number;
}

const MAX_RECONNECT_DELAY_MS = 15000;

/**
 * Gemini Live tool declarations matching the exact shared REST/MCP/Agent
 * tool allowlist (`tabletop_search`, `play_track`, `play_url`, `stop`,
 * `set_volume`, `now_playing`) plus agent-only `reply`.
 */
export function buildGeminiLiveToolDeclarations(): FunctionDeclaration[] {
  return [
    {
      name: "tabletop_search",
      description:
        "Search the TabletopAudio ambience catalog by keyword (matches title, tags, description, id).",
      parameters: {
        type: GenAiType.OBJECT,
        properties: {
          query: {
            type: GenAiType.STRING,
            description: "Search keywords (e.g. 'eerie', 'tavern', 'forest')",
          },
          limit: {
            type: GenAiType.INTEGER,
            description: "Maximum number of tracks to return (1-50, default 10)",
          },
        },
      },
    },
    {
      name: "play_track",
      description:
        "Play a TabletopAudio track by id (e.g. 'tta:539') or name through Kenku FM.",
      parameters: {
        type: GenAiType.OBJECT,
        properties: {
          id: {
            type: GenAiType.STRING,
            description: "Track id (e.g. 'tta:539' or 'song_539')",
          },
          name: {
            type: GenAiType.STRING,
            description: "Track name (fuzzy match supported)",
          },
        },
      },
    },
    {
      name: "play_url",
      description:
        "Stream an https:// audio URL through Kenku FM's built-in playlist player.",
      parameters: {
        type: GenAiType.OBJECT,
        properties: {
          url: {
            type: GenAiType.STRING,
            description: "Direct https:// audio stream URL",
          },
          title: {
            type: GenAiType.STRING,
            description: "Optional display title in Kenku FM",
          },
        },
        required: ["url"],
      },
    },
    {
      name: "stop",
      description: "Stop current music/ambience playback.",
      parameters: {
        type: GenAiType.OBJECT,
        properties: {},
      },
    },
    {
      name: "set_volume",
      description: "Set playback volume between 0.0 (silent) and 1.0 (full).",
      parameters: {
        type: GenAiType.OBJECT,
        properties: {
          volume: {
            type: GenAiType.NUMBER,
            description: "Volume level from 0.0 to 1.0",
          },
        },
        required: ["volume"],
      },
    },
    {
      name: "now_playing",
      description: "Check the currently playing track and volume.",
      parameters: {
        type: GenAiType.OBJECT,
        properties: {},
      },
    },
    {
      name: "reply",
      description:
        "Post a brief confirmation or status message to the Discord text channel.",
      parameters: {
        type: GenAiType.OBJECT,
        properties: {
          text: {
            type: GenAiType.STRING,
            description: "Concise plain-text message for the Discord text channel",
          },
        },
        required: ["text"],
      },
    },
  ];
}

function defaultConnectLive({
  apiKey,
  apiVersion,
  connectParams,
}: {
  apiKey: string;
  apiVersion?: string;
  connectParams: LiveConnectParameters;
}): Promise<LiveSessionLike> {
  const ai = new GoogleGenAI({
    apiKey,
    ...(apiVersion ? { apiVersion } : {}),
  });
  return ai.live.connect(connectParams);
}

/**
 * Persistent bidirectional Gemini Live session per guild using `@google/genai`:
 *
 * - Streams 48 kHz Discord PCM → anti-aliased 16 kHz PCM directly via
 *   `sendRealtimeInput` (no external Whisper STT needed).
 * - Emits live `inputTranscription` as `HarnessEvent` `{ t: "transcript" }`.
 * - Executes live function calls (`toolCall` → shared `TabletopAudioService` +
 *   agent-only `reply` → `sendToolResponse`), honoring `toolCallCancellation`.
 * - Enables `contextWindowCompression` (`slidingWindow`) + `sessionResumption`
 *   and seamlessly reconnects on `goAway` or transient disconnects so 3–5 hour
 *   tabletop sessions run uninterrupted.
 */
export class GeminiLiveSession {
  readonly guildId: string;
  private readonly manager: HarnessManager;
  private readonly service: TabletopAudioService;
  private readonly sendTextMessage: (
    channelId: string,
    content: string
  ) => Promise<void>;
  private readonly getLivePlayback?: () => Promise<PlaylistPlaybackReply | null>;
  private readonly onOutputAudio?: (pcm24k: Buffer, mimeType: string) => void;
  private readonly connectLive: LiveConnector;
  private readonly reconnectBaseMs: number;

  private session: LiveSessionLike | null = null;
  private connecting: Promise<void> | null = null;
  private closed = false;
  private resumptionHandle?: string;
  private reconnectAttempts = 0;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private readonly resampler = new Pcm48kTo16kResampler();
  private lastSpeaker = "Voice";
  private pendingInputTranscript = "";
  private readonly activeToolCalls = new Map<string, AbortController>();
  private readonly cancelledToolCalls = new Set<string>();

  constructor(options: GeminiLiveSessionOptions) {
    this.guildId = options.guildId;
    this.manager = options.manager;
    this.service = options.service;
    this.sendTextMessage = options.sendTextMessage;
    this.getLivePlayback = options.getLivePlayback;
    this.onOutputAudio = options.onOutputAudio;
    this.connectLive = options.connectLive ?? defaultConnectLive;
    this.reconnectBaseMs = options.reconnectBaseMs ?? 1000;
  }

  get isConnected(): boolean {
    return this.session !== null && !this.closed;
  }

  get currentResumptionHandle(): string | undefined {
    return this.resumptionHandle;
  }

  async connect(): Promise<void> {
    if (this.closed) return;
    if (this.session) return;
    if (this.connecting) return this.connecting;

    this.connecting = this.openSession().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  /** Stream a 48 kHz s16le mono PCM chunk from Discord VoiceListener directly to Gemini Live as 16 kHz PCM. */
  sendAudio48k(pcm48kMono: Buffer, speakerName?: string): void {
    if (this.closed || !this.session) return;
    if (speakerName) this.lastSpeaker = speakerName;

    const pcm16k = this.resampler.push(pcm48kMono);
    if (pcm16k.length === 0) return;

    try {
      this.session.sendRealtimeInput({
        audio: {
          data: pcm16k.toString("base64"),
          mimeType: "audio/pcm;rate=16000",
        },
      });
    } catch (err) {
      this.manager.emitEvent({
        t: "error",
        where: "llm",
        message: `Gemini Live audio send failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
    }
  }

  /** Notify Gemini Live that active speech has paused so VAD finalizes promptly. */
  sendAudioStreamEnd(): void {
    if (this.closed || !this.session) return;
    this.resampler.reset();
    try {
      this.session.sendRealtimeInput({ audioStreamEnd: true });
    } catch {
      // Ignore if socket is already closing
    }
  }

  /** Send a text turn directly into the open Gemini Live session. */
  async sendText(text: string, speaker?: string): Promise<void> {
    if (this.closed) return;
    if (!this.session) {
      await this.connect();
    }
    if (!this.session || this.closed) return;
    if (speaker) this.lastSpeaker = speaker;
    const formatted = speaker ? `[${speaker}]: ${text}` : text;
    this.session.sendClientContent({
      turns: [{ role: "user", parts: [{ text: formatted }] }],
      turnComplete: true,
    });
  }

  /** Permanently close the session, cancel reconnects, and abort in-flight tools. */
  close(): void {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    for (const controller of this.activeToolCalls.values()) {
      controller.abort();
    }
    this.activeToolCalls.clear();
    this.cancelledToolCalls.clear();
    this.resampler.reset();
    this.flushInputTranscript();
    const prev = this.session;
    this.session = null;
    try {
      prev?.close();
    } catch {
      // Ignore close errors
    }
  }

  private buildLiveConfig(config: HarnessConfig): {
    model: string;
    apiVersion?: string;
    liveConfig: LiveConnectConfig;
  } {
    const gl = { ...DEFAULT_GEMINI_LIVE_CONFIG, ...(config.llm.geminiLive ?? {}) };
    const model = config.llm.model?.trim() || DEFAULT_GEMINI_LIVE_MODEL;

    const wakeLine = config.wakeWord?.trim()
      ? `\n5. Wake word configured: only act when someone addresses "${config.wakeWord.trim()}" or clearly requests a music/ambience change.`
      : "";

    const liveConfig: LiveConnectConfig = {
      responseModalities: [
        gl.responseModality === "TEXT" ? Modality.TEXT : Modality.AUDIO,
      ],
      systemInstruction: `${VOICE_AGENT_SYSTEM_PROMPT}${wakeLine}`,
      tools: [{ functionDeclarations: buildGeminiLiveToolDeclarations() }],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    };

    if (gl.contextCompression) {
      liveConfig.contextWindowCompression = { slidingWindow: {} };
    }
    if (gl.sessionResumption) {
      liveConfig.sessionResumption = this.resumptionHandle
        ? { handle: this.resumptionHandle }
        : {};
    }
    if (gl.proactiveAudio) {
      liveConfig.proactivity = { proactiveAudio: true };
    }
    if (gl.thinkingLevel) {
      liveConfig.thinkingConfig = {
        // Cast preserves compatibility across @google/genai thinkingConfig variants
        thinkingLevel: gl.thinkingLevel as never,
      };
    }

    const apiVersion =
      gl.apiVersion?.trim() || (gl.proactiveAudio ? "v1alpha" : undefined);

    return { model, apiVersion, liveConfig };
  }

  private async openSession(): Promise<void> {
    const config = this.manager.getConfig();
    const keyRef = config.llm.apiKeyRef || "env:GEMINI_API_KEY";
    const apiKey = this.manager.secrets.getSecret(keyRef);
    if (!apiKey) {
      const msg = `Gemini Live API key missing (configure "${keyRef}" or save LLM API key in Settings)`;
      this.manager.emitEvent({ t: "error", where: "llm", message: msg });
      throw new Error(msg);
    }

    const { model, apiVersion, liveConfig } = this.buildLiveConfig(config);
    let currentSession: LiveSessionLike | null = null;

    const connected = await this.connectLive({
      apiKey,
      apiVersion,
      connectParams: {
        model,
        config: liveConfig,
        callbacks: {
          onopen: () => {
            this.reconnectAttempts = 0;
          },
          onmessage: (message: LiveServerMessage) => {
            this.handleServerMessage(message).catch((err) => {
              this.manager.emitEvent({
                t: "error",
                where: "llm",
                message: err instanceof Error ? err.message : String(err),
              });
            });
          },
          onerror: (e: ErrorEvent) => {
            this.manager.emitEvent({
              t: "error",
              where: "llm",
              message: e?.message || "Gemini Live WebSocket error",
            });
          },
          onclose: () => {
            // Only react if this callback belongs to the active session
            if (this.session === currentSession) {
              this.session = null;
              this.scheduleReconnect();
            }
          },
        },
      },
    });

    if (this.closed) {
      connected.close();
      return;
    }
    currentSession = connected;
    this.session = connected;
    this.reconnectAttempts = 0;
  }

  private async handleServerMessage(msg: LiveServerMessage): Promise<void> {
    if (this.closed) return;

    if (msg.sessionResumptionUpdate?.resumable && msg.sessionResumptionUpdate.newHandle) {
      this.resumptionHandle = msg.sessionResumptionUpdate.newHandle;
    }

    if (msg.goAway) {
      // Server notified imminent disconnect; proactively rotate with saved handle
      this.rotateSession();
      return;
    }

    if (msg.toolCallCancellation?.ids?.length) {
      for (const id of msg.toolCallCancellation.ids) {
        this.cancelledToolCalls.add(id);
        const controller = this.activeToolCalls.get(id);
        if (controller) {
          controller.abort();
          this.activeToolCalls.delete(id);
        }
      }
    }

    if (msg.serverContent?.inputTranscription?.text) {
      this.pendingInputTranscript += msg.serverContent.inputTranscription.text;
    }

    if (msg.serverContent?.modelTurn?.parts && this.onOutputAudio) {
      for (const part of msg.serverContent.modelTurn.parts) {
        if (
          part.inlineData?.data &&
          part.inlineData.mimeType?.startsWith("audio/")
        ) {
          this.onOutputAudio(
            Buffer.from(part.inlineData.data, "base64"),
            part.inlineData.mimeType
          );
        }
      }
    }

    if (msg.toolCall?.functionCalls?.length) {
      this.flushInputTranscript();
      await this.executeToolCalls(msg.toolCall.functionCalls);
    }

    if (msg.serverContent?.interrupted) {
      this.flushInputTranscript();
      if (this.manager.getConfig().enabled) {
        this.manager.emitEvent({ t: "state", state: "listening" });
      }
    }

    if (msg.serverContent?.turnComplete) {
      this.flushInputTranscript();
      if (
        this.manager.getConfig().enabled &&
        this.activeToolCalls.size === 0
      ) {
        this.manager.emitEvent({ t: "state", state: "listening" });
      }
    }
  }

  private flushInputTranscript(): void {
    const text = this.pendingInputTranscript.trim();
    this.pendingInputTranscript = "";
    if (!text) return;
    this.manager.emitEvent({
      t: "transcript",
      speaker: this.lastSpeaker,
      text,
    });
  }

  private async executeToolCalls(
    functionCalls: NonNullable<NonNullable<LiveServerMessage["toolCall"]>["functionCalls"]>
  ): Promise<void> {
    if (!this.manager.getConfig().enabled) return;
    this.manager.emitEvent({ t: "state", state: "acting" });

    const responses: FunctionResponse[] = [];

    for (const fc of functionCalls) {
      const id = fc.id || `gl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const name = fc.name || "";
      const args = (fc.args ?? {}) as Record<string, any>;

      if (this.cancelledToolCalls.has(id)) {
        this.cancelledToolCalls.delete(id);
        continue;
      }

      const controller = new AbortController();
      this.activeToolCalls.set(id, controller);

      try {
        const result = await this.invokeTool(name, args);
        if (controller.signal.aborted || this.cancelledToolCalls.has(id) || this.closed) {
          this.cancelledToolCalls.delete(id);
          continue;
        }
        this.manager.emitEvent({ t: "tool", name, args, ok: true });
        responses.push({
          id,
          name,
          response: { output: result },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.manager.emitEvent({ t: "tool", name, args, ok: false });
        this.manager.emitEvent({
          t: "error",
          where: "tool",
          message: `${name}: ${message}`,
        });
        if (!controller.signal.aborted && !this.closed) {
          responses.push({
            id,
            name,
            response: { error: message },
          });
        }
      } finally {
        this.activeToolCalls.delete(id);
      }
    }

    if (responses.length > 0 && this.session && !this.closed) {
      this.session.sendToolResponse({ functionResponses: responses });
    }
    if (this.manager.getConfig().enabled && !this.closed) {
      this.manager.emitEvent({ t: "state", state: "listening" });
    }
  }

  private async invokeTool(
    name: string,
    args: Record<string, any>
  ): Promise<unknown> {
    switch (name) {
      case "tabletop_search": {
        const all = await this.service.listTracks(
          typeof args.query === "string" ? args.query : undefined
        );
        const rawLimit =
          typeof args.limit === "number" && Number.isFinite(args.limit)
            ? Math.min(50, Math.max(1, Math.floor(args.limit)))
            : 10;
        return { tracks: all.slice(0, rawLimit), total: all.length };
      }
      case "play_track":
        return this.service.play({
          id: typeof args.id === "string" ? args.id : undefined,
          name: typeof args.name === "string" ? args.name : undefined,
        });
      case "play_url":
        return this.service.playUrl({
          url: typeof args.url === "string" ? args.url : undefined,
          title: typeof args.title === "string" ? args.title : undefined,
        });
      case "stop":
        return this.service.stop();
      case "set_volume": {
        const volume = await this.service.setVolume(args.volume);
        return { volume };
      }
      case "now_playing": {
        const state = await this.service.getState();
        const player = this.getLivePlayback
          ? await this.getLivePlayback().catch((): null => null)
          : null;
        return player ? { ...state, player } : state;
      }
      case "reply": {
        const text = typeof args.text === "string" ? args.text.trim() : "";
        if (!text) throw new Error("reply requires non-empty text");
        const cfg = this.manager.getConfig();
        if (cfg.enabled && cfg.textChannelId) {
          await this.sendTextMessage(cfg.textChannelId, text);
        }
        return { sent: true, text };
      }
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  private rotateSession(): void {
    if (this.closed) return;
    const prev = this.session;
    this.session = null;
    try {
      prev?.close();
    } catch {
      // Ignore close errors
    }
    this.connect().catch((err) => {
      this.manager.emitEvent({
        t: "error",
        where: "llm",
        message: `Gemini Live session rotation failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    const gl = {
      ...DEFAULT_GEMINI_LIVE_CONFIG,
      ...(this.manager.getConfig().llm.geminiLive ?? {}),
    };
    if (!gl.sessionResumption) return;

    const delay = Math.min(
      MAX_RECONNECT_DELAY_MS,
      this.reconnectBaseMs * Math.pow(2, this.reconnectAttempts)
    );
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.closed) return;
      this.connect().catch(() => {
        this.scheduleReconnect();
      });
    }, delay);
  }
}
