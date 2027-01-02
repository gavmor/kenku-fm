import { TypedEmitter } from "tiny-typed-emitter";
import { VoiceConnection } from "@discordjs/voice";

import {
  DEFAULT_HARNESS_CONFIG,
  HarnessConfig,
  HarnessEvent,
  HarnessState,
  Transcript,
  Utterance,
} from "../../types/harness";
import { SecretResolver, createElectronSecretStore } from "./secretStore";
import { transcribePcm } from "./stt";
import { VoiceListener, VoiceListenerOptions } from "./VoiceListener";

export interface HarnessVoiceHost {
  activeVoice?: {
    connection: VoiceConnection;
    guildId: string;
    channelId: string;
    botUserId?: string;
  };
  setListenEnabled(enabled: boolean): void;
  resolveDisplayName(guildId: string, userId: string): Promise<string>;
  sendTextMessage(channelId: string, content: string): Promise<void>;
  on(
    event: "voiceJoined",
    listener: (info: {
      connection: VoiceConnection;
      guildId: string;
      channelId: string;
      botUserId?: string;
    }) => void
  ): unknown;
  on(
    event: "voiceLeft",
    listener: (info: { guildId: string; channelId: string }) => void
  ): unknown;
  off(event: "voiceJoined", listener: (...args: any[]) => void): unknown;
  off(event: "voiceLeft", listener: (...args: any[]) => void): unknown;
}

export interface HarnessAudioDucker {
  getVolume(): Promise<number>;
  setVolume(volume: number): Promise<void>;
}

export interface NativeAudioBridge {
  isActive(config: HarnessConfig): boolean;
  onVoiceJoined(guildId: string): Promise<void> | void;
  onPcmChunk(
    guildId: string,
    userId: string,
    displayName: string,
    pcm48kMono: Buffer
  ): void;
  onSpeechIdle(guildId: string): void;
  onVoiceLeft(guildId: string): void;
  onConfigChanged(config: HarnessConfig): Promise<void> | void;
}

export interface HarnessManagerOptions {
  voiceHost?: HarnessVoiceHost;
  ducker?: HarnessAudioDucker;
  secrets?: SecretResolver;
  transcribe?: (pcm: Buffer, config: HarnessConfig, apiKey?: string) => Promise<string>;
  createListener?: (opts: VoiceListenerOptions) => VoiceListener;
  onTranscript?: (transcript: Transcript) => Promise<void> | void;
  onDisable?: () => void;
  nativeAudioBridge?: NativeAudioBridge;
}

interface HarnessManagerEvents {
  event: (event: HarnessEvent) => void;
}

export const CONSENT_NOTICE =
  "Kenku FM voice harness is enabled: listening and transcribing voice in this channel. Audio is processed in memory and never persisted.";

/**
 * Coordinates RFC 0001 Stage 4 (voice receive + STT + ducking + consent + event
 * stream) and provides the lifecycle/state hooks consumed by Stage 5's agent
 * and native Gemini Live streaming sessions.
 */
export class HarnessManager extends TypedEmitter<HarnessManagerEvents> {
  private config: HarnessConfig = {
    ...DEFAULT_HARNESS_CONFIG,
    stt: { ...DEFAULT_HARNESS_CONFIG.stt },
    llm: {
      ...DEFAULT_HARNESS_CONFIG.llm,
      ...(DEFAULT_HARNESS_CONFIG.llm.geminiLive
        ? { geminiLive: { ...DEFAULT_HARNESS_CONFIG.llm.geminiLive } }
        : {}),
    },
  };
  private state: HarnessState = "off";
  private listener?: VoiceListener;
  private activeGuildId?: string;
  private preDuckVolume?: number;
  private inFlightTranscriptions = 0;
  private readonly displayNameCache = new Map<string, string>();

  private readonly voiceHost?: HarnessVoiceHost;
  private readonly ducker?: HarnessAudioDucker;
  readonly secrets: SecretResolver;
  private readonly transcribeFn: (
    pcm: Buffer,
    config: HarnessConfig,
    apiKey?: string
  ) => Promise<string>;
  private readonly createListener: (opts: VoiceListenerOptions) => VoiceListener;
  private transcriptHandler?: (transcript: Transcript) => Promise<void> | void;
  private disableHandler?: () => void;
  private nativeAudioBridge?: NativeAudioBridge;

  private readonly handleVoiceJoined = (info: {
    connection: VoiceConnection;
    guildId: string;
    channelId: string;
    botUserId?: string;
  }) => {
    if (this.config.enabled) {
      this.attachToVoice(info);
    }
  };

  private readonly handleVoiceLeft = (info: {
    guildId: string;
    channelId: string;
  }) => {
    this.detachListener();
    this.nativeAudioBridge?.onVoiceLeft(info.guildId);
    this.restoreDucking().catch((): void => undefined);
    this.disableHandler?.();
    this.setState(this.config.enabled ? "idle" : "off");
  };

