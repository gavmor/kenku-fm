import { readFileSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";

import { findPlayerScriptUrl, parseSongList } from "./catalog";
import { CatalogFormatError } from "./errors";

const fixture = readFileSync(
  join(__dirname, "__fixtures__", "tta-songlist.excerpt.js"),
  "utf8"
);

describe("parseSongList (recorded fixture)", () => {
  const tracks = parseSongList(fixture);

  it("parses every recorded entry, sorted by number", () => {
    expect(tracks.map((t) => t.number)).toEqual([1, 2, 3, 4, 8, 9, 536, 537, 538]);
  });

  it("normalizes a track", () => {
    expect(tracks[tracks.length - 1]).toEqual({
      id: "tta:538",
      siteId: "song_538",
      number: 538,
      name: "Wildwood Clan",
      tags: [],
      url: "https://sounds.tabletopaudio.com/538_Wildwood_Clan.mp3",
      artist: "Tabletop Audio",
    });
  });

  it("keeps file names that are not a slug of the title", () => {
    const byNumber = new Map(tracks.map((t) => [t.number, t]));
    expect(byNumber.get(3)?.url).toBe(
      "https://sounds.tabletopaudio.com/3_The_March_of_the_Faithful.mp3"
    );
    expect(byNumber.get(4)?.url).toBe(
      "https://sounds.tabletopaudio.com/4_Solemn_Vow-a.mp3"
    );
    expect(byNumber.get(8)?.url).toBe(
      "https://sounds.tabletopaudio.com/8_New_Dust_to_Dust.mp3"
    );
  });

  it("only yields https URLs on the stream host", () => {
    for (const track of tracks) {
      const url = new URL(track.url);
      expect(url.protocol).toBe("https:");
      expect(url.hostname).toBe("sounds.tabletopaudio.com");
    }
  });
});

describe("parseSongList (format changes)", () => {
  it("throws a clear error when SongList is gone", () => {
    expect(() => parseSongList("var x = 1;")).toThrow(CatalogFormatError);
    expect(() => parseSongList("var x = 1;")).toThrow(/no SongList/);
  });

  it("throws when entries exist but none parse", () => {
    const changed = 'SongList={song_1:{name:"A",file:"a.mp3"},song_2:{name:"B",file:"b.mp3"}}';
    expect(() => parseSongList(changed)).toThrow(CatalogFormatError);
  });

  it("throws when too many entries fail to parse", () => {
    const good = fixture.replace(/song_(\d+):\{title/g, "song_$1:{title");
    const broken = good.replace(/,artist:i/g, ",author:i").replace(
      /song_1:\{title:"The Inner Core",author:i/,
      'song_1:{title:"The Inner Core",artist:i'
    );
    expect(() => parseSongList(broken)).toThrow(/only 1 of 9/);
  });

  it("rejects entries that point away from the stream host", () => {
    const hostile =
      'var e="https://evil.example/",i="x";SongList={song_1:{title:"A",artist:i,mp3:e+"a.mp3"}}';
    expect(() => parseSongList(hostile)).toThrow(CatalogFormatError);
  });

  it("does not evaluate the script", () => {
    (globalThis as { __pwned?: boolean }).__pwned = false;
    const script =
      '(globalThis.__pwned=true);var e="https://sounds.tabletopaudio.com/",i="x";SongList={song_1:{title:"A",artist:i,mp3:e+"a.mp3"}}';
    parseSongList(script);
    expect((globalThis as { __pwned?: boolean }).__pwned).toBe(false);
  });

  it("decodes escaped characters in titles", () => {
    const script =
      'var e="https://sounds.tabletopaudio.com/",i="x";SongList={song_1:{title:"The \\"Quiet\\" Place",artist:i,mp3:e+"1_Quiet.mp3"}}';
    expect(parseSongList(script)[0].name).toBe('The "Quiet" Place');
  });
});

describe("findPlayerScriptUrl", () => {
  // Synthetic markup: the home page itself was not recorded as a fixture.
  const page = "https://tabletopaudio.com/";

  it("finds the versioned player script and resolves it", () => {
    const html =
      '<script src="bootstrap/js/jquery.min.js"></script>' +
      '<script src="bootstrap/js/tta4XFADE4_min.js?d=1700000000"></script>';
    expect(findPlayerScriptUrl(html, page)).toBe(
      "https://tabletopaudio.com/bootstrap/js/tta4XFADE4_min.js?d=1700000000"
    );
  });

  it("ignores scripts on other hosts", () => {
    const html = '<script src="https://evil.example/bootstrap/js/tta9.js"></script>';
    expect(() => findPlayerScriptUrl(html, page)).toThrow(CatalogFormatError);
  });

  it("throws when there is no player script", () => {
    expect(() => findPlayerScriptUrl("<html></html>", page)).toThrow(
      /player script/
    );
  });
});
