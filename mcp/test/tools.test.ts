import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { KenkuClient } from "../src/client.js";
import { createServer } from "../src/server.js";
import { startStub } from "./stub.js";

const track = { id: "song_538", name: "Wildwood Clan" };
const state = { playing: true, volume: 0.5, track };

type Stub = Awaited<ReturnType<typeof startStub>>;
type Reply = { status?: number; body: unknown };

let stub: Stub;
let client: Client;
let respond: () => Reply;

async function connect(token?: string) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(new KenkuClient({ baseUrl: stub.url, token })).connect(b);
  client = new Client({ name: "test", version: "0" });
  await client.connect(a);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const text = (r: any) => r.content[0].text as string;

beforeEach(async () => {
  respond = () => ({ body: state });
  stub = await startStub(() => respond());
  await connect();
});

afterEach(async () => {
  await client.close();
  await stub.close();
});

describe("tools", () => {
  it("lists the five tools, each parameter documented", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_status",
      "list_tracks",
      "play_track",
      "set_volume",
      "stop",
    ]);
    for (const t of tools) {
      expect(t.description).toBeTruthy();
      for (const p of Object.values((t.inputSchema.properties ?? {}) as Record<string, { description?: string }>)) {
        expect(p.description).toBeTruthy();
      }
    }
  });

  it("list_tracks without args GETs /tracks", async () => {
    respond = () => ({ body: { tracks: [track], total: 1 } });
    const r = await client.callTool({ name: "list_tracks", arguments: {} });
    expect(stub.calls[0]).toMatchObject({ method: "GET", url: "/v1/tabletopaudio/tracks" });
    expect(JSON.parse(text(r))).toEqual({ tracks: [track], total: 1 });
    expect(r.isError).toBeFalsy();
  });

  it("list_tracks passes query and limit", async () => {
    respond = () => ({ body: { tracks: [], total: 0 } });
    await client.callTool({ name: "list_tracks", arguments: { query: "eerie forest", limit: 3 } });
    expect(stub.calls[0].url).toBe("/v1/tabletopaudio/tracks?q=eerie+forest&limit=3");
  });

  it("play_track by id", async () => {
    const r = await client.callTool({ name: "play_track", arguments: { id: "song_538" } });
    expect(stub.calls[0]).toMatchObject({
      method: "POST",
      url: "/v1/tabletopaudio/play",
      body: { id: "song_538" },
    });
    expect(JSON.parse(text(r))).toEqual(state);
  });

  it("play_track by name", async () => {
    await client.callTool({ name: "play_track", arguments: { name: "Wildwood Clan" } });
    expect(stub.calls[0].body).toEqual({ name: "Wildwood Clan" });
  });

  it("stop POSTs /stop", async () => {
    respond = () => ({ body: { playing: false, volume: 0.5, track: null } });
    const r = await client.callTool({ name: "stop", arguments: {} });
    expect(stub.calls[0]).toMatchObject({ method: "POST", url: "/v1/tabletopaudio/stop" });
    expect(JSON.parse(text(r)).playing).toBe(false);
  });

  it("set_volume PUTs the volume", async () => {
    respond = () => ({ body: { volume: 0.4 } });
    const r = await client.callTool({ name: "set_volume", arguments: { volume: 0.4 } });
    expect(stub.calls[0]).toMatchObject({
      method: "PUT",
      url: "/v1/tabletopaudio/volume",
      body: { volume: 0.4 },
    });
    expect(JSON.parse(text(r))).toEqual({ volume: 0.4 });
  });

  it("set_volume rejects out-of-range input before any HTTP call", async () => {
    // The SDK reports schema violations as an isError result or a thrown McpError.
    const r = await client
      .callTool({ name: "set_volume", arguments: { volume: 3 } })
      .catch((e: unknown) => e);
    expect((r as { isError?: boolean }).isError === true || r instanceof Error).toBe(true);
    expect(stub.calls).toHaveLength(0);
  });

  it("get_status GETs /state", async () => {
    const r = await client.callTool({ name: "get_status", arguments: {} });
    expect(stub.calls[0]).toMatchObject({ method: "GET", url: "/v1/tabletopaudio/state" });
    expect(JSON.parse(text(r))).toEqual(state);
  });
});

describe("errors", () => {
  it.each([
    [404, "Not Found", "Unknown track: nope"],
    [400, "Bad Request", "Provide id or name"],
    [502, "Bad Gateway", "source failed"],
    [503, "Service Unavailable", "no TabletopAudio source"],
  ])("API %i becomes an MCP tool error carrying the API message", async (status, error, message) => {
    respond = () => ({ status, body: { statusCode: status, error, message } });
    const r = await client.callTool({ name: "play_track", arguments: { name: "nope" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain(String(status));
    expect(text(r)).toContain(message);
  });

  it("unreachable app becomes a tool error", async () => {
    await stub.close();
    const r = await client.callTool({ name: "get_status", arguments: {} });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/Cannot reach Kenku FM/);
    stub = await startStub(() => ({ body: {} })); // so afterEach can close
  });
});

describe("auth", () => {
  it("sends the bearer token when configured", async () => {
    await client.close();
    await connect("s3cret");
    await client.callTool({ name: "get_status", arguments: {} });
    expect(stub.calls[0].headers.authorization).toBe("Bearer s3cret");
  });

  it("sends no Authorization header without a token", async () => {
    await client.callTool({ name: "get_status", arguments: {} });
    expect(stub.calls[0].headers.authorization).toBeUndefined();
  });

  it("surfaces 401 as a tool error", async () => {
    respond = () => ({
      status: 401,
      body: { statusCode: 401, error: "Unauthorized", message: "Missing or invalid bearer token" },
    });
    const r = await client.callTool({ name: "get_status", arguments: {} });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("401");
  });
});
