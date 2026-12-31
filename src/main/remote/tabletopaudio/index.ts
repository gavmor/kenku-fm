import { FastifyInstance } from "fastify";

import { registerAuth } from "./auth";
import { tabletopAudioRoutes } from "./routes";
import { TabletopAudioService } from "./service";
import { TabletopAudioSource } from "./types";
import { registerTabletopAudioWebSocket } from "./ws";

export interface TabletopAudioHost {
  fastify: FastifyInstance;
  /** Late-bound: the source may be attached after the remote has started. */
  tabletopAudio?: TabletopAudioSource | null;
  /** Optional shared service instance (used so REST, WS, MCP, and VoiceAgentHarness share one state). */
  tabletopService?: TabletopAudioService;
  authToken?: string;
}

/**
 * Mounts the TabletopAudio HTTP routes (`/v1/tabletopaudio/*`) and WebSocket
 * (`/v1/tabletopaudio/ws`) on the existing remote server, and the optional
 * bearer-token guard. See routes.ts and ws.ts for the schema reference.
 */
export function registerTabletopAudio(host: TabletopAudioHost) {
  const service =
    host.tabletopService ?? new TabletopAudioService(() => host.tabletopAudio);
  const getToken = () => host.authToken;

  registerAuth(host.fastify, getToken);
  host.fastify.register(tabletopAudioRoutes(service), {
    prefix: "/v1/tabletopaudio",
  });
  registerTabletopAudioWebSocket(host.fastify, service, getToken);
  return service;
}
