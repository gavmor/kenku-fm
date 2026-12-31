import { PlayerManager } from "../managers/PlayerManager";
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
 * `playUrl(url, title?)`, `stop()`, `setVolume(n)`. Remote API and MCP layers call this.
 */
export function getTabletopAudio(manager: PlayerManager): TabletopAudio {
  if (!instance) {
    instance = new TabletopAudio({
      sink: new PlayerManagerSink(manager),
      streamRefererPermitted: isStreamRefererPermitted(),
      allowLocalhostHttp: process.env.KENKU_FM_ALLOW_LOCALHOST_URL === "1",
    });
  }
  return instance;
}

/**
 * Adapter implementing the remote API's `TabletopAudioSource` contract over
 * the shared `TabletopAudio` service (notably adapting `setVolume` to `void`).
 */
export function getRemoteTabletopAudioSource(
  manager: PlayerManager
): TabletopAudioSource {
  const source = getTabletopAudio(manager);
  return {
    listTracks: () => source.listTracks(),
    playTrack: (idOrName: string) => source.playTrack(idOrName),
    playUrl: (url: string, title?: string) => source.playUrl(url, title),
    stop: () => source.stop(),
    setVolume: async (volume: number) => {
      await source.setVolume(volume);
    },
  };
}
