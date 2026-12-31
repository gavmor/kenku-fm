import { readFileSync } from "fs";
import { join } from "path";
import { describe, expect, it, vi } from "vitest";

import { CatalogFetchError, CatalogFormatError, InvalidArgumentError, StreamNotPermittedError, TrackNotFoundError } from "./errors";
import { applyTabletopAudioHeaders } from "./headers";
import { isStreamRefererPermitted } from "./permission";
import { FetchLike, TabletopAudio } from "./service";
import { PlaybackSink } from "./types";

const script = readFileSync(
  join(__dirname, "__fixtures__", "tta-songlist.excerpt.js"),
  "utf8"
);
// Synthetic home page: only the script tag matters to the module.
const html =
  '<html><script src="bootstrap/js/tta4XFADE4_min.js?d=1"></script></html>';

function ok(body: string) {
  return { ok: true, status: 200, statusText: "OK", text: async () => body };
}

function siteFetch(overrides: Partial<Record<string, ReturnType<typeof ok>>> = {}) {
  return vi.fn(async (url: string, _init?: unknown) => {
    if (overrides[url]) return overrides[url]!;
    if (url === "https://tabletopaudio.com/") return ok(html);
    if (url.indexOf("tta4XFADE4_min.js") !== -1) return ok(script);
    throw new Error(`unexpected url ${url}`);
  });
}

function makeSink() {
  return {
    play: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    setVolume: vi.fn(async () => {}),
  } satisfies PlaybackSink;
}

function make(
  fetch: ReturnType<typeof siteFetch>,
  extra: Partial<ConstructorParameters<typeof TabletopAudio>[0]> = {}
) {
  const sink = makeSink();
  let time = 1_000_000;
  const audio = new TabletopAudio({
    sink,
    streamRefererPermitted: true,
    fetch: fetch as unknown as FetchLike,
    now: () => time,
    ...extra,
  });
  return { audio, sink, advance: (ms: number) => (time += ms) };
}

