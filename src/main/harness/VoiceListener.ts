import { Readable, Transform } from "stream";
import { EndBehaviorType, VoiceConnection } from "@discordjs/voice";
import prism from "prism-media";
import { TypedEmitter } from "tiny-typed-emitter";

import { Utterance } from "../../types/harness";
import { PCM_SAMPLE_RATE } from "./stt";

export interface VoicePcmChunk {
  guildId: string;
  userId: string;
  /** 48 kHz signed 16-bit little-endian mono PCM frame (~20 ms). */
  pcm48kMono: Buffer;
}

export interface VoiceListenerEvents {
  utteranceStart: (userId: string) => void;
  utteranceEnd: (userId: string) => void;
  pcmChunk: (chunk: VoicePcmChunk) => void;
  utterance: (utterance: Utterance) => void;
  error: (error: Error) => void;
}

export interface VoiceListenerOptions {
  guildId: string;
  /** Bot's own Discord user ID — always ignored so Kenku's own music never loops back. */
  botUserId?: string;
  /** Milliseconds of silence before ending an utterance (default 1000). */
  silenceMs?: number;
  /** Maximum utterance length in ms (default 30000). */
  maxUtteranceMs?: number;
  /** Ignore tiny clicks/glitches shorter than this (default 250 ms). */
  minUtteranceMs?: number;
  /** Minimum RMS amplitude (0..32767) required to emit an utterance (default 120). */
  minRms?: number;
  resolveDisplayName?: (userId: string) => Promise<string> | string;
  /** Injectable Opus→stereo-PCM decoder factory for unit tests. */
  createDecoder?: () => Transform;
}

interface ActiveBuffer {
  userId: string;
  startedAt: number;
  chunks: Buffer[];
  totalBytes: number;
  opusStream: Readable;
  decoder: Transform;
  maxTimer: ReturnType<typeof setTimeout>;
  closed: boolean;
}

/** Downmix 48 kHz s16le stereo PCM to mono s16le PCM. */
export function stereoToMonoPcm(stereo: Buffer): Buffer {
  const frames = Math.floor(stereo.length / 4);
  const mono = Buffer.allocUnsafe(frames * 2);
  for (let i = 0; i < frames; i++) {
    const left = stereo.readInt16LE(i * 4);
    const right = stereo.readInt16LE(i * 4 + 2);
    mono.writeInt16LE((left + right) >> 1, i * 2);
  }
  return mono;
}

/** Compute RMS amplitude of s16le mono PCM (0..32767). */
export function pcmRms(mono: Buffer): number {
  const samples = Math.floor(mono.length / 2);
  if (samples === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples; i++) {
    const s = mono.readInt16LE(i * 2);
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / samples);
}

/**
 * Receives per-user Opus audio from an existing `@discordjs/voice` connection
 * (DAVE decryption is handled transparently by `@discordjs/voice` 0.19 +
 * `@snazzah/davey`), decodes to 48 kHz s16le mono PCM, buffers until silence
 * or `maxUtteranceMs`, emits an `Utterance`, and releases memory immediately.
 */
export class VoiceListener extends TypedEmitter<VoiceListenerEvents> {
  private readonly guildId: string;
  private readonly botUserId?: string;
  private readonly silenceMs: number;
  private readonly maxUtteranceMs: number;
  private readonly minUtteranceMs: number;
  private readonly minRms: number;
  private readonly resolveDisplayName: (
    userId: string
  ) => Promise<string> | string;
  private readonly createDecoder: () => Transform;

  private connection?: VoiceConnection;
  private readonly active = new Map<string, ActiveBuffer>();
  private readonly onSpeakingStart = (userId: string) =>
    this.handleSpeakingStart(userId);

