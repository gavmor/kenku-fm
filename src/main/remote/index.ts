import { PlayerManager } from "../managers/PlayerManager";
import { registerMcp } from "./mcp";
import { registerTabletopAudio } from "./tabletopaudio";
import { playUrlRoute } from "./tabletopaudio/routes";
import { harnessRoutes } from "./routes/harness";
import { get as playlistGet } from "./routes/playlist";
import { play as playlistPlay } from "./routes/playlist/play";
import {
  getPlayerPlayback,
  playback as playlistPlayback,
} from "./routes/playlist/playback";
import { get as soundboardGet } from "./routes/soundboard";
import { play as soundboardPlay } from "./routes/soundboard/play";
import { stop as soundboardStop } from "./routes/soundboard/stop";
import { playback as soundboardPlayback } from "./routes/soundboard/playback";

export type ReplyError = {
  statusCode: number;
  error: string;
  message: string;
};

export const VIEW_ERROR: ReplyError = {
  statusCode: 503,
  error: "Service Unavailable",
  message: "Unable to connect to Kenku FM",
};

export function registerRemote(manager: PlayerManager) {
  // Registered first so the optional bearer-token guard covers every route,
  // including /v1/* and /mcp.
  const tabletopService = registerTabletopAudio(manager);
  manager.fastify.register(playUrlRoute(tabletopService), {
    prefix: "/v1/play/url",
  });
  manager.fastify.register(harnessRoutes(() => manager.harnessManager), {
    prefix: "/v1/harness",
  });
  registerMcp(manager.fastify, tabletopService, () =>
    getPlayerPlayback(manager)
  );
  manager.fastify.register(playlistGet(manager), {
    prefix: "/v1/playlist",
  });
  manager.fastify.register(playlistPlay(manager), {
    prefix: "/v1/playlist/play",
  });
  manager.fastify.register(playlistPlayback(manager), {
    prefix: "/v1/playlist/playback",
  });
  manager.fastify.register(soundboardGet(manager), {
    prefix: "/v1/soundboard",
  });
  manager.fastify.register(soundboardPlay(manager), {
    prefix: "/v1/soundboard/play",
  });
  manager.fastify.register(soundboardStop(manager), {
    prefix: "/v1/soundboard/stop",
  });
  manager.fastify.register(soundboardPlayback(manager), {
    prefix: "/v1/soundboard/playback",
  });
}