  constructor(options: HarnessManagerOptions = {}) {
    super();
    this.voiceHost = options.voiceHost;
    this.ducker = options.ducker;
    this.secrets = options.secrets ?? createElectronSecretStore();
    this.transcribeFn =
      options.transcribe ??
      ((pcm, cfg, apiKey) => transcribePcm(pcm, { config: cfg.stt, apiKey }));
    this.createListener =
      options.createListener ?? ((opts) => new VoiceListener(opts));
    this.transcriptHandler = options.onTranscript;
    this.disableHandler = options.onDisable;
    this.nativeAudioBridge = options.nativeAudioBridge;

    this.voiceHost?.on("voiceJoined", this.handleVoiceJoined);
    this.voiceHost?.on("voiceLeft", this.handleVoiceLeft);
  }

  destroy(): void {
    this.voiceHost?.off("voiceJoined", this.handleVoiceJoined);
    this.voiceHost?.off("voiceLeft", this.handleVoiceLeft);
    this.detachListener();
    this.disableHandler?.();
    this.setState("off");
  }

  setTranscriptHandler(
    handler: ((transcript: Transcript) => Promise<void> | void) | undefined,
    onDisable?: () => void
  ): void {
    this.transcriptHandler = handler;
    this.disableHandler = onDisable;
  }

  setNativeAudioBridge(bridge: NativeAudioBridge | undefined): void {
    this.nativeAudioBridge = bridge;
  }

  isNativeAudioActive(): boolean {
    return Boolean(this.nativeAudioBridge?.isActive(this.config));
  }

  getConfig(): HarnessConfig {
    return {
      ...this.config,
      stt: { ...this.config.stt },
      llm: {
        ...this.config.llm,
        ...(this.config.llm.geminiLive
          ? { geminiLive: { ...this.config.llm.geminiLive } }
          : {}),
      },
    };
  }

  getState(): HarnessState {
    return this.state;
  }

  /** Public helper so agent turns (Stage 5) can emit state/tool/error events. */
  emitEvent(event: HarnessEvent): void {
    if (event.t === "state") {
      if (event.state === this.state) return;
      this.state = event.state;
    }
    this.emit("event", event);
  }

  subscribe(listener: (event: HarnessEvent) => void): () => void {
    this.on("event", listener);
    return () => this.off("event", listener);
  }

  async updateConfig(patch: Partial<HarnessConfig>): Promise<{
    config: HarnessConfig;
    state: HarnessState;
  }> {
    const wasEnabled = this.config.enabled;
    const next: HarnessConfig = {
      ...this.config,
      ...patch,
      stt: { ...this.config.stt, ...(patch.stt ?? {}) },
      llm: {
        ...this.config.llm,
        ...(patch.llm ?? {}),
        ...(this.config.llm.geminiLive || patch.llm?.geminiLive
          ? {
              geminiLive: {
                ...(this.config.llm.geminiLive ?? {}),
                ...(patch.llm?.geminiLive ?? {}),
              },
            }
          : {}),
      },
    };
    if (!Number.isFinite(next.silenceMs) || next.silenceMs < 100) {
      next.silenceMs = DEFAULT_HARNESS_CONFIG.silenceMs;
    }
    if (!Number.isFinite(next.maxUtteranceMs) || next.maxUtteranceMs < 1000) {
      next.maxUtteranceMs = DEFAULT_HARNESS_CONFIG.maxUtteranceMs;
    }
    if (next.duckVolume !== undefined) {
      next.duckVolume = Math.min(1, Math.max(0, next.duckVolume));
    }

    this.config = next;
    this.voiceHost?.setListenEnabled(next.enabled);

    if (!next.enabled) {
      this.detachListener();
      await this.restoreDucking();
      this.disableHandler?.();
      this.setState("off");
    } else {
      await this.nativeAudioBridge?.onConfigChanged(next);
      if (!wasEnabled && next.textChannelId && this.voiceHost) {
        this.voiceHost
          .sendTextMessage(next.textChannelId, CONSENT_NOTICE)
          .catch((err) => {
            this.emitEvent({
              t: "error",
              where: "voice",
              message: `Failed to post consent notice: ${
                err instanceof Error ? err.message : String(err)
              }`,
            });
          });
      }
      if (this.voiceHost?.activeVoice) {
        this.attachToVoice(this.voiceHost.activeVoice);
      } else {
        this.setState("idle");
      }
    }

    return { config: this.getConfig(), state: this.state };
  }

