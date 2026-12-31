import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildApp, mockSource, TRACKS } from "./testUtils";

let app: FastifyInstance;
afterEach(async () => {
  await app?.close();
});

const j = (res: { body: string }) => JSON.parse(res.body);

describe("GET /v1/tabletopaudio/tracks", () => {
  it("lists all tracks", async () => {
    ({ app } = await buildApp({ tabletopAudio: mockSource() }));
    const res = await app.inject("/v1/tabletopaudio/tracks");
    expect(res.statusCode).toBe(200);
    expect(j(res)).toEqual({ tracks: TRACKS, total: 3 });
  });

  it("filters by q across name, tags and id (case-insensitive)", async () => {
    ({ app } = await buildApp({ tabletopAudio: mockSource() }));
    const byName = j(await app.inject("/v1/tabletopaudio/tracks?q=WILDWOOD"));
    expect(byName.tracks.map((t: any) => t.id)).toEqual(["song_538"]);
    const byTag = j(await app.inject("/v1/tabletopaudio/tracks?q=fantasy"));
    expect(byTag.total).toBe(2);
    const byId = j(await app.inject("/v1/tabletopaudio/tracks?q=song_1"));
    expect(byId.tracks.map((t: any) => t.id)).toEqual(["song_1"]);
  });

  it("returns an empty list for no matches", async () => {
    ({ app } = await buildApp({ tabletopAudio: mockSource() }));
    expect(j(await app.inject("/v1/tabletopaudio/tracks?q=zzz"))).toEqual({
      tracks: [],
      total: 0,
    });
  });

  it("applies limit but reports the total", async () => {
    ({ app } = await buildApp({ tabletopAudio: mockSource() }));
    const body = j(await app.inject("/v1/tabletopaudio/tracks?limit=1"));
    expect(body.tracks).toHaveLength(1);
    expect(body.total).toBe(3);
  });

  it("rejects an invalid limit with 400", async () => {
    ({ app } = await buildApp({ tabletopAudio: mockSource() }));
    const res = await app.inject("/v1/tabletopaudio/tracks?limit=0");
    expect(res.statusCode).toBe(400);
    expect(j(res)).toMatchObject({ statusCode: 400, error: "Bad Request" });
  });

  it("503 when no source is attached", async () => {
    ({ app } = await buildApp());
    const res = await app.inject("/v1/tabletopaudio/tracks");
    expect(res.statusCode).toBe(503);
    expect(j(res)).toMatchObject({ statusCode: 503, error: "Service Unavailable" });
  });

  it("502 when the source fails", async () => {
    const source = mockSource({
      listTracks: async () => {
        throw new Error("catalog fetch failed");
      },
    });
    ({ app } = await buildApp({ tabletopAudio: source }));
    const res = await app.inject("/v1/tabletopaudio/tracks");
    expect(res.statusCode).toBe(502);
    expect(j(res).message).toBe("catalog fetch failed");
  });

  it("picks up a source attached after startup", async () => {
    const built = await buildApp();
    app = built.app;
    expect((await app.inject("/v1/tabletopaudio/tracks")).statusCode).toBe(503);
    built.host.tabletopAudio = mockSource();
    expect((await app.inject("/v1/tabletopaudio/tracks")).statusCode).toBe(200);
  });
});

