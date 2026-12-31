import { BrowserWindow, ipcMain } from "electron";
import { BrowserViewManagerMain } from "./BrowserViewManagerMain";
import { PlaybackManager } from "./PlaybackManager";
import { PlayerManager } from "./PlayerManager";
import { WindowManager } from "./WindowManager";
import { HarnessManager } from "../harness/HarnessManager";
import { VoiceAgentHarness } from "../harness/agent/VoiceAgentHarness";
import { getPlayerPlayback } from "../remote/routes/playlist/playback";
import type { HarnessConfig } from "../../types/harness";

export class SessionManager {
  private window: BrowserWindow;
  private playbackManager: PlaybackManager;
  private playerManager: PlayerManager;
  private viewManager: BrowserViewManagerMain;
  private windowManager: WindowManager;
  private harnessManager: HarnessManager;
  private agentHarness: VoiceAgentHarness;
  private unsubscribeHarnessEvents: () => void;

  constructor(window: BrowserWindow) {
    this.window = window;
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
    this.agentHarness = new VoiceAgentHarness({
      manager: this.harnessManager,
      service: this.playerManager.tabletopService,
      sendTextMessage: (channelId, content) =>
        this.playbackManager.discord.sendTextMessage(channelId, content),
      getLivePlayback: () => getPlayerPlayback(this.playerManager),
    });
    this.playerManager.setHarnessManager(this.harnessManager);

    this.unsubscribeHarnessEvents = this.harnessManager.subscribe((event) => {
      if (!this.window.isDestroyed()) {
        this.window.webContents.send("HARNESS_EVENT", event);
      }
    });

    ipcMain.handle("HARNESS_GET_STATE", () => ({
      config: this.harnessManager.getConfig(),
      state: this.harnessManager.getState(),
    }));
    ipcMain.handle(
      "HARNESS_UPDATE_CONFIG",
      (_event, patch: Partial<HarnessConfig>) =>
        this.harnessManager.updateConfig(patch)
    );
    ipcMain.handle(
      "HARNESS_SET_SECRET",
      (_event, key: string, value: string) => {
        this.harnessManager.secrets.setSecret(key, value);
        return this.harnessManager.secrets.hasSecret(key);
      }
    );
    ipcMain.handle("HARNESS_HAS_SECRET", (_event, ref: string) =>
      this.harnessManager.secrets.hasSecret(ref)
    );
  }

  destroy() {
    ipcMain.removeHandler("HARNESS_GET_STATE");
    ipcMain.removeHandler("HARNESS_UPDATE_CONFIG");
    ipcMain.removeHandler("HARNESS_SET_SECRET");
    ipcMain.removeHandler("HARNESS_HAS_SECRET");
    this.unsubscribeHarnessEvents();
    this.agentHarness.abortAll();
    this.harnessManager.destroy();
    this.playbackManager.destroy();
    this.viewManager.destroy();
    this.windowManager.destroy();
    this.playerManager.destroy();
  }
}
