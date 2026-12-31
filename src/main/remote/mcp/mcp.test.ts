import Fastify, { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { registerMcp, LivePlaybackGetter } from "./index";
import { registerTabletopAudio } from "../tabletopaudio";
import { playUrlRoute } from "../tabletopaudio/routes";
import { listen, mockSource, TRACKS } from "../tabletopaudio/testUtils";
import { TabletopAudioSource } from "../tabletopaudio/types";

let app: FastifyInstance | undefined;
let client: Client | undefined;

afterEach(async () => {
  await client?.close().catch((): void => undefined);
  client = undefined;
  await app?.close();
  app = undefined;
});

async function setupMcp(options?: {
  source?: TabletopAudioSource | null;
  authToken?: string;
  getLivePlayback?: LivePlaybackGetter;
}) {
  app = Fastify();
  const source =
    options && "source" in options
      ? options.source
      : mockSource({
          playUrl: vi.fn(async (url: string, title?: string) => ({
            id: "url:abc123",
            name: title || url,
            url,
          })),
        });
  const service = registerTabletopAudio({
    fastify: app,
    tabletopAudio: source,
    authToken: options?.authToken,
  });
  app.register(playUrlRoute(service), { prefix: "/v1/play/url" });
  registerMcp(app, service, options?.getLivePlayback);
  const port = await listen(app);
  const baseUrl = `http://127.0.0.1:${port}`;
  return { app, port, baseUrl, source };
}

async function connectClient(baseUrl: string, token?: string) {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: token
      ? { headers: { Authorization: `Bearer ${token}` } }
      : undefined,
  });
  const c = new Client({ name: "kenku-test-client", version: "1.0.0" });
  await c.connect(transport);
  client = c;
  return c;
}

function parseToolJson(result: any) {
  expect(result.isError).not.toBe(true);
  const first = result.content[0];
  expect(first.type).toBe("text");
  return JSON.parse(first.text);
}

describe("Streamable HTTP MCP server (/mcp)", () => {
  it("lists all 6 required tools", async () => {
    const { baseUrl } = await setupMcp();
    const c = await connectClient(baseUrl);
    const { tools } = await c.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "now_playing",
      "play_track",
      "play_url",
      "set_volume",
      "stop",
      "tabletop_search",
    ]);
  });

  it("searches, plays, sets volume, checks now_playing, and stops over MCP", async () => {
    const livePlayback = {
      playing: true,
      volume: 0.4,
      muted: false,
      shuffle: false,
      repeat: "off" as const,
      track: {
        id: "song_539",
        url: "https://sounds.tabletopaudio.com/539_Spectral_Library.mp3",
        title: "Spectral Library · Tabletop Audio",
        duration: 600,
        progress: 12,
      },
      playlist: { id: "tabletopaudio", title: "TabletopAudio" },
    };
    const { baseUrl } = await setupMcp({
      getLivePlayback: async () => livePlayback,
    });
    const c = await connectClient(baseUrl);

    const search = parseToolJson(
      await c.callTool({
        name: "tabletop_search",
        arguments: { query: "fantasy", limit: 5 },
      })
    );
    expect(search.total).toBe(2);
    expect(search.tracks.map((t: any) => t.id)).toEqual(["song_538", "song_539"]);

    const played = parseToolJson(
      await c.callTool({
        name: "play_track",
        arguments: { name: "Spectral Library" },
      })
    );
    expect(played.playing).toBe(true);
    expect(played.track.id).toBe("song_539");

    const vol = parseToolJson(
      await c.callTool({
        name: "set_volume",
        arguments: { volume: 0.4 },
      })
    );
    expect(vol).toEqual({ volume: 0.4 });

    const now = parseToolJson(
      await c.callTool({ name: "now_playing", arguments: {} })
    );
    expect(now.playing).toBe(true);
    expect(now.volume).toBe(0.4);
    expect(now.track.id).toBe("song_539");
    expect(now.player.track.duration).toBe(600);

    const stopped = parseToolJson(
      await c.callTool({ name: "stop", arguments: {} })
    );
    expect(stopped).toEqual({ playing: false, volume: 0.4, track: null });
  });

  it("shares state between REST and MCP (play_url via REST visible in MCP, switch via MCP visible in REST)", async () => {
    const { baseUrl } = await setupMcp();
    const c = await connectClient(baseUrl);

    // Play a URL via REST PUT /v1/play/url
    const restRes = await fetch(`${baseUrl}/v1/play/url`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: "https://example.com/rain.mp3",
        title: "Rain Ambience",
      }),
    });
    expect(restRes.status).toBe(200);

    // Observe it via MCP now_playing
    const now = parseToolJson(
      await c.callTool({ name: "now_playing", arguments: {} })
    );
    expect(now.playing).toBe(true);
    expect(now.track.name).toBe("Rain Ambience");

    // Switch track via MCP play_url
    const switched = parseToolJson(
      await c.callTool({
        name: "play_url",
        arguments: {
          url: "https://example.com/tavern.mp3",
          title: "Tavern Brawl",
        },
      })
    );
    expect(switched.playing).toBe(true);
    expect(switched.track.name).toBe("Tavern Brawl");

    // Observe switched state via REST GET /v1/tabletopaudio/state
    const stateRes = await fetch(`${baseUrl}/v1/tabletopaudio/state`);
    expect(stateRes.status).toBe(200);
    const state = await stateRes.json();
    expect(state.playing).toBe(true);
    expect(state.track.name).toBe("Tavern Brawl");
  });

  it("returns isError on unknown track", async () => {
    const { baseUrl } = await setupMcp();
    const c = await connectClient(baseUrl);

    const res: any = await c.callTool({
      name: "play_track",
      arguments: { name: "nonexistent track" },
    });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("404");
  });

  it("enforces KENKU_FM_REMOTE_TOKEN bearer auth on /mcp", async () => {
    const { baseUrl } = await setupMcp({ authToken: "secret-token" });

    // Without token: rejected with 401
    await expect(connectClient(baseUrl)).rejects.toThrow();

    // With token: succeeds
    const c = await connectClient(baseUrl, "secret-token");
    const { tools } = await c.listTools();
    expect(tools).toHaveLength(6);
  });

  it("returns 405 on GET /mcp and DELETE /mcp (stateless endpoint)", async () => {
    const { baseUrl } = await setupMcp();
    const getRes = await fetch(`${baseUrl}/mcp`, { method: "GET" });
    expect(getRes.status).toBe(405);
    const delRes = await fetch(`${baseUrl}/mcp`, { method: "DELETE" });
    expect(delRes.status).toBe(405);
  });
});
