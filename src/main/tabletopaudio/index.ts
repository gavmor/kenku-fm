import type { PlayerManager } from "../managers/PlayerManager";
import type { TabletopAudioSource } from "../remote/tabletopaudio/types";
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

/**
 * Adapts the shared source to the narrow interface the remote API expects
 * (`TabletopAudioSource`): same calls, but `setVolume` resolves with nothing.
 */
export function getRemoteTabletopAudioSource(
  manager: PlayerManager
): TabletopAudioSource {
  const tta = getTabletopAudio(manager);
  return {
    listTracks: () => tta.listTracks(),
    playTrack: (idOrName) => tta.playTrack(idOrName),
    stop: () => tta.stop(),
    setVolume: async (volume) => {
      await tta.setVolume(volume);
    },
  };
}
