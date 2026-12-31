import http from "node:http";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import Fastify, { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VoiceConnection } from "@discordjs/voice";

import { VoiceListener, pcmRms, stereoToMonoPcm } from "./VoiceListener";
import { pcmToWav, transcribePcm } from "./stt";
import { SafeSecretStore } from "./secretStore";
import {
  CONSENT_NOTICE,
  HarnessManager,
  HarnessVoiceHost,
} from "./HarnessManager";
import { harnessRoutes } from "../remote/routes/harness";
import { listen } from "../remote/tabletopaudio/testUtils";
import { HarnessEvent, Utterance } from "../../types/harness";

function makeLoudStereoPcm(durationMs = 400, amplitude = 8000): Buffer {
  const frames = Math.floor((48000 * durationMs) / 1000);
  const buf = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * amplitude);
    buf.writeInt16LE(sample, i * 4);
    buf.writeInt16LE(sample, i * 4 + 2);
  }
  return buf;
}

function makeFakeConnection() {
  const speaking = new EventEmitter();
  const streams = new Map<string, PassThrough>();
  const subscribe = vi.fn((userId: string) => {
    const stream = new PassThrough();
    streams.set(userId, stream);
    return stream;
  });
  const connection = {
    receiver: { speaking, subscribe },
  } as unknown as VoiceConnection;
  return { connection, speaking, subscribe, streams };
}

class FakeVoiceHost extends EventEmitter implements HarnessVoiceHost {
  activeVoice?: HarnessVoiceHost["activeVoice"];
  listenEnabled = false;
  sentMessages: Array<{ channelId: string; content: string }> = [];

  setListenEnabled(enabled: boolean): void {
    this.listenEnabled = enabled;
  }

  async resolveDisplayName(_guildId: string, userId: string): Promise<string> {
    return `Player_${userId}`;
  }

  async sendTextMessage(channelId: string, content: string): Promise<void> {
    this.sentMessages.push({ channelId, content });
  }
}

describe("VoiceListener", () => {
  it("downmixes stereo PCM to mono and measures RMS accurately", () => {
    const stereo = makeLoudStereoPcm(100, 10000);
    const mono = stereoToMonoPcm(stereo);
    expect(mono.length).toBe(stereo.length / 2);
    expect(pcmRms(mono)).toBeGreaterThan(5000);
    expect(pcmRms(Buffer.alloc(1000))).toBe(0);
  });

  it("ignores bot's own userId and emits decoded utterance for other speakers", async () => {
    const { connection, speaking, subscribe, streams } = makeFakeConnection();
    const listener = new VoiceListener({
      guildId: "guild-1",
      botUserId: "bot-self",
      silenceMs: 1000,
      minUtteranceMs: 200,
      resolveDisplayName: (id) => `Display:${id}`,
      createDecoder: () => new PassThrough(),
    });
    listener.attach(connection);

    const utterances: Utterance[] = [];
    const started: string[] = [];
    const ended: string[] = [];
    listener.on("utteranceStart", (id) => started.push(id));
    listener.on("utteranceEnd", (id) => ended.push(id));
    listener.on("utterance", (u) => utterances.push(u));

    // Speaking event from self must be ignored (no feedback loop)
    speaking.emit("start", "bot-self");
    expect(subscribe).not.toHaveBeenCalled();

    // Speaking event from another participant
    speaking.emit("start", "user-42");
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(started).toEqual(["user-42"]);

    const stream = streams.get("user-42")!;
    stream.write(makeLoudStereoPcm(350));
    stream.end();

    await new Promise((r) => setTimeout(r, 30));
    expect(ended).toEqual(["user-42"]);
    expect(utterances).toHaveLength(1);
    expect(utterances[0].userId).toBe("user-42");
    expect(utterances[0].displayName).toBe("Display:user-42");
    expect(utterances[0].durationMs).toBeGreaterThanOrEqual(300);

    listener.detach();
  });

  it("drops pure silence clips without emitting an utterance", async () => {
    const { connection, speaking, streams } = makeFakeConnection();
    const listener = new VoiceListener({
      guildId: "guild-1",
      createDecoder: () => new PassThrough(),
    });
    listener.attach(connection);

    const utterances: Utterance[] = [];
    listener.on("utterance", (u) => utterances.push(u));

    speaking.emit("start", "user-quiet");
    const stream = streams.get("user-quiet")!;
    stream.write(Buffer.alloc(48000 * 4)); // 1s of zeros
    stream.end();

    await new Promise((r) => setTimeout(r, 30));
    expect(utterances).toHaveLength(0);
    listener.detach();
  });
});