describe("catalog fetching and caching", () => {
  it("fetches the page and script with a descriptive User-Agent", async () => {
    const fetch = siteFetch();
    const { audio } = make(fetch);
    const tracks = await audio.listTracks();
    expect(tracks).toHaveLength(9);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0][0]).toBe("https://tabletopaudio.com/");
    expect(fetch.mock.calls[1][0]).toBe(
      "https://tabletopaudio.com/bootstrap/js/tta4XFADE4_min.js?d=1"
    );
    const ua = (fetch.mock.calls[0][1] as { headers: Record<string, string> }).headers["User-Agent"];
    expect(ua).toMatch(/KenkuFM-TabletopAudio/);
    expect(ua).toMatch(/github\.com\/gavmor\/kenku-fm/);
  });

  it("caches within the TTL and refetches after it", async () => {
    const fetch = siteFetch();
    const { audio, advance } = make(fetch, { ttlMs: 1000 });
    await audio.listTracks();
    await audio.listTracks();
    expect(fetch).toHaveBeenCalledTimes(2);
    advance(1001);
    await audio.listTracks();
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("shares one in-flight fetch between concurrent callers", async () => {
    const fetch = siteFetch();
    const { audio } = make(fetch);
    await Promise.all([audio.listTracks(), audio.listTracks(), audio.playTrack("538")]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("refresh bypasses the cache", async () => {
    const fetch = siteFetch();
    const { audio } = make(fetch);
    await audio.listTracks();
    await audio.listTracks({ refresh: true });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("filters by query and honors limit", async () => {
    const { audio } = make(siteFetch());
    expect((await audio.listTracks({ query: "wildwood" })).map((t) => t.id)).toEqual(["tta:538"]);
    expect(await audio.listTracks({ limit: 2 })).toHaveLength(2);
    await expect(audio.listTracks({ limit: 0 })).rejects.toBeInstanceOf(InvalidArgumentError);
  });
});

describe("failures", () => {
  it("reports an HTTP failure with status", async () => {
    const fetch = vi.fn(async () => ({ ok: false, status: 403, statusText: "Forbidden", text: async () => "" }));
    const { audio } = make(fetch as never);
    await expect(audio.listTracks()).rejects.toMatchObject({
      name: "CatalogFetchError",
      code: "CATALOG_FETCH_FAILED",
      status: 403,
    });
  });

  it("reports a network error", async () => {
    const fetch = vi.fn(async () => {
      throw new Error("getaddrinfo ENOTFOUND tabletopaudio.com");
    });
    const { audio } = make(fetch as never);
    const error = await audio.listTracks().catch((e) => e);
    expect(error).toBeInstanceOf(CatalogFetchError);
    expect(error.message).toMatch(/ENOTFOUND/);
  });

  it("times out a hung request", async () => {
    const fetch = vi.fn(
      (_url: string, init?: { signal?: AbortSignal }) =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        })
    );
    const { audio } = make(fetch as never, { timeoutMs: 20 });
    await expect(audio.listTracks()).rejects.toThrow(/timed out/);
  });

  it("reports a changed catalog format", async () => {
    const fetch = siteFetch({
      "https://tabletopaudio.com/bootstrap/js/tta4XFADE4_min.js?d=1": ok("var nothing = 1;"),
    });
    const { audio } = make(fetch);
    await expect(audio.listTracks()).rejects.toBeInstanceOf(CatalogFormatError);
  });

  it("serves the stale catalog when a refresh fails, but not for an explicit refresh", async () => {
    let fail = false;
    const base = siteFetch();
    const fetch = vi.fn(async (url: string) => {
      if (fail) throw new Error("down");
      return base(url);
    });
    const { audio, advance } = make(fetch as never, { ttlMs: 1000 });
    await audio.listTracks();
    fail = true;
    advance(5000);
    expect(await audio.listTracks()).toHaveLength(9);
    await expect(audio.listTracks({ refresh: true })).rejects.toBeInstanceOf(CatalogFetchError);
  });

  it("does not retry a failing site on every call while stale", async () => {
    let fail = false;
    const base = siteFetch();
    const fetch = vi.fn(async (url: string) => {
      if (fail) throw new Error("down");
      return base(url);
    });
    const { audio, advance } = make(fetch as never, { ttlMs: 1000 });
    await audio.listTracks();
    fail = true;
    advance(5000);
    fetch.mockClear();
    await audio.listTracks();
    await audio.listTracks();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("playback", () => {
  it("resolves a name and hands the stream URL to the sink", async () => {
    const { audio, sink } = make(siteFetch());
    const track = await audio.playTrack("wildwood clan");
    expect(track.id).toBe("tta:538");
    expect(sink.play).toHaveBeenCalledWith({
      id: "tta:538",
      title: "Wildwood Clan · Tabletop Audio",
      url: "https://sounds.tabletopaudio.com/538_Wildwood_Clan.mp3",
    });
  });

  it("resolves an id", async () => {
    const { audio, sink } = make(siteFetch());
    await audio.playTrack("song_4");
    expect(sink.play).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://sounds.tabletopaudio.com/4_Solemn_Vow-a.mp3" })
    );
  });

  it("rejects an unknown track without touching the player", async () => {
    const { audio, sink } = make(siteFetch());
    await expect(audio.playTrack("nonexistent dirge")).rejects.toBeInstanceOf(TrackNotFoundError);
    expect(sink.play).not.toHaveBeenCalled();
  });

  it("refuses to stream until the Referer opt-in is given", async () => {
    const { audio, sink } = make(siteFetch(), { streamRefererPermitted: false });
    const error = await audio.playTrack("538").catch((e) => e);
    expect(error).toBeInstanceOf(StreamNotPermittedError);
    expect(error.message).toMatch(/KENKU_TABLETOPAUDIO_REFERER_OK/);
    expect(sink.play).not.toHaveBeenCalled();
    // browsing the catalog stays available
    expect(await audio.listTracks()).toHaveLength(9);
  });

  it("propagates sink failures", async () => {
    const { audio, sink } = make(siteFetch());
    sink.play.mockRejectedValueOnce(new Error("player closed"));
    await expect(audio.playTrack("538")).rejects.toThrow("player closed");
  });

  it("stops", async () => {
    const { audio, sink } = make(siteFetch());
    await audio.stop();
    expect(sink.stop).toHaveBeenCalledTimes(1);
  });

  it("clamps volume to 0..1 and rejects non-numbers", async () => {
    const { audio, sink } = make(siteFetch());
    expect(await audio.setVolume(0.4)).toBe(0.4);
    expect(await audio.setVolume(7)).toBe(1);
    expect(await audio.setVolume(-1)).toBe(0);
    expect(sink.setVolume.mock.calls).toEqual([[0.4], [1], [0]]);
    await expect(audio.setVolume(NaN)).rejects.toBeInstanceOf(InvalidArgumentError);
    await expect(audio.setVolume("loud" as never)).rejects.toBeInstanceOf(InvalidArgumentError);
  });

  it("streams an https URL with a deterministic url:<sha1> id", async () => {
    const { audio, sink } = make(siteFetch());
    const first = await audio.playUrl("https://cdn.example.com/audio/tavern.mp3", "Tavern");
    const second = await audio.playUrl("https://cdn.example.com/audio/tavern.mp3", "Tavern");
    expect(first.id).toMatch(/^url:[0-9a-f]{12}$/);
    expect(second.id).toBe(first.id);
    expect(first.name).toBe("Tavern");
    expect(sink.play).toHaveBeenCalledWith({
      id: first.id,
      title: "Tavern",
      url: "https://cdn.example.com/audio/tavern.mp3",
    });
  });

  it("rejects non-https URLs unless allowLocalhostHttp is enabled for loopback", async () => {
    const { audio, sink } = make(siteFetch());
    await expect(audio.playUrl("http://127.0.0.1:9999/a.wav")).rejects.toBeInstanceOf(
      InvalidArgumentError
    );
    await expect(audio.playUrl("file:///etc/passwd")).rejects.toBeInstanceOf(
      InvalidArgumentError
    );
    expect(sink.play).not.toHaveBeenCalled();

    const local = make(siteFetch(), { allowLocalhostHttp: true });
    const played = await local.audio.playUrl("http://127.0.0.1:9999/a.wav", "Local Tone");
    expect(played.url).toBe("http://127.0.0.1:9999/a.wav");
    await expect(
      local.audio.playUrl("http://example.com/insecure.mp3")
    ).rejects.toBeInstanceOf(InvalidArgumentError);
  });

  it("enforces the TabletopAudio Referer opt-in even via playUrl", async () => {
    const { audio, sink } = make(siteFetch(), { streamRefererPermitted: false });
    await expect(
      audio.playUrl("https://sounds.tabletopaudio.com/538_Wildwood_Clan.mp3")
    ).rejects.toBeInstanceOf(StreamNotPermittedError);
    expect(sink.play).not.toHaveBeenCalled();
  });
});

describe("applyTabletopAudioHeaders", () => {
  const stream = "https://sounds.tabletopaudio.com/538_Wildwood_Clan.mp3";

  it("adds the Referer for the stream host only when permitted", () => {
    expect(applyTabletopAudioHeaders(stream, { A: "1" }, true)).toEqual({
      A: "1",
      Referer: "https://tabletopaudio.com/",
    });
    expect(applyTabletopAudioHeaders(stream, { A: "1" }, false)).toEqual({ A: "1" });
  });

  it.each([
    "https://tabletopaudio.com/",
    "https://images.tabletopaudio.com/x.jpg",
    "http://sounds.tabletopaudio.com/x.mp3",
    "https://sounds.tabletopaudio.com.evil.example/x.mp3",
    "https://evil.example/?u=sounds.tabletopaudio.com",
    "not a url",
  ])("leaves %s alone", (url) => {
    expect(applyTabletopAudioHeaders(url, { A: "1" }, true)).toEqual({ A: "1" });
  });
});

describe("isStreamRefererPermitted", () => {
  it("is off unless the env var is exactly 1", () => {
    expect(isStreamRefererPermitted({})).toBe(false);
    expect(isStreamRefererPermitted({ KENKU_TABLETOPAUDIO_REFERER_OK: "true" })).toBe(false);
    expect(isStreamRefererPermitted({ KENKU_TABLETOPAUDIO_REFERER_OK: "1" })).toBe(true);
  });
});
