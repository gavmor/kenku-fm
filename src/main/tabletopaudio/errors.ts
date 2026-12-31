export type TabletopAudioErrorCode =
  | "CATALOG_FETCH_FAILED"
  | "CATALOG_FORMAT_CHANGED"
  | "TRACK_NOT_FOUND"
  | "TRACK_AMBIGUOUS"
  | "STREAM_NOT_PERMITTED"
  | "PLAYER_UNAVAILABLE"
  | "INVALID_ARGUMENT";

/** Base class for every error the TabletopAudio module throws on purpose. */
export class TabletopAudioError extends Error {
  readonly code: TabletopAudioErrorCode;

  constructor(code: TabletopAudioErrorCode, message: string) {
    super(message);
    // tsconfig has no explicit target, so restore the prototype chain for instanceof
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = new.target.name;
    this.code = code;
  }
}

export class CatalogFetchError extends TabletopAudioError {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super("CATALOG_FETCH_FAILED", message);
    this.status = status;
  }
}

/** The site's catalog no longer looks like what the parser was written against. */
export class CatalogFormatError extends TabletopAudioError {
  constructor(message: string) {
    super("CATALOG_FORMAT_CHANGED", message);
  }
}

export class TrackNotFoundError extends TabletopAudioError {
  readonly query: string;
  readonly suggestions: string[];
  constructor(query: string, suggestions: string[] = []) {
    super(
      "TRACK_NOT_FOUND",
      suggestions.length > 0
        ? `No TabletopAudio track matches "${query}". Did you mean: ${suggestions.join(
            ", "
          )}?`
        : `No TabletopAudio track matches "${query}".`
    );
    this.query = query;
    this.suggestions = suggestions;
  }
}

export class AmbiguousTrackError extends TabletopAudioError {
  readonly query: string;
  readonly candidates: string[];
  constructor(query: string, candidates: string[]) {
    super(
      "TRACK_AMBIGUOUS",
      `"${query}" matches several TabletopAudio tracks: ${candidates.join(
        ", "
      )}. Use a more specific name or the track id.`
    );
    this.query = query;
    this.candidates = candidates;
  }
}

/** Streaming is blocked until the operator explicitly allows the hot-link Referer. */
export class StreamNotPermittedError extends TabletopAudioError {
  constructor(message: string) {
    super("STREAM_NOT_PERMITTED", message);
  }
}

export class PlayerUnavailableError extends TabletopAudioError {
  constructor(message = "Kenku FM player is not available") {
    super("PLAYER_UNAVAILABLE", message);
  }
}

export class InvalidArgumentError extends TabletopAudioError {
  constructor(message: string) {
    super("INVALID_ARGUMENT", message);
  }
}
