import { PlayerManager } from "../managers/PlayerManager";
import { PlayerManagerSink } from "./PlayerManagerSink";
import { isStreamRefererPermitted } from "./permission";
import { TabletopAudio } from "./service";

export * from "./errors";
export * from "./types";
export { TabletopAudio } from "./service";
export { applyTabletopAudioHeaders } from "./headers";
export { isStreamRefererPermitted, REFERER_PERMISSION_ENV } from "./permission";

let instance: TabletopAudio | undefined;

/**
 * The shared TabletopAudio source: `listTracks()`, `playTrack(idOrName)`,
 * `stop()`, `setVolume(n)`. Remote API and MCP layers call this.
 */
export function getTabletopAudio(manager: PlayerManager): TabletopAudio {
  if (!instance) {
    instance = new TabletopAudio({
      sink: new PlayerManagerSink(manager),
      streamRefererPermitted: isStreamRefererPermitted(),
    });
  }
  return instance;
}
