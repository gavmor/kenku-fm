import { createHash } from "crypto";
import { findPlayerScriptUrl, parseSongList } from "./catalog";
import {
  CatalogFetchError,
  InvalidArgumentError,
  StreamNotPermittedError,
} from "./errors";
import { REFERER_PERMISSION_ENV } from "./permission";
import { resolveTrack, searchTracks } from "./resolve";
import {
  PlaybackSink,
  SITE_URL,
  STREAM_HOST,
  TabletopCatalog,
  TabletopTrack,
} from "./types";

export const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_TIMEOUT_MS = 10000;
const RETRY_AFTER_FAILURE_MS = 60 * 1000;
export const DEFAULT_USER_AGENT =
  "KenkuFM-TabletopAudio/1.0 (+https://github.com/gavmor/kenku-fm; personal, non-commercial playback; single catalog fetch per day)";

export interface PlayedUrlTrack {
  id: string;
  name: string;
  url: string;
}

export type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal }
) => Promise<{
  ok: boolean;
  status: number;
  statusText: string;
  text(): Promise<string>;
}>;

export interface TabletopAudioOptions {
  sink: PlaybackSink;
  /**
   * `sounds.tabletopaudio.com` rejects requests whose Referer is not
   * tabletopaudio.com (recon, docs/tabletopaudio-notes.md section 3.3).
   * Sending that Referer works around the site's hot-link protection, so
   * streaming stays off until the operator opts in. Without it playTrack
   * refuses up front instead of failing silently in the player with a 403.
   */
  streamRefererPermitted: boolean;
  /**
   * Allow http://127.0.0.1 and http://localhost URLs in playUrl (for local
   * testing / demos without weakening production https-only policy).
   */
  allowLocalhostHttp?: boolean;
  fetch?: FetchLike;
  now?: () => number;
  ttlMs?: number;
  timeoutMs?: number;
  userAgent?: string;
  siteUrl?: string;
}

export interface ListTracksOptions {
  /** Free-text filter (name, fuzzy). Omit for the whole catalog. */
  query?: string;
  limit?: number;
  /** Bypass the cache and re-read the site. */
  refresh?: boolean;
}

export class TabletopAudio {
  private readonly sink: PlaybackSink;
  private readonly streamRefererPermitted: boolean;
  private readonly allowLocalhostHttp: boolean;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly timeoutMs: number;
  private readonly userAgent: string;
  private readonly siteUrl: string;

  private catalog?: TabletopCatalog;
  private inFlight?: Promise<TabletopCatalog>;
  private lastFailureAt?: number;

  constructor(options: TabletopAudioOptions) {
    this.sink = options.sink;
    this.streamRefererPermitted = options.streamRefererPermitted;
    this.allowLocalhostHttp = options.allowLocalhostHttp === true;
    this.fetchImpl = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.siteUrl = options.siteUrl ?? SITE_URL;
  }

  /** The (cached) catalog, optionally filtered by a fuzzy name query. */
  async listTracks(options: ListTracksOptions = {}): Promise<TabletopTrack[]> {
    const { tracks } = await this.getCatalog(options.refresh === true);
    let result = tracks;
    if (options.query !== undefined && options.query.trim() !== "") {
      result = searchTracks(tracks, options.query).map((hit) => hit.track);
    }
    if (options.limit !== undefined) {
      if (!Number.isInteger(options.limit) || options.limit < 1) {
        throw new InvalidArgumentError("limit must be a positive integer");
      }
      result = result.slice(0, options.limit);
    }
    return result;
  }

  /** Resolve an id (`tta:538`, `song_538`, `538`) or a name and start streaming it. */
  async playTrack(idOrName: string): Promise<TabletopTrack> {
    const { tracks } = await this.getCatalog(false);
    const track = resolveTrack(tracks, idOrName);

    if (!this.streamRefererPermitted) {
      throw new StreamNotPermittedError(
        `Streaming "${track.name}" needs the tabletopaudio.com Referer, which works around the site's hot-link protection. ` +
          `Get the site owner's permission (gm@tabletopaudio.com), then set ${REFERER_PERMISSION_ENV}=1.`
      );
    }

    await this.sink.play({
      id: track.id,
      title: `${track.name} · ${track.artist}`,
      url: track.url,
    });
    return track;
  }

