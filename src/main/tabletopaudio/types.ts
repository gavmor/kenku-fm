export const SITE_URL = "https://tabletopaudio.com/";
export const STREAM_HOST = "sounds.tabletopaudio.com";
export const ATTRIBUTION = "Tabletop Audio (https://tabletopaudio.com)";

export interface TabletopTrack {
  /** Stable id used by this module and its callers: `tta:<site number>` */
  id: string;
  /** The site's own id, e.g. `song_538` */
  siteId: string;
  /** The site's sequence number */
  number: number;
  name: string;
  /**
   * Not available from the SongList source (it carries only title and file).
   * Reserved for a future HTML-card parser; always `[]` today.
   */
  tags: string[];
  description?: string;
  /** Direct https mp3 URL on sounds.tabletopaudio.com */
  url: string;
  artist: string;
}

export interface TabletopCatalog {
  fetchedAt: number;
  tracks: TabletopTrack[];
}

/** What the player needs to stream one track. */
export interface PlayableTrack {
  id: string;
  title: string;
  url: string;
}

/** Where resolved tracks go. The Electron implementation talks to the player renderer. */
export interface PlaybackSink {
  play(track: PlayableTrack): Promise<void>;
  stop(): Promise<void>;
  /** 0..1 */
  setVolume(volume: number): Promise<void>;
}
