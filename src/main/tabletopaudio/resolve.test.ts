import { readFileSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";

import { parseSongList } from "./catalog";
import { AmbiguousTrackError, InvalidArgumentError, TrackNotFoundError } from "./errors";
import { findById, normalizeName, resolveTrack, searchTracks } from "./resolve";
import { TabletopTrack } from "./types";

const tracks = parseSongList(
  readFileSync(join(__dirname, "__fixtures__", "tta-songlist.excerpt.js"), "utf8")
);

function track(number: number, name: string): TabletopTrack {
  return {
    id: `tta:${number}`,
    siteId: `song_${number}`,
    number,
    name,
    tags: [],
    url: `https://sounds.tabletopaudio.com/${number}.mp3`,
    artist: "Tabletop Audio",
  };
}

describe("normalizeName", () => {
  it("lowercases, strips punctuation and diacritics", () => {
    expect(normalizeName("  Café   Noir! ")).toBe("cafe noir");
    expect(normalizeName("Rock & Roll")).toBe("rock and roll");
  });
});

describe("resolveTrack by id", () => {
  it.each(["tta:538", "song_538", "538", "#538", " 538 ", "TTA:538"])(
    "resolves %j",
    (query) => {
      expect(resolveTrack(tracks, query).name).toBe("Wildwood Clan");
    }
  );

  it("treats an unknown number as an unknown id, never as a name", () => {
    expect(() => resolveTrack(tracks, "7")).toThrow(TrackNotFoundError);
    expect(findById(tracks, "Wildwood Clan")).toBeUndefined();
  });
});

describe("resolveTrack by name", () => {
  it("matches exactly, ignoring case and punctuation", () => {
    expect(resolveTrack(tracks, "wildwood clan").id).toBe("tta:538");
    expect(resolveTrack(tracks, "WILDWOOD-CLAN!").id).toBe("tta:538");
  });

  it("matches a prefix", () => {
    expect(resolveTrack(tracks, "metro dead").id).toBe("tta:537");
  });

  it("matches when all words appear, in any order", () => {
    expect(resolveTrack(tracks, "storm before").id).toBe("tta:9");
    expect(resolveTrack(tracks, "faithful").id).toBe("tta:3");
  });

  it("tolerates a typo", () => {
    expect(resolveTrack(tracks, "wildwod clan").id).toBe("tta:538");
    expect(resolveTrack(tracks, "bubling pools").id).toBe("tta:2");
  });

  it("prefers an exact name over longer names that contain it", () => {
    const set = [track(1, "Storm"), track(2, "Storm Front"), track(3, "Before the Storm")];
    expect(resolveTrack(set, "storm").id).toBe("tta:1");
  });

  it("throws TrackNotFoundError, with suggestions when something is close", () => {
    expect.assertions(4);
    try {
      resolveTrack(tracks, "zzzz qqqq");
    } catch (error) {
      expect(error).toBeInstanceOf(TrackNotFoundError);
      expect((error as TrackNotFoundError).code).toBe("TRACK_NOT_FOUND");
    }
    try {
      resolveTrack(tracks, "wildwood clam fight");
    } catch (error) {
      expect(error).toBeInstanceOf(TrackNotFoundError);
      expect((error as TrackNotFoundError).suggestions).toContain("Wildwood Clan");
    }
  });

  it("throws AmbiguousTrackError when several tracks tie", () => {
    const set = [track(1, "Dust Storm"), track(2, "Dust Devil"), track(3, "Calm")];
    expect.assertions(3);
    try {
      resolveTrack(set, "dust");
    } catch (error) {
      expect(error).toBeInstanceOf(AmbiguousTrackError);
      expect((error as AmbiguousTrackError).code).toBe("TRACK_AMBIGUOUS");
      expect((error as AmbiguousTrackError).candidates).toEqual(["Dust Storm", "Dust Devil"]);
    }
  });

  it("treats duplicate exact titles as ambiguous", () => {
    const set = [track(1, "Harbor"), track(2, "Harbor")];
    expect(() => resolveTrack(set, "harbor")).toThrow(AmbiguousTrackError);
  });

  it("rejects an empty query", () => {
    expect(() => resolveTrack(tracks, "   ")).toThrow(InvalidArgumentError);
    expect(() => resolveTrack(tracks, undefined as unknown as string)).toThrow(
      InvalidArgumentError
    );
  });
});

describe("searchTracks", () => {
  it("ranks exact above prefix above word matches", () => {
    const set = [track(1, "Before the Storm"), track(2, "Storm Front"), track(3, "Storm")];
    expect(searchTracks(set, "storm").map((hit) => hit.track.id)).toEqual([
      "tta:3",
      "tta:2",
      "tta:1",
    ]);
  });

  it("returns nothing for an empty query", () => {
    expect(searchTracks(tracks, "")).toEqual([]);
  });
});