  /**
   * Stream an arbitrary audio URL through the Kenku FM player (Howler).
   * Restricted to https: by default (RFC 0001 §7 rule 5); TabletopAudio stream
   * URLs still enforce the same hot-link opt-in guard as `playTrack`.
   */
  async playUrl(rawUrl: string, title?: string): Promise<PlayedUrlTrack> {
    if (typeof rawUrl !== "string" || rawUrl.trim() === "") {
      throw new InvalidArgumentError("A non-empty audio URL is required");
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      throw new InvalidArgumentError(`Invalid URL: ${rawUrl}`);
    }
    const isLocalhostHttp =
      this.allowLocalhostHttp &&
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
    if (parsed.protocol !== "https:" && !isLocalhostHttp) {
      throw new InvalidArgumentError("Only https:// audio URLs are permitted");
    }
    if (parsed.hostname === STREAM_HOST && !this.streamRefererPermitted) {
      throw new StreamNotPermittedError(
        `Streaming from ${STREAM_HOST} needs the tabletopaudio.com Referer, which works around the site's hot-link protection. ` +
          `Get the site owner's permission (gm@tabletopaudio.com), then set ${REFERER_PERMISSION_ENV}=1.`
      );
    }

    const normalizedUrl = parsed.toString();
    const digest = createHash("sha1").update(normalizedUrl).digest("hex").slice(0, 12);
    const id = `url:${digest}`;
    const fallbackName =
      decodeURIComponent(parsed.pathname.split("/").filter(Boolean).pop() || "") ||
      parsed.hostname;
    const name = title?.trim() || fallbackName;

    await this.sink.play({ id, title: name, url: normalizedUrl });
    return { id, name, url: normalizedUrl };
  }

  async stop(): Promise<void> {
    await this.sink.stop();
  }

  /** Volume is 0..1; out-of-range values are clamped, non-numbers rejected. */
  async setVolume(volume: number): Promise<number> {
    if (typeof volume !== "number" || !Number.isFinite(volume)) {
      throw new InvalidArgumentError("volume must be a finite number");
    }
    const clamped = Math.min(1, Math.max(0, volume));
    await this.sink.setVolume(clamped);
    return clamped;
  }

  private async getCatalog(refresh: boolean): Promise<TabletopCatalog> {
    const cached = this.catalog;
    const fresh = cached && this.now() - cached.fetchedAt < this.ttlMs;
    if (cached && fresh && !refresh) {
      return cached;
    }
    // After a failed refresh, keep serving the stale catalog for a while instead
    // of hitting a struggling site on every call.
    if (
      cached &&
      !refresh &&
      this.lastFailureAt !== undefined &&
      this.now() - this.lastFailureAt < RETRY_AFTER_FAILURE_MS
    ) {
      return cached;
    }
    if (!this.inFlight) {
      this.inFlight = this.fetchCatalog().then(
        (catalog) => {
          this.catalog = catalog;
          this.lastFailureAt = undefined;
          this.inFlight = undefined;
          return catalog;
        },
        (error) => {
          this.lastFailureAt = this.now();
          this.inFlight = undefined;
          throw error;
        }
      );
    }
    try {
      return await this.inFlight;
    } catch (error) {
      // Serve the last good catalog rather than lose playback to a flaky site,
      // but an explicit refresh should report the failure.
      if (cached && !refresh) {
        return cached;
      }
      throw error;
    }
  }

  private async fetchCatalog(): Promise<TabletopCatalog> {
    const html = await this.get(this.siteUrl, "text/html");
    const scriptUrl = findPlayerScriptUrl(html, this.siteUrl);
    const script = await this.get(scriptUrl, "application/javascript, */*");
    return { fetchedAt: this.now(), tracks: parseSongList(script) };
  }

  private async get(url: string, accept: string): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(url, {
        headers: { "User-Agent": this.userAgent, Accept: accept },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new CatalogFetchError(
          `TabletopAudio request failed: ${response.status} ${response.statusText} for ${url}`,
          response.status
        );
      }
      return await response.text();
    } catch (error) {
      if (error instanceof CatalogFetchError) {
        throw error;
      }
      if (controller.signal.aborted) {
        throw new CatalogFetchError(
          `TabletopAudio request timed out after ${this.timeoutMs} ms for ${url}`
        );
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new CatalogFetchError(
        `Unable to reach TabletopAudio (${url}): ${reason}`
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
