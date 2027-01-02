/**
 * TabletopAudio remote-control API — shared types.
 *
 * The TabletopAudio *source* module (catalog fetch + streaming) is developed
 * separately. The remote API only depends on the narrow {@link TabletopAudioSource}
 * interface below; the source module (or a thin adapter around it) is attached
 * with `PlayerManager.setTabletopAudioSource(source)`.
 *
 * Source contract:
 *  - `listTracks()`        → every playable track (the API does the searching).
 *  - `playTrack(idOrName)` → starts streaming and resolves with the track that
 *                            was started. MUST reject with an error whose
 *                            `code` is `"TRACK_NOT_FOUND"` (or that is a
 *                            {@link TrackNotFoundError}) for an unknown track;
 *                            any other rejection is reported as a 502.
 *  - `stop()`              → stops playback.
 *  - `setVolume(n)`        → n is in 0..1 (same scale as `/v1/playlist/playback/volume`).
 *  - `getState?()`         → optional; authoritative state if the source tracks it.
 *  - `onStateChange?(cb)`  → optional; push notifications. Returns an unsubscribe fn.
 *
 * When `getState` / `onStateChange` are absent the API tracks state itself from
 * the commands it executes.
 */

export interface TabletopAudioTrack {
  /** Stable track id, e.g. "song_538" or "538". */
  id: string;
  /** Display name, e.g. "Wildwood Clan". */
  name: string;
  description?: string;
  tags?: string[];
  /** Stream URL (informational; the source owns playback). */
  url?: string;
}

export interface TabletopAudioState {
  playing: boolean;
  /** 0..1 */
  volume: number;
  /** The current track; null when nothing is playing (initially, or after stop). */
  track: TabletopAudioTrack | null;
}

export interface TabletopAudioSource {
  listTracks(): Promise<TabletopAudioTrack[]> | TabletopAudioTrack[];
  playTrack(idOrName: string): Promise<TabletopAudioTrack | void> | TabletopAudioTrack | void;
  playUrl?(url: string, title?: string): Promise<TabletopAudioTrack | void> | TabletopAudioTrack | void;
  stop(): Promise<void> | void;
  setVolume(volume: number): Promise<void> | void;
  getState?(): Promise<TabletopAudioState> | TabletopAudioState;
  onStateChange?(listener: (state: TabletopAudioState) => void): () => void;
}

/** Throw this (or an error with `code: "TRACK_NOT_FOUND"`) from a source for unknown tracks. */
export class TrackNotFoundError extends Error {
  code = "TRACK_NOT_FOUND";
  constructor(query: string) {
    super(`Track not found: ${query}`);
    // tsconfig has no explicit target (ES5); restore prototype chain for instanceof
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "TrackNotFoundError";
  }
}

/** Error carrying an HTTP status; serialised to the module-wide `ReplyError` shape. */
export class ApiError extends Error {
  constructor(
    public statusCode: number,
    public error: string,
    message: string
  ) {
    super(message);
    // tsconfig has no explicit target (ES5); restore prototype chain for instanceof & methods
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "ApiError";
  }

  toReply() {
    return {
      statusCode: this.statusCode,
      error: this.error,
      message: this.message,
    };
  }
}

export const notFound = (message: string) =>
  new ApiError(404, "Not Found", message);
export const badRequest = (message: string) =>
  new ApiError(400, "Bad Request", message);
export const forbidden = (message: string) =>
  new ApiError(403, "Forbidden", message);
export const conflict = (message: string) =>
  new ApiError(409, "Conflict", message);
export const unavailable = (message: string) =>
  new ApiError(503, "Service Unavailable", message);
export const badGateway = (message: string) =>
  new ApiError(502, "Bad Gateway", message);
