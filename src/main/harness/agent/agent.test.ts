import http from "node:http";
import { WebSocketServer } from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxToolCall,
} from "@mariozechner/pi-ai";
import type { StreamFn } from "@mariozechner/pi-agent-core";

import { HarnessManager } from "../HarnessManager";
import { SafeSecretStore } from "../secretStore";
import { TabletopAudioService } from "../../remote/tabletopaudio/service";
import { mockSource } from "../../remote/tabletopaudio/testUtils";
import { createGeminiLiveStreamFn } from "./geminiLive";
import { loadPiAi } from "./piLoader";
import { resolveLlmProvider } from "./providers";
import { VoiceAgentHarness } from "./VoiceAgentHarness";
import { HarnessEvent, Transcript } from "../../../types/harness";

function makeTranscript(text: string, speaker = "Gavin", guildId = "guild-1"): Transcript {
  return {
    utterance: {
      guildId,
      userId: "user-1",
      displayName: speaker,
      startedAt: Date.now(),
      durationMs: 1200,
    },
    text,
  };
}

function makeScriptedStreamFn(
  steps: Array<() => ReturnType<typeof fauxAssistantMessage>>
): StreamFn {
  let idx = 0;
  return (_model, _context, _options) => {
    const stream = createAssistantMessageEventStream();
    const factory = steps[Math.min(idx++, steps.length - 1)];
    const msg = factory();
    queueMicrotask(() => {
      stream.push({ type: "start", partial: msg });
      stream.push({
        type: "done",
        reason: msg.stopReason === "toolUse" ? "toolUse" : "stop",
        message: msg,
      });
      stream.end();
    });
    return stream;
  };
}

describe("VoiceAgentHarness (pi-agent-core)", () => {
  it("runs tabletop_search -> play_track -> reply (terminate:true) on spoken scene request", async () => {
    const source = mockSource();
    const service = new TabletopAudioService(() => source);
    const sentReplies: Array<{ channelId: string; content: string }> = [];
    const events: HarnessEvent[] = [];

    const manager = new HarnessManager({
      secrets: new SafeSecretStore(),
    });
    manager.subscribe((e) => events.push(e));
    await manager.updateConfig({
      enabled: true,
      textChannelId: "chan-1",
      llm: { provider: "openai-compatible", model: "gpt-4o-mini" },
    });

    const scripted = makeScriptedStreamFn([
      () =>
        fauxAssistantMessage(
          [fauxToolCall("tabletop_search", { query: "horror", limit: 5 })],
          { stopReason: "toolUse" }
        ),
      () =>
        fauxAssistantMessage(
          [fauxToolCall("play_track", { id: "song_539" })],
          { stopReason: "toolUse" }
        ),
      () =>
        fauxAssistantMessage(
          [fauxToolCall("reply", { text: "Now playing Spectral Library" })],
          { stopReason: "toolUse" }
        ),
      // Should NOT be called because reply sets terminate: true
      () => fauxAssistantMessage("unexpected extra turn"),
    ]);

    const harness = new VoiceAgentHarness({
      manager,
      service,
      sendTextMessage: async (channelId, content) => {
        sentReplies.push({ channelId, content });
      },
      resolveProvider: async (cfg) => ({
        ...(await resolveLlmProvider(cfg)),
        streamFn: scripted,
      }),
    });

    await harness.hear(makeTranscript("Hey DJ, put on something eerie"));

    expect(source.listTracks).toHaveBeenCalled();
    expect(source.playTrack).toHaveBeenCalledWith("song_539");
    expect((await service.getState()).track?.id).toBe("song_539");
    expect(sentReplies).toEqual([
      { channelId: "chan-1", content: "Now playing Spectral Library" },
    ]);
    expect(events.filter((e) => e.t === "tool")).toEqual([
      {
        t: "tool",
        name: "tabletop_search",
        args: { query: "horror", limit: 5 },
        ok: true,
      },
      { t: "tool", name: "play_track", args: { id: "song_539" }, ok: true },
      {
        t: "tool",
        name: "reply",
        args: { text: "Now playing Spectral Library" },
        ok: true,
      },
    ]);

    harness.abortAll();
  });

  it("stays silent by default when casual table chatter needs no tool calls", async () => {
    const source = mockSource();
    const service = new TabletopAudioService(() => source);
    const sendTextMessage = vi.fn(async () => undefined);
    const manager = new HarnessManager({ secrets: new SafeSecretStore() });
    await manager.updateConfig({
      enabled: true,
      textChannelId: "chan-1",
      llm: { provider: "openai-compatible", model: "gpt-4o-mini" },
    });

    const harness = new VoiceAgentHarness({
      manager,
      service,
      sendTextMessage,
      resolveProvider: async (cfg) => ({
        ...(await resolveLlmProvider(cfg)),
        streamFn: makeScriptedStreamFn([() => fauxAssistantMessage("")]),
      }),
    });

    await harness.hear(makeTranscript("I roll a 14 for perception"));
    expect(source.playTrack).not.toHaveBeenCalled();
    expect(sendTextMessage).not.toHaveBeenCalled();

    harness.abortAll();
  });

  it("queues concurrent utterances via agent.followUp while busy", async () => {
    const source = mockSource();
    const service = new TabletopAudioService(() => source);
    const manager = new HarnessManager({ secrets: new SafeSecretStore() });
    await manager.updateConfig({
      enabled: true,
      textChannelId: "chan-1",
      llm: { provider: "openai-compatible", model: "gpt-4o-mini" },
    });

    let releaseFirst!: () => void;
    let callCount = 0;
    const delayedStream: StreamFn = () => {
      const stream = createAssistantMessageEventStream();
      const n = ++callCount;
      const run = async () => {
        if (n === 1) {
          await new Promise<void>((r) => {
            releaseFirst = r;
          });
        }
        const msg =
          n === 1
            ? fauxAssistantMessage(
                [fauxToolCall("set_volume", { volume: 0.5 })],
                { stopReason: "toolUse" }
              )
            : n === 2
            ? fauxAssistantMessage("done first")
            : n === 3
            ? fauxAssistantMessage([fauxToolCall("stop", {})], {
                stopReason: "toolUse",
              })
            : fauxAssistantMessage("done second");
        stream.push({ type: "start", partial: msg });
        stream.push({
          type: "done",
          reason: msg.stopReason === "toolUse" ? "toolUse" : "stop",
          message: msg,
        });
        stream.end();
      };
      run();
      return stream;
    };

    const harness = new VoiceAgentHarness({
      manager,
      service,
      sendTextMessage: async () => undefined,
      resolveProvider: async (cfg) => ({
        ...(await resolveLlmProvider(cfg)),
        streamFn: delayedStream,
      }),
    });

    const firstPromise = harness.hear(makeTranscript("turn volume to half"));
    await new Promise((r) => setTimeout(r, 40));
    // Second utterance arrives while first turn is still streaming
    await harness.hear(makeTranscript("actually stop the music"));
    releaseFirst();
    await firstPromise;

    expect(source.setVolume).toHaveBeenCalledWith(0.5);
    expect(source.stop).toHaveBeenCalledTimes(1);
    harness.abortAll();
  });
});