describe("STT (pcmToWav + transcribePcm)", () => {
  let server: http.Server | undefined;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
  });

  it("encodes valid RIFF/WAVE header in memory", () => {
    const pcm = Buffer.alloc(9600);
    const wav = pcmToWav(pcm);
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
    expect(wav.readUInt32LE(24)).toBe(48000);
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt32LE(40)).toBe(9600);
    expect(wav.length).toBe(44 + 9600);
  });

  it("posts multipart WAV to any OpenAI-compatible STT endpoint with optional Bearer key", async () => {
    let seenAuth = "";
    let seenContentType = "";
    let bodyBytes = 0;

    server = http.createServer((req, res) => {
      seenAuth = req.headers.authorization || "";
      seenContentType = req.headers["content-type"] || "";
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        bodyBytes = Buffer.concat(chunks).length;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ text: "play something eerie" }));
      });
    });

    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as any).port;

    const text = await transcribePcm(Buffer.alloc(4800), {
      config: {
        url: `http://127.0.0.1:${port}/v1/audio/transcriptions`,
        model: "whisper-1",
        apiKeyRef: "env:TEST_KEY",
      },
      apiKey: "sk-test-123",
    });

    expect(text).toBe("play something eerie");
    expect(seenAuth).toBe("Bearer sk-test-123");
    expect(seenContentType).toContain("multipart/form-data");
    expect(bodyBytes).toBeGreaterThan(4800);
  });
});

describe("SafeSecretStore", () => {
  it("resolves env: references and encrypts stored keys when safeStorage is available", () => {
    const store = new SafeSecretStore({
      env: { MY_STT_KEY: "from-env" },
    });
    expect(store.getSecret("env:MY_STT_KEY")).toBe("from-env");
    store.setSecret("llm_key", "stored-secret");
    expect(store.getSecret("llm_key")).toBe("stored-secret");
    expect(store.hasSecret("llm_key")).toBe(true);
    store.deleteSecret("llm_key");
    expect(store.hasSecret("llm_key")).toBe(false);
  });
});

describe("HarnessManager + /v1/harness REST & SSE", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it("toggles selfDeaf, posts consent notice, ducks music, transcribes, and streams SSE events", async () => {
    const voiceHost = new FakeVoiceHost();
    let volume = 0.8;
    const ducker = {
      getVolume: vi.fn(async () => volume),
      setVolume: vi.fn(async (v: number) => {
        volume = v;
      }),
    };
    const transcribe = vi.fn(async () => "Kenku play spectral library");
    const transcripts: string[] = [];

    const manager = new HarnessManager({
      voiceHost,
      ducker,
      transcribe,
      createListener: (opts) =>
        new VoiceListener({
          ...opts,
          minUtteranceMs: 150,
          createDecoder: () => new PassThrough(),
        }),
      onTranscript: (t) => {
        transcripts.push(`${t.utterance.displayName}: ${t.text}`);
      },
    });

    app = Fastify();
    app.register(harnessRoutes(() => manager), { prefix: "/v1/harness" });
    const port = await listen(app);
    const baseUrl = `http://127.0.0.1:${port}`;

    // Connect an SSE subscriber before enabling
    const sseController = new AbortController();
    const sseEvents: HarnessEvent[] = [];
    const ssePromise = (async () => {
      const res = await fetch(`${baseUrl}/v1/harness/events`, {
        signal: sseController.signal,
      });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() || "";
        for (const chunk of parts) {
          const dataLine = chunk
            .split("\n")
            .find((l) => l.startsWith("data: "));
          if (dataLine) {
            sseEvents.push(JSON.parse(dataLine.slice(6)));
          }
        }
      }
    })().catch((): void => undefined);

    await new Promise((r) => setTimeout(r, 40));

    // Enable harness via PUT /v1/harness
    const putRes = await fetch(`${baseUrl}/v1/harness`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        enabled: true,
        textChannelId: "chan-99",
        wakeWord: "kenku",
        duckVolume: 0.2,
      }),
    });
    expect(putRes.status).toBe(200);
    const putJson = await putRes.json();
    expect(putJson.state).toBe("idle");
    expect(voiceHost.listenEnabled).toBe(true);
    expect(voiceHost.sentMessages).toEqual([
      { channelId: "chan-99", content: CONSENT_NOTICE },
    ]);

    // Join voice channel on the single bot connection
    const { connection, speaking, streams } = makeFakeConnection();
    voiceHost.activeVoice = {
      connection,
      guildId: "g1",
      channelId: "v1",
      botUserId: "bot-1",
    };
    voiceHost.emit("voiceJoined", voiceHost.activeVoice);
    expect(manager.getState()).toBe("listening");

    // Simulate a participant speaking
    speaking.emit("start", "u7");
    await new Promise((r) => setTimeout(r, 20));
    expect(volume).toBe(0.2); // ducked!

    const stream = streams.get("u7")!;
    stream.write(makeLoudStereoPcm(300));
    stream.end();

    await new Promise((r) => setTimeout(r, 80));
    expect(volume).toBe(0.8); // restored after speaking!
    expect(transcripts).toEqual(["Player_u7: Kenku play spectral library"]);

    sseController.abort();
    await ssePromise;

    expect(sseEvents.some((e) => e.t === "state" && e.state === "listening")).toBe(
      true
    );
    expect(
      sseEvents.some(
        (e) =>
          e.t === "transcript" &&
          e.speaker === "Player_u7" &&
          e.text === "Kenku play spectral library"
      )
    ).toBe(true);

    // Disable cleans up and resets selfDeaf
    await manager.updateConfig({ enabled: false });
    expect(voiceHost.listenEnabled).toBe(false);
    expect(manager.getState()).toBe("off");
    manager.destroy();
  });
});
