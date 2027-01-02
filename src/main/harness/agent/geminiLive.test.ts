import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { VoiceConnection } from "@discordjs/voice";
import {
  LiveConnectParameters,
  LiveServerMessage,
  Modality,
} from "@google/genai";

import { HarnessManager, HarnessVoiceHost } from "../HarnessManager";
import { SafeSecretStore } from "../secretStore";
import { VoiceListener } from "../VoiceListener";
import { downsample48kTo16k, Pcm48kTo16kResampler } from "../pcmResample";
import { TabletopAudioService } from "../../remote/tabletopaudio/service";
import { mockSource } from "../../remote/tabletopaudio/testUtils";
import {
  GeminiLiveSession,
  LiveConnector,
  LiveSessionLike,
} from "./GeminiLiveSession";
import { VoiceAgentHarness } from "./VoiceAgentHarness";
import { HarnessEvent } from "../../../types/harness";

function makeStereo48k(frames: number, value = 6000): Buffer {
  const buf = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i++) {
    buf.writeInt16LE(value, i * 4);
    buf.writeInt16LE(value, i * 4 + 2);
  }
  return buf;
}

class FakeVoiceHost extends EventEmitter implements HarnessVoiceHost {
  activeVoice?: HarnessVoiceHost["activeVoice"];
  listenEnabled = false;
  sentMessages: Array<{ channelId: string; content: string }> = [];

  setListenEnabled(enabled: boolean): void {
    this.listenEnabled = enabled;
  }

  async resolveDisplayName(_guildId: string, userId: string): Promise<string> {
    return `GM_${userId}`;
  }

  async sendTextMessage(channelId: string, content: string): Promise<void> {
    this.sentMessages.push({ channelId, content });
  }
}

interface FakeLiveHandle {
  connectParams: LiveConnectParameters;
  apiKey: string;
  apiVersion?: string;
  session: LiveSessionLike & {
    sendRealtimeInput: ReturnType<typeof vi.fn>;
    sendClientContent: ReturnType<typeof vi.fn>;
    sendToolResponse: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  };
  emitMessage: (msg: Partial<LiveServerMessage>) => void;
  emitClose: () => void;
}

function createFakeConnector() {
  const connections: FakeLiveHandle[] = [];
  const connectLive: LiveConnector = vi.fn(
    async ({ apiKey, apiVersion, connectParams }) => {
      const session = {
        sendRealtimeInput: vi.fn(),
        sendClientContent: vi.fn(),
        sendToolResponse: vi.fn(),
        close: vi.fn(),
      };
      const handle: FakeLiveHandle = {
        apiKey,
        apiVersion,
        connectParams,
        session,
        emitMessage: (msg) =>
          connectParams.callbacks.onmessage(msg as LiveServerMessage),
        emitClose: () =>
          connectParams.callbacks.onclose?.({} as CloseEvent),
      };
      connections.push(handle);
      connectParams.callbacks.onopen?.();
      return session;
    }
  );
  return { connectLive, connections };
}

describe("Pcm48kTo16kResampler", () => {
  it("downsamples 48 kHz mono s16le to 16 kHz with exact 3:1 ratio", () => {
    const inSamples = 960; // 20 ms at 48 kHz
    const pcm48k = Buffer.alloc(inSamples * 2);
    for (let i = 0; i < inSamples; i++) {
      pcm48k.writeInt16LE(3000, i * 2);
    }
    const pcm16k = downsample48kTo16k(pcm48k);
    expect(pcm16k.length).toBe(320 * 2); // 20 ms at 16 kHz
    expect(pcm16k.readInt16LE(0)).toBe(3000);
    expect(pcm16k.readInt16LE(pcm16k.length - 2)).toBe(3000);
  });

  it("preserves remainder samples across non-multiple-of-3 chunk boundaries", () => {
    const resampler = new Pcm48kTo16kResampler();
    const chunkA = Buffer.alloc(4 * 2); // 4 samples -> 1 out + 1 remainder
    const chunkB = Buffer.alloc(5 * 2); // 1 + 5 = 6 -> 2 out + 0 remainder
    for (let i = 0; i < 4; i++) chunkA.writeInt16LE(900, i * 2);
    for (let i = 0; i < 5; i++) chunkB.writeInt16LE(900, i * 2);

    const outA = resampler.push(chunkA);
    const outB = resampler.push(chunkB);
    expect(outA.length).toBe(2);
    expect(outB.length).toBe(4);
    expect(outA.readInt16LE(0)).toBe(900);
    expect(outB.readInt16LE(0)).toBe(900);
    expect(outB.readInt16LE(2)).toBe(900);
  });
});