describe("Pluggable providers (Gemini Live text-mode & local Ollama)", () => {
  let wss: WebSocketServer | undefined;
  let httpServer: http.Server | undefined;

  afterEach(async () => {
    if (wss) {
      await new Promise<void>((resolve) => wss!.close(() => resolve()));
      wss = undefined;
    }
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
      httpServer = undefined;
    }
  });

  it("executes function calling through the Gemini Live WebSocket provider (text mode)", async () => {
    wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((resolve) => wss!.once("listening", resolve));
    const port = (wss.address() as any).port;
    let turn = 0;

    wss.on("connection", (ws) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.setup) {
          ws.send(JSON.stringify({ setupComplete: {} }));
        } else if (msg.clientContent) {
          turn++;
          if (turn === 1) {
            ws.send(
              JSON.stringify({
                toolCall: {
                  functionCalls: [
                    {
                      id: "fc-1",
                      name: "play_track",
                      args: { id: "song_538" },
                    },
                  ],
                },
              })
            );
          } else {
            ws.send(
              JSON.stringify({
                serverContent: {
                  modelTurn: { parts: [{ text: "Playing Wildwood Clan." }] },
                  turnComplete: true,
                },
              })
            );
          }
        }
      });
    });

    const source = mockSource();
    const service = new TabletopAudioService(() => source);
    const manager = new HarnessManager({
      secrets: new SafeSecretStore({ env: { GEMINI_KEY: "test-key" } }),
    });
    await manager.updateConfig({
      enabled: true,
      textChannelId: "chan-1",
      llm: {
        provider: "gemini-live",
        model: "gemini-live-1",
        baseUrl: `ws://127.0.0.1:${port}`,
        apiKeyRef: "env:GEMINI_KEY",
        geminiLive: { audioMode: "text" },
      },
    });

    const piAi = await loadPiAi();
    const harness = new VoiceAgentHarness({
      manager,
      service,
      sendTextMessage: async () => undefined,
      resolveProvider: async (cfg) => ({
        model: (await resolveLlmProvider(cfg)).model,
        streamFn: createGeminiLiveStreamFn(piAi, {
          wsBaseUrl: `ws://127.0.0.1:${port}`,
        }),
      }),
    });

    await harness.hear(makeTranscript("play wildwood clan"));
    expect(source.playTrack).toHaveBeenCalledWith("song_538");
    expect((await service.getState()).track?.id).toBe("song_538");
    harness.abortAll();
  });

  it("works with local Ollama OpenAI-compatible provider with zero API key", async () => {
    httpServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const chunk1 = {
          id: "chatcmpl-local",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: "llama3.1",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_local_1",
                    type: "function",
                    function: {
                      name: "set_volume",
                      arguments: '{"volume":0.3}',
                    },
                  },
                ],
              },
              finish_reason: null as string | null,
            },
          ],
        };
        const chunk2 = {
          id: "chatcmpl-local",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: "llama3.1",
          choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        };
        const doneChunk = {
          id: "chatcmpl-local-2",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: "llama3.1",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "Volume lowered." },
              finish_reason: "stop",
            },
          ],
        };
        const bodyStr = Buffer.concat(chunks).toString();
        const isFollowUp = bodyStr.includes('"role":"tool"');
        if (!isFollowUp) {
          res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
          res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
        } else {
          res.write(`data: ${JSON.stringify(doneChunk)}\n\n`);
        }
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });

    await new Promise<void>((resolve) =>
      httpServer!.listen(0, "127.0.0.1", resolve)
    );
    const port = (httpServer.address() as any).port;

    const source = mockSource();
    const service = new TabletopAudioService(() => source);
    const manager = new HarnessManager({ secrets: new SafeSecretStore() });
    await manager.updateConfig({
      enabled: true,
      llm: {
        provider: "ollama-local",
        model: "llama3.1",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKeyRef: "",
      },
    });

    const harness = new VoiceAgentHarness({
      manager,
      service,
      sendTextMessage: async () => undefined,
    });

    await harness.hear(makeTranscript("lower the music volume to 30 percent"));
    expect(source.setVolume).toHaveBeenCalledWith(0.3);
    harness.abortAll();
  });
});
