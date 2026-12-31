/** Environment switch for the hot-link Referer; see docs/tabletopaudio.md. */
export const REFERER_PERMISSION_ENV = "KENKU_TABLETOPAUDIO_REFERER_OK";

/**
 * True when the operator has opted in to sending the tabletopaudio.com Referer
 * to sounds.tabletopaudio.com. Kept electron-free so tests can import it.
 */
export function isStreamRefererPermitted(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env[REFERER_PERMISSION_ENV] === "1";
}