describe("POST /v1/tabletopaudio/play", () => {
  it("plays by id", async () => {
    const source = mockSource();
    ({ app } = await buildApp({ tabletopAudio: source }));
    const res = await app.inject({
      method: "POST",
      url: "/v1/tabletopaudio/play",
      payload: { id: "song_538" },
    });
    expect(res.statusCode).toBe(200);
    expect(source.playTrack).toHaveBeenCalledWith("song_538");
    expect(j(res)).toEqual({
      playing: true,
      volume: 1,
      track: TRACKS[1],
    });
  });

  it("plays by name (case-insensitive handled by the source)", async () => {
    const source = mockSource();
    ({ app } = await buildApp({ tabletopAudio: source }));
    const res = await app.inject({
      method: "POST",
      url: "/v1/tabletopaudio/play",
      payload: { name: "spectral library" },
    });
    expect(res.statusCode).toBe(200);
    expect(source.playTrack).toHaveBeenCalledWith("spectral library");
    expect(j(res).track.id).toBe("song_539");
  });

  it("404 for an unknown track", async () => {
    ({ app } = await buildApp({ tabletopAudio: mockSource() }));
    const res = await app.inject({
      method: "POST",
      url: "/v1/tabletopaudio/play",
      payload: { name: "nope" },
    });
    expect(res.statusCode).toBe(404);
    expect(j(res)).toEqual({
      statusCode: 404,
      error: "Not Found",
      message: "Track not found: nope",
    });
  });

  it("404 for a source error that only carries code TRACK_NOT_FOUND", async () => {
    const source = mockSource({
      playTrack: async () => {
        throw Object.assign(new Error("no such track"), { code: "TRACK_NOT_FOUND" });
      },
    });
    ({ app } = await buildApp({ tabletopAudio: source }));
    const res = await app.inject({
      method: "POST",
      url: "/v1/tabletopaudio/play",
      payload: { id: "x" },
    });
    expect(res.statusCode).toBe(404);
  });

  it.each([
    ["empty body", {}],
    ["empty id", { id: "" }],
    ["non-string id", { id: { a: 1 } }],
  ])("400 for %s", async (_label, payload) => {
    const source = mockSource();
    ({ app } = await buildApp({ tabletopAudio: source }));
    const res = await app.inject({
      method: "POST",
      url: "/v1/tabletopaudio/play",
      payload: payload as object,
    });
    expect(res.statusCode).toBe(400);
    expect(source.playTrack).not.toHaveBeenCalled();
  });

  it("502 on a streaming failure", async () => {
    const source = mockSource({
      playTrack: async () => {
        throw new Error("stream refused");
      },
    });
    ({ app } = await buildApp({ tabletopAudio: source }));
    const res = await app.inject({
      method: "POST",
      url: "/v1/tabletopaudio/play",
      payload: { id: "song_1" },
    });
    expect(res.statusCode).toBe(502);
  });

  it("503 when no source is attached", async () => {
    ({ app } = await buildApp());
    const res = await app.inject({
      method: "POST",
      url: "/v1/tabletopaudio/play",
      payload: { id: "song_1" },
    });
    expect(res.statusCode).toBe(503);
  });

  it("resolves the track via listTracks when playTrack returns nothing", async () => {
    const source = mockSource({ playTrack: async () => undefined });
    ({ app } = await buildApp({ tabletopAudio: source }));
    const res = await app.inject({
      method: "POST",
      url: "/v1/tabletopaudio/play",
      payload: { name: "the inner core" },
    });
    expect(j(res).track).toEqual(TRACKS[0]);
  });
});

describe("POST /v1/tabletopaudio/stop", () => {
  it("stops and clears the state", async () => {
    const source = mockSource();
    ({ app } = await buildApp({ tabletopAudio: source }));
    await app.inject({ method: "POST", url: "/v1/tabletopaudio/play", payload: { id: "song_1" } });
    const res = await app.inject({ method: "POST", url: "/v1/tabletopaudio/stop" });
    expect(res.statusCode).toBe(200);
    expect(source.stop).toHaveBeenCalledOnce();
    expect(j(res)).toEqual({ playing: false, volume: 1, track: null });
  });

  it("502 when the source fails to stop", async () => {
    const source = mockSource({
      stop: async () => {
        throw new Error("boom");
      },
    });
    ({ app } = await buildApp({ tabletopAudio: source }));
    const res = await app.inject({ method: "POST", url: "/v1/tabletopaudio/stop" });
    expect(res.statusCode).toBe(502);
  });

  it("503 when no source is attached", async () => {
    ({ app } = await buildApp());
    const res = await app.inject({ method: "POST", url: "/v1/tabletopaudio/stop" });
    expect(res.statusCode).toBe(503);
  });
});

