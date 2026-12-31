import {
  ApiError,
  TabletopAudioSource,
  TabletopAudioState,
  TabletopAudioTrack,
  badGateway,
  badRequest,
  conflict,
  forbidden,
  notFound,
  unavailable,
} from "./types";

export type StateListener = (state: TabletopAudioState) => void;

/**
 * Transport-independent operations behind the HTTP routes, WebSocket messages,
 * and MCP tools, so validation, error mapping and state tracking exist once.
 */
export class TabletopAudioService {
  private state: TabletopAudioState = { playing: false, volume: 1, track: null };
  private listeners = new Set<StateListener>();
  private bound: TabletopAudioSource | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(private getSource: () => TabletopAudioSource | null | undefined) {}

  /** Resolve the source (it may be attached after the server started) and hook its pushes. */
  private source(): TabletopAudioSource {
    const source = this.getSource();
    if (!source) {
      throw unavailable("TabletopAudio source is not available");
    }
    if (source !== this.bound) {
      this.unsubscribe?.();
      this.bound = source;
      this.unsubscribe =
        source.onStateChange?.((state) => this.setState(state)) ?? null;
    }
    return source;
  }

  private async call<T>(fn: () => Promise<T> | T): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw toApiError(err);
    }
  }

  private setState(next: TabletopAudioState) {
    const changed = JSON.stringify(next) !== JSON.stringify(this.state);
    this.state = next;
    if (changed) {
      for (const listener of this.listeners) {
        listener(next);
      }
    }
  }

  /** Subscribe to state changes. Returns an unsubscribe function. */
  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose() {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.bound = null;
    this.listeners.clear();
  }

  /** All tracks, optionally filtered by a case-insensitive search over id, name, description and tags. */
  async listTracks(query?: string): Promise<TabletopAudioTrack[]> {
    const source = this.source();
    const all = await this.call(() => source.listTracks());
    const q = query?.trim().toLowerCase();
    return q
      ? all.filter((t) =>
          [t.id, t.name, t.description, ...(t.tags ?? [])]
            .filter((s): s is string => typeof s === "string")
            .some((s) => s.toLowerCase().includes(q))
        )
      : all;
  }

  /** Play by id or name. Unknown track → 404. */
  async play(request: {
    id?: string;
    name?: string;
  }): Promise<TabletopAudioState> {
    const key = (request.id ?? request.name)?.trim();
    if (!key) {
      throw badRequest("Provide a track `id` or `name`");
    }
    const source = this.source();
    const started = await this.call(() => source.playTrack(key));
    const track = started || (await this.findTrack(source, key));
    const state = await this.refresh(source, {
      ...this.state,
      playing: true,
      track,
    });
    return state;
  }

  /** Play an arbitrary audio URL through the player view (Howler). */
  async playUrl(request: {
    url?: string;
    title?: string;
  }): Promise<TabletopAudioState> {
    const url = request.url?.trim();
    if (!url) {
      throw badRequest("Provide a non-empty `url`");
    }
    const source = this.source();
    if (!source.playUrl) {
      throw unavailable("URL playback is not supported by the attached source");
    }
    const started = await this.call(() => source.playUrl!(url, request.title));
    const track: TabletopAudioTrack = started || {
      id: url,
      name: request.title?.trim() || url,
      url,
    };
    return this.refresh(source, {
      ...this.state,
      playing: true,
      track,
    });
  }

  async stop(): Promise<TabletopAudioState> {
    const source = this.source();
    await this.call(() => source.stop());
    return this.refresh(source, { ...this.state, playing: false, track: null });
  }

  async getVolume(): Promise<number> {
    return (await this.getState()).volume;
  }

  /** `volume` must be a finite number in 0..1. */
  async setVolume(volume: unknown): Promise<number> {
    if (
      typeof volume !== "number" ||
      !Number.isFinite(volume) ||
      volume < 0 ||
      volume > 1
    ) {
      throw badRequest("`volume` must be a number between 0 and 1");
    }
    const source = this.source();
    await this.call(() => source.setVolume(volume));
    return (await this.refresh(source, { ...this.state, volume })).volume;
  }

  async getState(): Promise<TabletopAudioState> {
    const source = this.source();
    if (source.getState) {
      const state = await this.call(() => source.getState!());
      this.setState(state);
    }
    return this.state;
  }

  /** Prefer the source's own state when it has one; otherwise trust what we just did. */
  private async refresh(
    source: TabletopAudioSource,
    expected: TabletopAudioState
  ): Promise<TabletopAudioState> {
    if (source.getState) {
      expected = await this.call(() => source.getState!());
    }
    this.setState(expected);
    return this.state;
  }

  private async findTrack(
    source: TabletopAudioSource,
    key: string
  ): Promise<TabletopAudioTrack> {
    const k = key.toLowerCase();
    try {
      const all = await source.listTracks();
      const hit = all.find(
        (t) => t.id.toLowerCase() === k || t.name.toLowerCase() === k
      );
      if (hit) return hit;
    } catch {
      // fall through: playback already started, state just lacks metadata
    }
    return { id: key, name: key };
  }
}

/** Map anything a source can throw onto an HTTP-shaped error. */
export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  const e = err as { code?: string; name?: string; message?: string };
  if (e?.code === "TRACK_NOT_FOUND" || e?.name === "TrackNotFoundError") {
    return notFound(e.message || "Track not found");
  }
  if (e?.code === "INVALID_ARGUMENT" || e?.name === "InvalidArgumentError") {
    return badRequest(e.message || "Invalid argument");
  }
  if (
    e?.code === "STREAM_NOT_PERMITTED" ||
    e?.name === "StreamNotPermittedError"
  ) {
    return forbidden(e.message || "Streaming is not permitted");
  }
  if (e?.code === "TRACK_AMBIGUOUS" || e?.name === "AmbiguousTrackError") {
    return conflict(e.message || "Track query matched multiple tracks");
  }
  if (
    e?.code === "PLAYER_UNAVAILABLE" ||
    e?.name === "PlayerUnavailableError"
  ) {
    return unavailable(e.message || "Kenku FM player is not available");
  }
  return badGateway(e?.message || "TabletopAudio source error");
}