  constructor(options: VoiceListenerOptions) {
    super();
    this.guildId = options.guildId;
    this.botUserId = options.botUserId;
    this.silenceMs = options.silenceMs ?? 1000;
    this.maxUtteranceMs = options.maxUtteranceMs ?? 30000;
    this.minUtteranceMs = options.minUtteranceMs ?? 250;
    this.minRms = options.minRms ?? 120;
    this.resolveDisplayName = options.resolveDisplayName ?? ((id) => id);
    this.createDecoder =
      options.createDecoder ??
      (() =>
        new prism.opus.Decoder({
          rate: PCM_SAMPLE_RATE,
          channels: 2,
          frameSize: 960,
        }));
  }

  get activeSpeakers(): number {
    return this.active.size;
  }

  attach(connection: VoiceConnection): void {
    this.detach();
    this.connection = connection;
    connection.receiver.speaking.on("start", this.onSpeakingStart);
  }

  detach(): void {
    if (this.connection) {
      this.connection.receiver.speaking.off("start", this.onSpeakingStart);
      this.connection = undefined;
    }
    for (const userId of Array.from(this.active.keys())) {
      this.closeBuffer(userId, false);
    }
  }

  private handleSpeakingStart(userId: string): void {
    // RFC 0001 §7 rule 1: receive-only on other users' streams; never listen to self.
    if (!this.connection || userId === this.botUserId) {
      return;
    }
    if (this.active.has(userId)) {
      return;
    }

    const opusStream = this.connection.receiver.subscribe(userId, {
      end: {
        behavior: EndBehaviorType.AfterSilence,
        duration: this.silenceMs,
      },
    });
    const decoder = this.createDecoder();
    const maxBytes =
      Math.ceil((this.maxUtteranceMs / 1000) * PCM_SAMPLE_RATE) * 2;

    const entry: ActiveBuffer = {
      userId,
      startedAt: Date.now(),
      chunks: [],
      totalBytes: 0,
      opusStream,
      decoder,
      maxTimer: setTimeout(() => this.closeBuffer(userId, true), this.maxUtteranceMs),
      closed: false,
    };

    this.active.set(userId, entry);
    this.emit("utteranceStart", userId);

    opusStream.pipe(decoder);

    decoder.on("data", (stereoChunk: Buffer) => {
      if (entry.closed) return;
      const mono = stereoToMonoPcm(stereoChunk);
      this.emit("pcmChunk", {
        guildId: this.guildId,
        userId,
        pcm48kMono: mono,
      });
      entry.chunks.push(mono);
      entry.totalBytes += mono.length;
      if (entry.totalBytes >= maxBytes) {
        this.closeBuffer(userId, true);
      }
    });

    const onError = (err: Error) => {
      this.emit("error", err);
      this.closeBuffer(userId, false);
    };
    opusStream.on("error", onError);
    decoder.on("error", onError);

    decoder.once("end", () => this.closeBuffer(userId, true));
    opusStream.once("close", () => this.closeBuffer(userId, true));
  }

  private closeBuffer(userId: string, emitIfValid: boolean): void {
    const entry = this.active.get(userId);
    if (!entry || entry.closed) return;
    entry.closed = true;
    clearTimeout(entry.maxTimer);
    this.active.delete(userId);

    entry.opusStream.unpipe(entry.decoder);
    entry.opusStream.destroy();
    entry.decoder.destroy();

    const chunks = entry.chunks;
    entry.chunks = [];
    this.emit("utteranceEnd", userId);

    if (!emitIfValid || chunks.length === 0) return;

    const pcm = Buffer.concat(chunks);
    const durationMs = Math.round((pcm.length / 2 / PCM_SAMPLE_RATE) * 1000);
    if (durationMs < this.minUtteranceMs) return;
    if (pcmRms(pcm) < this.minRms) return;

    Promise.resolve(this.resolveDisplayName(userId))
      .catch(() => userId)
      .then((displayName) => {
        this.emit("utterance", {
          guildId: this.guildId,
          userId,
          displayName,
          startedAt: entry.startedAt,
          durationMs,
          pcm,
        });
      });
  }
}