describe("/v1/tabletopaudio/volume", () => {
  it("defaults to 1", async () => {
    ({ app } = await buildApp({ tabletopAudio: mockSource() }));
    const res = await app.inject("/v1/tabletopaudio/volume");
    expect(res.statusCode).toBe(200);
    expect(j(res)).toEqual({ volume: 1 });
  });

  it.each(["PUT", "POST"] as const)("%s sets the volume (0-1) and GET reflects it", async (method) => {
    const source = mockSource();
    ({ app } = await buildApp({ tabletopAudio: source }));
    const res = await app.inject({
      method,
      url: "/v1/tabletopaudio/volume",
      payload: { volume: 0.25 },
    });
    expect(res.statusCode).toBe(200);
    expect(j(res)).toEqual({ volume: 0.25 });
    expect(source.setVolume).toHaveBeenCalledWith(0.25);
    expect(j(await app.inject("/v1/tabletopaudio/volume"))).toEqual({ volume: 0.25 });
  });

  it("accepts the bounds 0 and 1", async () => {
    ({ app } = await buildApp({ tabletopAudio: mockSource() }));
    for (const volume of [0, 1]) {
      const res = await app.inject({ method: "PUT", url: "/v1/tabletopaudio/volume", payload: { volume } });
      expect(res.statusCode).toBe(200);
    }
  });

  it.each([
    ["above range", { volume: 1.5 }],
    ["on a 0-100 scale", { volume: 50 }],
    ["negative", { volume: -0.1 }],
    ["not a number", { volume: "loud" }],
    ["missing", {}],
  ])("400 for volume %s", async (_label, payload) => {
    const source = mockSource();
    ({ app } = await buildApp({ tabletopAudio: source }));
    const res = await app.inject({ method: "PUT", url: "/v1/tabletopaudio/volume", payload });
    expect(res.statusCode).toBe(400);
    expect(source.setVolume).not.toHaveBeenCalled();
  });

  it("503 when no source is attached", async () => {
    ({ app } = await buildApp());
    expect((await app.inject("/v1/tabletopaudio/volume")).statusCode).toBe(503);
    const res = await app.inject({ method: "PUT", url: "/v1/tabletopaudio/volume", payload: { volume: 0.5 } });
    expect(res.statusCode).toBe(503);
  });
});

describe("GET /v1/tabletopaudio/state", () => {
  it("is idle initially", async () => {
    ({ app } = await buildApp({ tabletopAudio: mockSource() }));
    const res = await app.inject("/v1/tabletopaudio/state");
    expect(res.statusCode).toBe(200);
    expect(j(res)).toEqual({ playing: false, volume: 1, track: null });
  });

  it("reports now-playing after play, then idle after stop", async () => {
    ({ app } = await buildApp({ tabletopAudio: mockSource() }));
    await app.inject({ method: "POST", url: "/v1/tabletopaudio/play", payload: { id: "song_539" } });
    expect(j(await app.inject("/v1/tabletopaudio/state"))).toMatchObject({
      playing: true,
      track: { id: "song_539", name: "Spectral Library" },
    });
    await app.inject({ method: "POST", url: "/v1/tabletopaudio/stop" });
    expect(j(await app.inject("/v1/tabletopaudio/state")).playing).toBe(false);
  });

  it("prefers the source's own getState when it has one", async () => {
    const source = mockSource({
      getState: () => ({ playing: true, volume: 0.4, track: TRACKS[2] }),
    });
    ({ app } = await buildApp({ tabletopAudio: source }));
    expect(j(await app.inject("/v1/tabletopaudio/state"))).toEqual({
      playing: true,
      volume: 0.4,
      track: TRACKS[2],
    });
  });

  it("503 when no source is attached", async () => {
    ({ app } = await buildApp());
    expect((await app.inject("/v1/tabletopaudio/state")).statusCode).toBe(503);
  });
});

describe("bearer-token auth (opt-in)", () => {
  it("is off when no token is configured", async () => {
    ({ app } = await buildApp({ tabletopAudio: mockSource() }));
    expect((await app.inject("/v1/tabletopaudio/state")).statusCode).toBe(200);
  });

  it("401 without a token, 200 with the right one, 401 with a wrong one", async () => {
    ({ app } = await buildApp({ tabletopAudio: mockSource(), authToken: "s3cret" }));
    const none = await app.inject("/v1/tabletopaudio/state");
    expect(none.statusCode).toBe(401);
    expect(j(none)).toMatchObject({ statusCode: 401, error: "Unauthorized" });
    const ok = await app.inject({
      url: "/v1/tabletopaudio/state",
      headers: { authorization: "Bearer s3cret" },
    });
    expect(ok.statusCode).toBe(200);
    const bad = await app.inject({
      url: "/v1/tabletopaudio/state",
      headers: { authorization: "Bearer nope" },
    });
    expect(bad.statusCode).toBe(401);
  });
});