describe("GeminiLiveSession (native audio + @google/genai)", () => {
  it("streams 48k Discord voice as 16k PCM directly to Gemini Live, bypasses Whisper STT, emits transcripts, and executes tools", async () => {
    const voiceHost = new FakeVoiceHost();
    const source = mockSource();
    const service = new TabletopAudioService(() => source);
    const transcribeSpy = vi.fn(async () => "should never be called");
    const { connectLive, connections } = createFakeConnector();
    const events: HarnessEvent[] = [];
    const outputAudio: Buffer[] = [];

    const manager = new HarnessManager({
      voiceHost,
      secrets: new SafeSecretStore({ env: { GEMINI_API_KEY: "gem-secret" } }),
      transcribe: transcribeSpy,
      createListener: (opts) =>
        new VoiceListener({
          ...opts,
          minUtteranceMs: 100,
          createDecoder: () => new PassThrough(),
        }),
    });
    manager.subscribe((e) => events.push(e));

    const harness = new VoiceAgentHarness({
      manager,
      service,
      sendTextMessage: (channelId, content) =>
        voiceHost.sendTextMessage(channelId, content),
      connectGeminiLive: connectLive,
      onGeminiOutputAudio: (pcm) => outputAudio.push(pcm),
    });

    await manager.updateConfig({
      enabled: true,
      textChannelId: "chan-tavern",
      llm: {
        provider: "gemini-live",
        model: "gemini-live-1",
        apiKeyRef: "env:GEMINI_API_KEY",
        geminiLive: {
          audioMode: "native-audio",
          responseModality: "AUDIO",
          proactiveAudio: true,
          thinkingLevel: "LOW",
          contextCompression: true,
          sessionResumption: true,
        },
      },
    });

    // Join voice channel on the single bot connection
    const speaking = new EventEmitter();
    const userStream = new PassThrough();
    const connection = {
      receiver: {
        speaking,
        subscribe: vi.fn(() => userStream),
      },
    } as unknown as VoiceConnection;

    voiceHost.activeVoice = {
      connection,
      guildId: "guild-42",
      channelId: "voice-1",
      botUserId: "bot-1",
    };
    voiceHost.emit("voiceJoined", voiceHost.activeVoice);
    await new Promise((r) => setTimeout(r, 20));

    expect(connections).toHaveLength(1);
    const live = connections[0];
    expect(live.apiKey).toBe("gem-secret");
    expect(live.apiVersion).toBe("v1alpha"); // proactiveAudio enabled
    expect(live.connectParams.model).toBe("gemini-live-1");
    expect(live.connectParams.config?.responseModalities).toEqual([
      Modality.AUDIO,
    ]);
    expect(live.connectParams.config?.contextWindowCompression).toEqual({
      slidingWindow: {},
    });
    expect(live.connectParams.config?.proactivity).toEqual({
      proactiveAudio: true,
    });
    expect(live.connectParams.config?.inputAudioTranscription).toEqual({});

    // Participant speaks: 960 stereo frames at 48 kHz (20 ms)
    speaking.emit("start", "u1");
    await new Promise((r) => setTimeout(r, 15));
    userStream.write(makeStereo48k(960, 4500));
    userStream.end();
    await new Promise((r) => setTimeout(r, 30));

    // Verified: external Whisper STT was NEVER called!
    expect(transcribeSpy).not.toHaveBeenCalled();

    // Verified: 16 kHz PCM chunk + audioStreamEnd sent directly to Gemini Live
    expect(live.session.sendRealtimeInput).toHaveBeenCalledWith({
      audio: expect.objectContaining({
        mimeType: "audio/pcm;rate=16000",
      }),
    });
    const sentBase64 = live.session.sendRealtimeInput.mock.calls[0][0].audio.data;
    expect(Buffer.from(sentBase64, "base64").length).toBe(320 * 2);
    expect(live.session.sendRealtimeInput).toHaveBeenCalledWith({
      audioStreamEnd: true,
    });

    // Simulate Gemini Live input transcription + multi-tool call + audio reply
    live.emitMessage({
      serverContent: {
        inputTranscription: { text: "put on something eerie for the library" },
      },
    });
    live.emitMessage({
      toolCall: {
        functionCalls: [
          { id: "call-1", name: "tabletop_search", args: { query: "library" } },
          { id: "call-2", name: "play_track", args: { id: "song_539" } },
          {
            id: "call-3",
            name: "reply",
            args: { text: "Now playing Spectral Library" },
          },
        ],
      },
    });
    await new Promise((r) => setTimeout(r, 30));

    expect(source.playTrack).toHaveBeenCalledWith("song_539");
    expect((await service.getState()).track?.id).toBe("song_539");
    expect(voiceHost.sentMessages).toContainEqual({
      channelId: "chan-tavern",
      content: "Now playing Spectral Library",
    });
    expect(live.session.sendToolResponse).toHaveBeenCalledWith({
      functionResponses: [
        expect.objectContaining({ id: "call-1", name: "tabletop_search" }),
        expect.objectContaining({ id: "call-2", name: "play_track" }),
        expect.objectContaining({ id: "call-3", name: "reply" }),
      ],
    });
    expect(
      events.some(
        (e) =>
          e.t === "transcript" &&
          e.speaker === "GM_u1" &&
          e.text === "put on something eerie for the library"
      )
    ).toBe(true);

    // Optional 24 kHz audio output chunk forwarded cleanly
    live.emitMessage({
      serverContent: {
        modelTurn: {
          parts: [
            {
              inlineData: {
                mimeType: "audio/pcm;rate=24000",
                data: Buffer.from([1, 2, 3, 4]).toString("base64"),
              },
            },
          ],
        },
        turnComplete: true,
      },
    });
    expect(outputAudio).toEqual([Buffer.from([1, 2, 3, 4])]);

    harness.abortAll();
    manager.destroy();
  });

  it("saves sessionResumptionUpdate handle and seamlessly reconnects on goAway", async () => {
    const source = mockSource();
    const service = new TabletopAudioService(() => source);
    const { connectLive, connections } = createFakeConnector();
    const manager = new HarnessManager({
      secrets: new SafeSecretStore({ env: { GEMINI_API_KEY: "gem-secret" } }),
    });
    await manager.updateConfig({ enabled: true });

    const session = new GeminiLiveSession({
      guildId: "g1",
      manager,
      service,
      sendTextMessage: async () => undefined,
      connectLive,
      reconnectBaseMs: 10,
    });

    await session.connect();
    expect(connections).toHaveLength(1);
    expect(connections[0].connectParams.config?.sessionResumption).toEqual({});

    // Server sends resumption token, then goAway before 10-min/15-min rotation
    connections[0].emitMessage({
      sessionResumptionUpdate: {
        resumable: true,
        newHandle: "resume-handle-abc123",
      },
    });
    expect(session.currentResumptionHandle).toBe("resume-handle-abc123");

    connections[0].emitMessage({
      goAway: { timeLeft: "30s" },
    });
    await new Promise((r) => setTimeout(r, 30));

    expect(connections).toHaveLength(2);
    expect(connections[0].session.close).toHaveBeenCalled();
    expect(connections[1].connectParams.config?.sessionResumption).toEqual({
      handle: "resume-handle-abc123",
    });

    session.close();
  });

  it("respects toolCallCancellation and skips sending cancelled tool responses", async () => {
    let releasePlay!: () => void;
    const source = mockSource({
      playTrack: vi.fn(
        () =>
          new Promise<{ id: string; name: string }>((resolve) => {
            releasePlay = () => resolve({ id: "song_538", name: "Wildwood Clan" });
          })
      ),
    });
    const service = new TabletopAudioService(() => source);
    const { connectLive, connections } = createFakeConnector();
    const manager = new HarnessManager({
      secrets: new SafeSecretStore({ env: { GEMINI_API_KEY: "gem-secret" } }),
    });
    await manager.updateConfig({ enabled: true });

    const session = new GeminiLiveSession({
      guildId: "g1",
      manager,
      service,
      sendTextMessage: async () => undefined,
      connectLive,
    });
    await session.connect();

    // Start slow tool call, then cancel it before it resolves (barge-in)
    connections[0].emitMessage({
      toolCall: {
        functionCalls: [
          { id: "cancel-me", name: "play_track", args: { id: "song_538" } },
        ],
      },
    });
    await new Promise((r) => setTimeout(r, 10));
    connections[0].emitMessage({
      toolCallCancellation: { ids: ["cancel-me"] },
    });
    releasePlay();
    await new Promise((r) => setTimeout(r, 20));

    expect(connections[0].session.sendToolResponse).not.toHaveBeenCalled();
    session.close();
  });
});
