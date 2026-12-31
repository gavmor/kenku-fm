import { PlayerManager } from "../managers/PlayerManager";
import { PlayerUnavailableError } from "./errors";
import { PlaybackSink, PlayableTrack } from "./types";

/**
 * Plays through Kenku FM's existing playlist player (Howler, `html5: true`),
 * the same path URL tracks already use, so Discord broadcast, volume,
 * mute and the remote `/v1/playlist/playback` API all keep working.
 *
 * IPC is one-way: the player renderer applies the command. Playback errors
 * surface in the player's own snackbar, not here.
 */
export class PlayerManagerSink implements PlaybackSink {
  constructor(private readonly manager: PlayerManager) {}

  async play(track: PlayableTrack): Promise<void> {
    this.view().send("PLAYER_REMOTE_TABLETOPAUDIO_PLAY", track);
  }

  async stop(): Promise<void> {
    this.view().send("PLAYER_REMOTE_PLAYLIST_PLAYBACK_STOP");
  }

  async setVolume(volume: number): Promise<void> {
    this.view().send("PLAYER_REMOTE_PLAYLIST_PLAYBACK_VOLUME", volume);
  }

  private view() {
    const view = this.manager.getView();
    if (!view) {
      throw new PlayerUnavailableError(
        "Kenku FM player is not open; open the Kenku FM window and try again"
      );
    }
    return view;
  }
}
