import { CatalogFormatError } from "./errors";
import { STREAM_HOST, TabletopTrack } from "./types";

/**
 * The site has no catalog API. Its player script assigns a literal:
 *
 *   var e="https://sounds.tabletopaudio.com/",i="Tabletop Audio";
 *   if(SongList={song_1:{title:"The Inner Core",artist:i,mp3:e+"1_The_Inner_Core.mp3"}, ...
 *
 * We parse it with regexes and never evaluate it.
 */

const ENTRY_START = /\bsong_(\d+)\s*:\s*\{/g;
const STRING = '"((?:[^"\\\\]|\\\\.)*)"';
const ENTRY = new RegExp(
  `^song_(\\d+)\\s*:\\s*\\{\\s*title\\s*:\\s*${STRING}\\s*,\\s*artist\\s*:\\s*([\\w$]+|${STRING})\\s*,\\s*mp3\\s*:\\s*([\\w$]+)\\s*\\+\\s*${STRING}\\s*\\}`
);

/** Share of `song_N:{` tokens that must parse, otherwise we assume the format changed. */
const MIN_PARSE_RATIO = 0.9;
const MIN_TRACKS = 1;
/** An entry is a short literal; never copy more than this per attempt. */
const ENTRY_WINDOW = 1000;

function decodeJsString(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw;
  }
}

function findStringVar(source: string, name: string): string | undefined {
  const escaped = name.replace(/\$/g, "\\$");
  const match = new RegExp(
    `(?:^|[^\\w$.])${escaped}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"`
  ).exec(source);
  return match ? decodeJsString(match[1]) : undefined;
}

function isAllowedStreamUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === STREAM_HOST;
  } catch {
    return false;
  }
}

/** Parse the SongList literal out of the site's player script. */
export function parseSongList(source: string): TabletopTrack[] {
  const start = source.indexOf("SongList=");
  if (start === -1) {
    throw new CatalogFormatError(
      "TabletopAudio catalog format changed: no SongList assignment found in the player script"
    );
  }

  const body = source.slice(start);
  const tracks = new Map<number, TabletopTrack>();
  let tokens = 0;

  ENTRY_START.lastIndex = 0;
  let marker: RegExpExecArray | null;
  while ((marker = ENTRY_START.exec(body)) !== null) {
    tokens++;
    const entry = ENTRY.exec(body.substr(marker.index, ENTRY_WINDOW));
    if (!entry) {
      continue;
    }
    const number = parseInt(entry[1], 10);
    const title = decodeJsString(entry[2]).trim();
    const artistRaw = entry[3];
    const baseVar = entry[5];
    const file = decodeJsString(entry[6]);

    const base = findStringVar(source, baseVar);
    if (!base || !title || !file) {
      continue;
    }

    let url: string;
    try {
      url = new URL(file, base).toString();
    } catch {
      continue;
    }
    // A changed catalog must never be able to point playback at another host
    if (!isAllowedStreamUrl(url)) {
      continue;
    }

    const artist = artistRaw.charAt(0) === '"'
      ? decodeJsString(entry[4])
      : findStringVar(source, artistRaw) ?? "Tabletop Audio";

    tracks.set(number, {
      id: `tta:${number}`,
      siteId: `song_${number}`,
      number,
      name: title,
      tags: [],
      url,
      artist,
    });
  }

  if (tokens === 0 || tracks.size < MIN_TRACKS) {
    throw new CatalogFormatError(
      "TabletopAudio catalog format changed: SongList was found but no tracks could be parsed"
    );
  }
  if (tracks.size / tokens < MIN_PARSE_RATIO) {
    throw new CatalogFormatError(
      `TabletopAudio catalog format changed: only ${tracks.size} of ${tokens} SongList entries could be parsed`
    );
  }

  return Array.from(tracks.values()).sort((a, b) => a.number - b.number);
}

/**
 * Find the player script (`bootstrap/js/tta…_min.js?d=…`) in the home page.
 * Its file name carries a version, so it has to be discovered each time.
 */
export function findPlayerScriptUrl(html: string, pageUrl: string): string {
  const scripts = html.match(/<script\b[^>]*\bsrc\s*=\s*["'][^"']+["']/gi) ?? [];
  for (const tag of scripts) {
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (src && /\/tta[\w-]*\.js(?:\?|$)/i.test(src)) {
      const resolved = new URL(src.replace(/&amp;/g, "&"), pageUrl);
      if (
        resolved.protocol === "https:" &&
        (resolved.hostname === "tabletopaudio.com" ||
          resolved.hostname === "www.tabletopaudio.com")
      ) {
        return resolved.toString();
      }
    }
  }
  throw new CatalogFormatError(
    "TabletopAudio catalog format changed: could not find the player script on the home page"
  );
}
