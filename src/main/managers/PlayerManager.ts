import { ipcMain, BrowserWindow, webContents } from "electron";
import Fastify, { FastifyInstance } from "fastify";
import { registerRemote } from "../remote";
import { TabletopAudioService } from "../remote/tabletopaudio/service";
import type { TabletopAudioSource } from "../remote/tabletopaudio/types";
import type { HarnessManager } from "../harness/HarnessManager";
import { getRemoteTabletopAudioSource } from "../tabletopaudio";

declare const PLAYER_WINDOW_WEBPACK_ENTRY: string;
declare const PLAYER_WINDOW_PRELOAD_WEBPACK_ENTRY: string;

export class PlayerManager {
  registeredViewId?: number;
  fastify: FastifyInstance | null = null;
  address = "127.0.0.1";
  port = "3333";
  /** TabletopAudio playback backend used by /v1/tabletopaudio/*, /mcp, and VoiceAgentHarness; attach with setTabletopAudioSource. */
  tabletopAudio: TabletopAudioSource | null = null;
  /** Shared TabletopAudioService so REST, WS, MCP, and the voice agent share identical state & broadcasts. */
  readonly tabletopService: TabletopAudioService;
  /** Voice harness manager used by /v1/harness and /v1/harness/events; attach with setHarnessManager. */
  harnessManager: HarnessManager | null = null;
  /** Optional bearer token for the remote API (opt-in via KENKU_FM_REMOTE_TOKEN). */
  authToken: string | undefined =
    process.env.KENKU_FM_REMOTE_TOKEN || undefined;

  constructor() {
    this.tabletopAudio = getRemoteTabletopAudioSource(this);
    this.tabletopService = new TabletopAudioService(() => this.tabletopAudio);
    ipcMain.on("PLAYER_GET_URL", this._handleGetURL);
    ipcMain.on("PLAYER_GET_PRELOAD_URL", this._handleGetPreloadURL);
    ipcMain.on("PLAYER_REGISTER_VIEW", this._handleRegisterView);
    ipcMain.on("PLAYER_START_REMOTE", this._handleStartRemote);
    ipcMain.on("PLAYER_STOP_REMOTE", this._handleStopRemote);

    if (process.env.KENKU_FM_REMOTE_AUTOSTART === "1") {
      this.startRemote(
        process.env.KENKU_FM_REMOTE_ADDRESS || this.address,
        process.env.KENKU_FM_REMOTE_PORT || this.port
      );
    }
  }

  destroy() {
    ipcMain.off("PLAYER_GET_URL", this._handleGetURL);
    ipcMain.off("PLAYER_GET_PRELOAD_URL", this._handleGetPreloadURL);
    ipcMain.off("PLAYER_REGISTER_VIEW", this._handleRegisterView);
    ipcMain.off("PLAYER_START_REMOTE", this._handleStartRemote);
    ipcMain.off("PLAYER_STOP_REMOTE", this._handleStopRemote);
    this.stopRemote();
  }

  setTabletopAudioSource(source: TabletopAudioSource | null) {
    this.tabletopAudio = source;
  }

  setHarnessManager(harness: HarnessManager | null) {
    this.harnessManager = harness;
  }

  getView() {
    if (this.registeredViewId) {
      return webContents.fromId(this.registeredViewId);
    }
  }

  startRemote(address: string, port: string) {
    this.address = address;
    this.port = port;

    this.fastify = Fastify();

    registerRemote(this);

    this.fastify.listen(this.port, this.address, (err) => {
      const windows = BrowserWindow.getAllWindows();
      if (err) {
        for (const window of windows) {
          window.webContents.send("ERROR", err.message);
        }
        this.stopRemote();
      } else {
        for (const window of windows) {
          window.webContents.send("PLAYER_REMOTE_ENABLED", true);
        }
      }
    });
  }

  stopRemote() {
    if (this.fastify) {
      this.fastify.close();
      this.fastify = null;

      const windows = BrowserWindow.getAllWindows();
      for (const window of windows) {
        window.webContents.send("PLAYER_REMOTE_ENABLED", false);
      }
    }
  }

  getRemoteInfo() {
    return `Running: ${this.fastify !== null}\nAddress: ${
      this.address
    }\nPort: ${this.port}`;
  }

  _handleStartRemote = (
    _: Electron.IpcMainEvent,
    address: string,
    port: string
  ) => this.startRemote(address, port);

  _handleStopRemote = () => this.stopRemote();

  _handleGetURL = (event: Electron.IpcMainEvent) => {
    event.returnValue = PLAYER_WINDOW_WEBPACK_ENTRY;
  };

  _handleGetPreloadURL = (event: Electron.IpcMainEvent) => {
    event.returnValue = PLAYER_WINDOW_PRELOAD_WEBPACK_ENTRY;
  };

  _handleRegisterView = (_: Electron.IpcMainEvent, viewId: number) => {
    this.registeredViewId = viewId;
  };
}
