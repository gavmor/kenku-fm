import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildApp, connect, listen, mockSource, TRACKS } from "./testUtils";

let app: FastifyInstance;
afterEach(async () => {
  await app?.close();
});

const WS = (port: number, q = "") => `ws://127.0.0.1:${port}/v1/tabletopaudio/ws${q}`;

async function open(opts: Parameters<typeof buildApp>[0] = { tabletopAudio: mockSource() }) {
  const built = await buildApp(opts);
  app = built.app;
  const port = await listen(app);
  return { port, host: built.host };
}

describe("WebSocket /v1/tabletopaudio/ws", () => {
  it("greets a new connection with the current state", async () => {
    const { port } = await open();
    const c = await connect(WS(port));
    expect(await c.next()).toEqual({
      type: "state",
      state: { playing: false, volume: 1, track: null },
    });
    c.ws.close();
  });

  it("list_tracks with query, limit and requestId echo", async () => {
    const { port } = await open();
    const c = await connect(WS(port));
    await c.next(); // greeting
    c.send({ type: "list_tracks", query: "fantasy", requestId: 7 });
    expect(await c.next()).toEqual({
      type: "tracks",
      tracks: [TRACKS[1], TRACKS[2]],
      total: 2,
      requestId: 7,
    });
    c.send({ type: "list_tracks", limit: 1 });
    const r = await c.next();
    expect(r.tracks).toHaveLength(1);
    expect(r.total).toBe(3);
    c.ws.close();
  });

  it("play replies with state and broadcasts to every client", async () => {
    const source = mockSource();
    const { port } = await open({ tabletopAudio: source });
    const a = await connect(WS(port));
    const b = await connect(WS(port));
    await a.next();
    await b.next();

    a.send({ type: "play", name: "Wildwood Clan", requestId: "r1" });
    const frames = [await a.next(), await a.next()];
    // reply (with requestId) and broadcast (without) both reach the caller
    const reply = frames.find((f) => f.requestId === "r1");
    expect(reply).toMatchObject({ type: "state", state: { playing: true, track: { id: "song_538" } } });
    expect(frames.some((f) => f.requestId === undefined && f.state.playing)).toBe(true);
    expect(source.playTrack).toHaveBeenCalledWith("Wildwood Clan");

    // the other client only gets the broadcast
    expect(await b.next()).toMatchObject({ type: "state", state: { playing: true, track: { name: "Wildwood Clan" } } });
    a.ws.close();
    b.ws.close();
  });

  it("play unknown track → error frame 404", async () => {
    const { port } = await open();
    const c = await connect(WS(port));
    await c.next();
    c.send({ type: "play", id: "nope", requestId: 1 });
    expect(await c.next()).toEqual({
      type: "error",
      statusCode: 404,
      error: "Not Found",
      message: "Track not found: nope",
      requestId: 1,
    });
    c.ws.close();
  });

  it("play without id/name → 400", async () => {
    const { port } = await open();
    const c = await connect(WS(port));
    await c.next();
    c.send({ type: "play" });
    expect(await c.next()).toMatchObject({ type: "error", statusCode: 400 });
    c.ws.close();
  });

  it("stop broadcasts the idle state", async () => {
    const { port } = await open();
    const c = await connect(WS(port));
    await c.next();
    c.send({ type: "play", id: "song_1" });
    await c.next();
    await c.next();
    c.send({ type: "stop", requestId: 2 });
    const frames = [await c.next(), await c.next()];
    expect(frames.every((f) => f.type === "state" && f.state.playing === false)).toBe(true);
    c.ws.close();
  });

  it("get_volume / set_volume with validation", async () => {
    const source = mockSource();
    const { port } = await open({ tabletopAudio: source });
    const c = await connect(WS(port));
    await c.next();

    c.send({ type: "get_volume" });
    expect(await c.next()).toEqual({ type: "volume", volume: 1 });

    c.send({ type: "set_volume", volume: 0.3, requestId: "v" });
    const frames = [await c.next(), await c.next()]; // broadcast + reply
    expect(frames).toContainEqual({ type: "volume", volume: 0.3, requestId: "v" });
    expect(source.setVolume).toHaveBeenCalledWith(0.3);

    for (const bad of [2, -1, "x", null, undefined]) {
      c.send({ type: "set_volume", volume: bad });
      expect(await c.next()).toMatchObject({ type: "error", statusCode: 400 });
    }
    expect(source.setVolume).toHaveBeenCalledTimes(1);
    c.ws.close();
  });

  it("get_state reports now-playing", async () => {
    const { port } = await open();
    const c = await connect(WS(port));
    await c.next();
    c.send({ type: "play", id: "song_539" });
    await c.next();
    await c.next();
    c.send({ type: "get_state" });
    expect(await c.next()).toMatchObject({ type: "state", state: { playing: true, track: { id: "song_539" } } });
    c.ws.close();
  });

  it("broadcasts changes made over HTTP", async () => {
    const { port } = await open();
    const c = await connect(WS(port));
    await c.next();
    const res = await fetch(`http://127.0.0.1:${port}/v1/tabletopaudio/play`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "song_1" }),
    });
    expect(res.status).toBe(200);
    expect(await c.next()).toMatchObject({ type: "state", state: { playing: true, track: { id: "song_1" } } });
    c.ws.close();
  });

  it("forwards pushes from a source that supports onStateChange", async () => {
    let push: (s: any) => void = () => undefined;
    const source = mockSource({
      onStateChange: (cb) => {
        push = cb;
        return () => undefined;
      },
    });
    const { port } = await open({ tabletopAudio: source });
    const c = await connect(WS(port));
    await c.next(); // greeting also binds the source
    push({ playing: true, volume: 0.5, track: TRACKS[0] });
    expect(await c.next()).toEqual({
      type: "state",
      state: { playing: true, volume: 0.5, track: TRACKS[0] },
    });
    c.ws.close();
  });

  it("rejects malformed JSON and unknown message types", async () => {
    const { port } = await open();
    const c = await connect(WS(port));
    await c.next();
    c.ws.send("not json");
    expect(await c.next()).toMatchObject({ type: "error", statusCode: 400 });
    c.send({ type: "dance" });
    expect(await c.next()).toMatchObject({ type: "error", statusCode: 400, message: "Unknown message type: dance" });
    c.ws.close();
  });

  it("errors with 503 per message when no source is attached", async () => {
    const { port } = await open({});
    const c = await connect(WS(port)); // no greeting: state unavailable
    c.send({ type: "stop", requestId: 1 });
    expect(await c.next()).toMatchObject({ type: "error", statusCode: 503, requestId: 1 });
    c.ws.close();
  });

  it("refuses upgrades on other paths", async () => {
    const { port } = await open();
    await expect(connect(`ws://127.0.0.1:${port}/other`)).rejects.toBeDefined();
  });

  describe("auth", () => {
    it("rejects without a token, accepts a header or ?token=", async () => {
      const { port } = await open({ tabletopAudio: mockSource(), authToken: "tok" });
      await expect(connect(WS(port))).rejects.toThrow(/401/);
      const viaHeader = await connect(WS(port), { authorization: "Bearer tok" });
      expect((await viaHeader.next()).type).toBe("state");
      viaHeader.ws.close();
      const viaQuery = await connect(WS(port, "?token=tok"));
      expect((await viaQuery.next()).type).toBe("state");
      viaQuery.ws.close();
    });
  });
});
