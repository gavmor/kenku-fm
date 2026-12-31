import { IncomingMessage } from "http";
import { FastifyInstance } from "fastify";
import { WebSocket, WebSocketServer } from "ws";

import { TabletopAudioService, toApiError } from "./service";
import { TabletopAudioState } from "./types";
import { isAuthorized } from "./auth";

/**
 * TabletopAudio WebSocket endpoint: `ws://<address>:<port>/v1/tabletopaudio/ws`
 * (same server and port as the HTTP API; no second listener).
 *
 * Messages are JSON text frames. Each client request may carry a `requestId`
 * (any string/number) that is echoed on its reply.
 *
 * Client → server                               Server → client (reply)
 *   { type: "list_tracks", query?, limit? }      { type: "tracks", tracks: Track[], total }
 *   { type: "play", id? | name? }                { type: "state", state: State }
 *   { type: "stop" }                             { type: "state", state: State }
 *   { type: "get_volume" }                       { type: "volume", volume }
 *   { type: "set_volume", volume: 0..1 }         { type: "volume", volume }
 *   { type: "get_state" }                        { type: "state", state: State }
 *
 * Failures are replied as { type: "error", statusCode, error, message }, using
 * the same codes as the HTTP routes (400/404/502/503).
 *
 * Server push: whenever the playback state changes (from any client, an HTTP
 * call, or the source itself) every connected socket receives
 *   { type: "state", state: State }          (no requestId)
 * and a new connection immediately receives the current state once.
 *
 * Track and State are defined in ./routes.ts.
 */

type Incoming = {
  type?: string;
  requestId?: string | number;
  id?: string;
  name?: string;
  url?: string;
  title?: string;
  query?: string;
  limit?: number;
  volume?: unknown;
};

export const WS_PATH = "/v1/tabletopaudio/ws";

export function registerTabletopAudioWebSocket(
  fastify: FastifyInstance,
  service: TabletopAudioService,
  getToken: () => string | undefined
) {
  const wss = new WebSocketServer({ noServer: true });

  const onUpgrade = (
    request: IncomingMessage,
    socket: import("stream").Duplex,
    head: Buffer
  ) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== WS_PATH) {
      // The remote API serves no other WebSocket endpoints.
      socket.destroy();
      return;
    }
    if (!isAuthorized(request.headers.authorization, getToken(), url)) {
      socket.write(
        "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
      );
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) =>
      wss.emit("connection", ws, request)
    );
  };
  fastify.server.on("upgrade", onUpgrade);

  const broadcast = (state: TabletopAudioState) => {
    const frame = JSON.stringify({ type: "state", state });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) client.send(frame);
    }
  };
  const unsubscribe = service.subscribe(broadcast);

  wss.on("connection", (ws) => {
    // Greet with the current state (best effort: the source may be absent).
    service
      .getState()
      .then((state) => send(ws, { type: "state", state }))
      .catch((): void => undefined);

    ws.on("message", async (data) => {
      let msg: Incoming;
      try {
        msg = JSON.parse(data.toString());
        if (typeof msg !== "object" || msg === null) throw new Error();
      } catch {
        send(ws, errorFrame(400, "Bad Request", "Message must be a JSON object"));
        return;
      }
      const reply = await handle(service, msg);
      send(
        ws,
        msg.requestId === undefined ? reply : { ...reply, requestId: msg.requestId }
      );
    });
  });

  fastify.addHook("onClose", (_instance, done) => {
    fastify.server.off("upgrade", onUpgrade);
    unsubscribe();
    service.dispose();
    for (const client of wss.clients) client.terminate();
    wss.close(() => done());
  });
}

async function handle(
  service: TabletopAudioService,
  msg: Incoming
): Promise<Record<string, unknown>> {
  try {
    switch (msg.type) {
      case "list_tracks": {
        const all = await service.listTracks(msg.query);
        const limit =
          typeof msg.limit === "number" && msg.limit > 0 ? msg.limit : undefined;
        return {
          type: "tracks",
          tracks: limit ? all.slice(0, limit) : all,
          total: all.length,
        };
      }
      case "play":
        return { type: "state", state: await service.play(msg) };
      case "play_url":
        return { type: "state", state: await service.playUrl(msg) };
      case "stop":
        return { type: "state", state: await service.stop() };
      case "get_volume":
        return { type: "volume", volume: await service.getVolume() };
      case "set_volume":
        return { type: "volume", volume: await service.setVolume(msg.volume) };
      case "get_state":
        return { type: "state", state: await service.getState() };
      default:
        return errorFrame(
          400,
          "Bad Request",
          `Unknown message type: ${String(msg.type)}`
        );
    }
  } catch (err) {
    const e = toApiError(err);
    return errorFrame(e.statusCode, e.error, e.message);
  }
}

const errorFrame = (statusCode: number, error: string, message: string) => ({
  type: "error",
  statusCode,
  error,
  message,
});

function send(ws: WebSocket, payload: unknown) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
}
