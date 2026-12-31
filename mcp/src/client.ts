/**
 * Minimal HTTP client for the Kenku FM remote API (`/v1/tabletopaudio/*`).
 * It only translates calls: validation, search and playback logic all live in
 * the app. Non-2xx responses become `KenkuApiError` carrying the API's own
 * `{ statusCode, error, message }` body.
 */

export const DEFAULT_URL = "http://127.0.0.1:3333";

export class KenkuApiError extends Error {
  constructor(
    message: string,
    readonly statusCode?: number
  ) {
    super(message);
    this.name = "KenkuApiError";
  }
}

export interface ClientOptions {
  /** Base URL of the Kenku FM remote, e.g. http://127.0.0.1:3333 */
  baseUrl?: string;
  /** Bearer token, if the app was started with KENKU_FM_REMOTE_TOKEN. */
  token?: string;
  /** Request timeout in ms (default 10000). */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export function clientOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): ClientOptions {
  return {
    baseUrl: env.KENKU_FM_URL || DEFAULT_URL,
    token: env.KENKU_FM_REMOTE_TOKEN || undefined,
  };
}

export class KenkuClient {
  private readonly base: string;
  private readonly token?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: ClientOptions = {}) {
    this.base = (opts.baseUrl || DEFAULT_URL).replace(/\/+$/, "") + "/v1/tabletopaudio";
    this.token = opts.token;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  listTracks(query?: string, limit?: number): Promise<unknown> {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    if (limit !== undefined) params.set("limit", String(limit));
    const qs = params.toString();
    return this.request("GET", "/tracks" + (qs ? `?${qs}` : ""));
  }

  play(target: { id?: string; name?: string }): Promise<unknown> {
    const body: Record<string, string> = {};
    if (target.id) body.id = target.id;
    if (target.name) body.name = target.name;
    return this.request("POST", "/play", body);
  }

  stop(): Promise<unknown> {
    return this.request("POST", "/stop");
  }

  setVolume(volume: number): Promise<unknown> {
    return this.request("PUT", "/volume", { volume });
  }

  getState(): Promise<unknown> {
    return this.request("GET", "/state");
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.token) headers.authorization = `Bearer ${this.token}`;

    let res: Response;
    try {
      res = await this.fetchImpl(this.base + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const reason =
        err instanceof Error ? (err.cause instanceof Error ? err.cause.message : err.message) : String(err);
      throw new KenkuApiError(`Cannot reach Kenku FM at ${this.base}: ${reason}`);
    }

    const text = await res.text();
    let data: unknown = undefined;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!res.ok) {
      const message =
        data && typeof data === "object" && "message" in data
          ? String((data as { message: unknown }).message)
          : typeof data === "string" && data
            ? data
            : res.statusText;
      throw new KenkuApiError(`Kenku FM API ${method} ${path} failed (${res.status}): ${message}`, res.status);
    }
    return data;
  }
}
