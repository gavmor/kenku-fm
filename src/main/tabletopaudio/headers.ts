import { STREAM_HOST } from "./types";

const REFERER = "https://tabletopaudio.com/";

/**
 * Host-scoped header rule for `onBeforeSendHeaders`.
 *
 * Adds `Referer: https://tabletopaudio.com/` to https requests for the
 * TabletopAudio stream host and to nothing else. Does nothing unless the
 * operator opted in (see TabletopAudioOptions.streamRefererPermitted).
 */
export function applyTabletopAudioHeaders(
  url: string,
  headers: Record<string, string>,
  permitted: boolean
): Record<string, string> {
  if (!permitted) {
    return headers;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return headers;
  }
  if (parsed.protocol === "https:" && parsed.hostname === STREAM_HOST) {
    headers["Referer"] = REFERER;
  }
  return headers;
}
