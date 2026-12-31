/**
 * Contract test: the MCP tools against the app's REAL remote routes
 * (src/main/remote/tabletopaudio, served by Fastify) with only the audio
 * source mocked. Catches drift between this wrapper and the HTTP API.
 * Skipped when the repo root's dependencies are not installed (run `yarn
 * install --ignore-scripts` at the repo root to enable).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { KenkuClient } from "../src/client.js";
import { createServer } from "../src/server.js";

const rootModules = fileURLToPath(new URL("../../node_modules/fastify", import.meta.url));
const available = existsSync(rootModules);

const TRACKS = [
  { id: "song_1", name: "The Inner Core", tags: ["scifi"] },
  { id: "song_538", name: "Wildwood Clan", tags: ["fantasy", "forest"] },
  { id: "song_539", name: "Spectral Library", tags: ["fantasy", "horror"] },
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const parse = (r: Any) => JSON.parse(r.content[0].text);

describe.skipIf(!available)("MCP tools against the real remote API", () => {
  let app: Any;
  let client: Client;
  const volumes: number[] = [];

  beforeAll(async () => {
    const { default: Fastify } = await import("fastify");
    const { registerTabletopAudio } = await import("../../src/main/remote/tabletopaudio/index.js");
    const source = {
      listTracks: async () => TRACKS,
      playTrack: async (q: string) => {
        const hit = TRACKS.find((t) => [t.id, t.name].some((v) => v.toLowerCase() === q.toLowerCase()));
        if (!hit) throw Object.assign(new Error(`Track not found: ${q}`), { code: "TRACK_NOT_FOUND" });
        return hit;
      },
      stop: async () => undefined,
      setVolume: async (v: number) => void volumes.push(v),
    };
    app = Fastify();
    registerTabletopAudio({ fastify: app, tabletopAudio: source });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(new KenkuClient({ baseUrl: url })).connect(b);
    client = new Client({ name: "contract", version: "0" });
    await client.connect(a);
  });

  afterAll(async () => {
    await client?.close();
    await app?.close();
  });

  it("list_tracks (with and without query/limit)", async () => {
    expect(parse(await client.callTool({ name: "list_tracks", arguments: {} })).total).toBe(3);
    const r = parse(await client.callTool({ name: "list_tracks", arguments: { query: "horror" } }));
    expect(r.tracks.map((t: Any) => t.id)).toEqual(["song_539"]);
    const l = parse(await client.callTool({ name: "list_tracks", arguments: { limit: 1 } }));
    expect(l.tracks).toHaveLength(1);
    expect(l.total).toBe(3);
  });

  it("play_track by id and by name, then get_status", async () => {
    let s = parse(await client.callTool({ name: "play_track", arguments: { id: "song_538" } }));
    expect(s).toMatchObject({ playing: true, track: { id: "song_538" } });
    s = parse(await client.callTool({ name: "play_track", arguments: { name: "spectral library" } }));
    expect(s.track.id).toBe("song_539");
    expect(parse(await client.callTool({ name: "get_status", arguments: {} })).track.id).toBe("song_539");
  });

  it("set_volume reaches the source", async () => {
    expect(parse(await client.callTool({ name: "set_volume", arguments: { volume: 0.4 } }))).toEqual({
      volume: 0.4,
    });
    expect(volumes).toEqual([0.4]);
  });

  it("stop", async () => {
    const s = parse(await client.callTool({ name: "stop", arguments: {} }));
    expect(s).toMatchObject({ playing: false, track: null });
  });

  it("unknown track -> tool error with the API's 404 message", async () => {
    const r: Any = await client.callTool({ name: "play_track", arguments: { name: "nope" } });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("404");
  });

  it("play_track with neither id nor name -> tool error (API 400)", async () => {
    const r: Any = await client.callTool({ name: "play_track", arguments: {} });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("400");
  });
});
