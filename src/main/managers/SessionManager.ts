import { BrowserWindow } from "electron";
import { BrowserViewManagerMain } from "./BrowserViewManagerMain";
import { PlaybackManager } from "./PlaybackManager";
import { PlayerManager } from "./PlayerManager";
import { WindowManager } from "./WindowManager";
import { HarnessManager } from "../harness/HarnessManager";
import { getPlayerPlayback } from "../remote/routes/playlist/playback";

export class SessionManager {
  private playbackManager: PlaybackManager;
  private playerManager: PlayerManager;
  private viewManager: BrowserViewManagerMain;
  private windowManager: WindowManager;
  private harnessManager: HarnessManager;

  constructor(window: BrowserWindow) {
    this.playbackManager = new PlaybackManager(window);
    this.viewManager = new BrowserViewManagerMain(window);
    this.windowManager = new WindowManager(window);
    this.playerManager = new PlayerManager();
    this.harnessManager = new HarnessManager({
      voiceHost: this.playbackManager.discord,
      ducker: {
        getVolume: async () => {
          const playback = await getPlayerPlayback(this.playerManager).catch(
            (): null => null
          );
          return playback?.volume ?? 1;
        },
        setVolume: async (volume: number) => {
          await this.playerManager.tabletopAudio?.setVolume(volume);
        },
      },
    });
    this.playerManager.setHarnessManager(this.harnessManager);
  }

  destroy() {
    this.harnessManager.destroy();
    this.playbackManager.destroy();
    this.viewManager.destroy();
    this.windowManager.destroy();
    this.playerManager.destroy();
  }
}