  /** Process an utterance directly (skipped when native audio streaming handles PCM directly). */
  async handleUtterance(utterance: Utterance): Promise<Transcript | null> {
    if (!this.config.enabled) return null;
    if (this.isNativeAudioActive()) return null;

    this.inFlightTranscriptions++;
    this.setState("transcribing");
    let text = "";
    try {
      const apiKey = this.secrets.getSecret(this.config.stt.apiKeyRef);
      text = (await this.transcribeFn(utterance.pcm, this.config, apiKey)).trim();
    } catch (err) {
      this.emitEvent({
        t: "error",
        where: "stt",
        message: err instanceof Error ? err.message : String(err),
      });
      return null;
    } finally {
      this.inFlightTranscriptions = Math.max(0, this.inFlightTranscriptions - 1);
      if (
        this.config.enabled &&
        this.inFlightTranscriptions === 0 &&
        this.state === "transcribing"
      ) {
        this.setState(this.listener ? "listening" : "idle");
      }
    }

    if (!text) return null;

    const wake = this.config.wakeWord?.trim().toLowerCase();
    if (wake && !text.toLowerCase().includes(wake)) {
      return null;
    }

    const { pcm: _dropped, ...meta } = utterance;
    const transcript: Transcript = { utterance: meta, text };
    this.emitEvent({
      t: "transcript",
      speaker: meta.displayName,
      text,
    });

    if (this.transcriptHandler) {
      await this.transcriptHandler(transcript);
    }

    return transcript;
  }

  private setState(next: HarnessState): void {
    this.emitEvent({ t: "state", state: next });
  }

  private attachToVoice(info: {
    connection: VoiceConnection;
    guildId: string;
    channelId: string;
    botUserId?: string;
  }): void {
    this.detachListener();
    this.activeGuildId = info.guildId;
    const listener = this.createListener({
      guildId: info.guildId,
      botUserId: info.botUserId,
      silenceMs: this.config.silenceMs,
      maxUtteranceMs: this.config.maxUtteranceMs,
      resolveDisplayName: (userId) => this.resolveCachedName(info.guildId, userId),
    });

    listener.on("utteranceStart", (userId) => {
      // Prime display name cache asynchronously for native audio transcript attribution
      this.resolveCachedName(info.guildId, userId).catch((): void => undefined);
      this.applyDucking().catch((): void => undefined);
    });
    listener.on("pcmChunk", ({ guildId, userId, pcm48kMono }) => {
      if (this.isNativeAudioActive()) {
        const displayName =
          this.displayNameCache.get(`${guildId}:${userId}`) ?? userId;
        this.nativeAudioBridge?.onPcmChunk(guildId, userId, displayName, pcm48kMono);
      }
    });
    listener.on("utteranceEnd", () => {
      if (listener.activeSpeakers === 0) {
        if (this.isNativeAudioActive()) {
          this.nativeAudioBridge?.onSpeechIdle(info.guildId);
        }
        this.restoreDucking().catch((): void => undefined);
      }
    });
    listener.on("utterance", (utterance) => {
      if (this.isNativeAudioActive()) {
        return;
      }
      this.handleUtterance(utterance).catch((err) => {
        this.emitEvent({
          t: "error",
          where: "voice",
          message: err instanceof Error ? err.message : String(err),
        });
      });
    });
    listener.on("error", (err) => {
      this.emitEvent({ t: "error", where: "voice", message: err.message });
    });

    listener.attach(info.connection);
    this.listener = listener;
    this.setState("listening");

    if (this.isNativeAudioActive()) {
      Promise.resolve(this.nativeAudioBridge?.onVoiceJoined(info.guildId)).catch(
        (err) => {
          this.emitEvent({
            t: "error",
            where: "llm",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      );
    }
  }

  private async resolveCachedName(
    guildId: string,
    userId: string
  ): Promise<string> {
    const key = `${guildId}:${userId}`;
    const cached = this.displayNameCache.get(key);
    if (cached) return cached;
    const name = this.voiceHost
      ? await this.voiceHost.resolveDisplayName(guildId, userId)
      : userId;
    this.displayNameCache.set(key, name);
    return name;
  }

  private detachListener(): void {
    if (this.listener) {
      this.listener.detach();
      this.listener.removeAllListeners();
      this.listener = undefined;
    }
    this.activeGuildId = undefined;
  }

  private async applyDucking(): Promise<void> {
    if (
      this.config.duckVolume === undefined ||
      !this.ducker ||
      this.preDuckVolume !== undefined
    ) {
      return;
    }
    const current = await this.ducker.getVolume();
    this.preDuckVolume = current;
    if (this.config.duckVolume < current) {
      await this.ducker.setVolume(this.config.duckVolume);
    }
  }

  private async restoreDucking(): Promise<void> {
    if (this.preDuckVolume === undefined || !this.ducker) return;
    const target = this.preDuckVolume;
    this.preDuckVolume = undefined;
    await this.ducker.setVolume(target);
  }
}
