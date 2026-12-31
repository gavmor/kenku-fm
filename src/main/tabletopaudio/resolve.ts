import {
  AmbiguousTrackError,
  InvalidArgumentError,
  TrackNotFoundError,
} from "./errors";
import { TabletopTrack } from "./types";

export interface ScoredTrack {
  track: TabletopTrack;
  score: number;
  match: "exact" | "prefix" | "tokens" | "fuzzy";
}

/** Lowercase, strip diacritics and punctuation, collapse whitespace. */
export function normalizeName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev: number[] = [];
  for (let j = 0; j <= b.length; j++) prev.push(j);
  for (let i = 1; i <= a.length; i++) {
    const row: number[] = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
      row.push(Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost));
    }
    prev = row;
  }
  return prev[b.length];
}

function similarity(a: string, b: string): number {
  const longest = Math.max(a.length, b.length);
  return longest === 0 ? 1 : 1 - levenshtein(a, b) / longest;
}

const FUZZY_THRESHOLD = 0.7;
/** The best fuzzy hit must beat the runner-up by this much to be auto-picked. */
const FUZZY_MARGIN = 0.1;

/** Match by id: `tta:538`, `song_538`, `538`, `#538`. */
export function findById(
  tracks: TabletopTrack[],
  query: string
): TabletopTrack | undefined {
  const match = /^\s*(?:tta:|song_|#)?\s*(\d+)\s*$/i.exec(query);
  if (!match) return undefined;
  const number = parseInt(match[1], 10);
  return tracks.find((track) => track.number === number);
}

/** Rank tracks against a free-text query; best first. Empty query returns nothing. */
export function searchTracks(
  tracks: TabletopTrack[],
  query: string
): ScoredTrack[] {
  const q = normalizeName(query);
  if (!q) return [];
  const qTokens = q.split(" ");

  const hits: ScoredTrack[] = [];
  const fuzzy: ScoredTrack[] = [];

  for (const track of tracks) {
    const name = normalizeName(track.name);
    const haystack = normalizeName(
      [track.name, track.description ?? "", track.tags.join(" ")].join(" ")
    );
    if (name === q) {
      hits.push({ track, score: 100, match: "exact" });
    } else if (name.indexOf(q) === 0) {
      hits.push({ track, score: 80, match: "prefix" });
    } else if (qTokens.every((token) => haystack.indexOf(token) !== -1)) {
      hits.push({ track, score: 60, match: "tokens" });
    } else {
      const sim = similarity(q, name);
      if (sim >= FUZZY_THRESHOLD) {
        fuzzy.push({ track, score: Math.round(sim * 50), match: "fuzzy" });
      }
    }
  }

  const ranked = hits.length > 0 ? hits : fuzzy;
  return ranked.sort(
    (a, b) => b.score - a.score || a.track.number - b.track.number
  );
}

function suggestionsFor(tracks: TabletopTrack[], query: string): string[] {
  const q = normalizeName(query);
  return tracks
    .map((track) => ({
      name: track.name,
      sim: similarity(q, normalizeName(track.name)),
    }))
    .filter((entry) => entry.sim >= 0.4)
    .sort((a, b) => b.sim - a.sim)
    .slice(0, 3)
    .map((entry) => entry.name);
}

/**
 * Resolve a track id or name to exactly one track.
 *
 * Order: id forms, exact name (case/punctuation-insensitive), name prefix,
 * all query words present, then typo-tolerant. Throws if nothing matches or
 * if several tracks tie at the best level.
 */
export function resolveTrack(
  tracks: TabletopTrack[],
  idOrName: string
): TabletopTrack {
  if (typeof idOrName !== "string" || idOrName.trim() === "") {
    throw new InvalidArgumentError("A track id or name is required");
  }

  const byId = findById(tracks, idOrName);
  if (byId) return byId;
  // A purely numeric query that is not in the catalog is an unknown id, not a name
  if (/^\s*(?:tta:|song_|#)?\s*\d+\s*$/i.test(idOrName)) {
    throw new TrackNotFoundError(idOrName);
  }

  const ranked = searchTracks(tracks, idOrName);
  if (ranked.length === 0) {
    throw new TrackNotFoundError(idOrName, suggestionsFor(tracks, idOrName));
  }

  const best = ranked[0];
  const tied = ranked.filter((entry) => entry.score === best.score);

  if (best.match === "fuzzy") {
    const runnerUp = ranked[1];
    if (!runnerUp || (best.score - runnerUp.score) / 50 >= FUZZY_MARGIN) {
      return best.track;
    }
  } else if (tied.length === 1) {
    return best.track;
  }

  throw new AmbiguousTrackError(
    idOrName,
    (tied.length > 1 ? tied : ranked).slice(0, 5).map((entry) => entry.track.name)
  );
}
