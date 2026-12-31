# End-to-End Verification & Demo Log

Verified against the real Electron app running headless on Linux (`xvfb-run -a -s "-screen 0 1280x800x24" yarn start`) with `KENKU_FM_REMOTE_AUTOSTART=1 KENKU_FM_ALLOW_LOCALHOST_URL=1` and driven by [`scripts/demo/e2e-demo.mjs`](../scripts/demo/e2e-demo.mjs).

## Screenshots

1. **Initial headless boot** (`xvfb-run -a -s "-screen 0 1280x800x24" yarn start`):
   ![Initial Kenku FM app](./screenshots/01-initial-app.png)
2. **Track A playing via REST `PUT /v1/play/url`** — notice the active speaker indicator on the `Kenku Player` tab, `TabletopAudio` playlist, `Tavern Hearth (Demo)` loaded with real duration (`-0:15`):
   ![Playing Track A via REST](./screenshots/02-playing-via-rest.png)
3. **Switched to Track B + volume 0.42 via Streamable HTTP MCP `/mcp`** — `Spectral Library (Demo)` active in the player view, volume slider moved to 42%:
   ![Switched to Track B via MCP](./screenshots/03-switched-via-mcp.png)

## Real Audio Path Verified

- REST (`PUT /v1/play/url`, `POST /v1/tabletopaudio/play`) and MCP (`/mcp`) both call `TabletopAudioService` → `TabletopAudio` → `PlayerManagerSink`.
- `PlayerManagerSink` sends IPC `PLAYER_REMOTE_TABLETOPAUDIO_PLAY` to the Player `WebContentsView` (`src/player/features/playlists/PlaylistRemote.tsx`), which upserts the track into the reserved `tabletopaudio` playlist and calls `usePlaylistPlayback.play(track)` (`new Howl({ src: track.url, html5: true })`).
- Chromium/Howler fetched both audio streams (`GET /tavern-hearth.wav`, `GET /spectral-library.wav`), decoded their 15 s duration, triggered `BROWSER_VIEW_MEDIA_STARTED_PLAYING` (tab speaker icon), and updated live player playback (`GET /v1/playlist/playback`).
- The Player `WebContentsView` is captured automatically on `BROWSER_VIEW_LOADED` (`src/preload.ts:49`) via `AUDIO_CAPTURE_START_BROWSER_VIEW_STREAM` → `AudioCaptureManagerMain` → `prism.opus.Encoder` → `PlaybackManager` (`streamStart`) → `DiscordBroadcast.audioPlayer.play(resource)`.
- **Environment limits (not fabricated):** This headless Linux VM has no Discord bot token and no ALSA/PulseAudio output sink, so Discord voice channel transmission was not exercised live and Chromium's playback clock did not advance past `0s` without an output sink.

## Transcript (verbatim output from `node scripts/demo/e2e-demo.mjs`)

```text
=== 1. Waiting for Kenku FM remote server at http://127.0.0.1:3333 ===

=== 2. GET /v1/tabletopaudio/state ===
HTTP 200: {"playing":false,"volume":1,"track":null}

=== 3. GET /v1/tabletopaudio/tracks?limit=5 ===
HTTP 200: {"tracks":[{"id":"tta:1","name":"The Inner Core","tags":[],"url":"https://sounds.tabletopaudio.com/1_The_Inner_Core.mp3"},{"id":"tta:2","name":"Bubbling Pools","tags":[],"url":"https://sounds.tabletopaudio.com/2_Bubbling_Pools.mp3"},{"id":"tta:3","name":"March of the Faithful","tags":[],"url":"https://sounds.tabletopaudio.com/3_The_March_of_the_Faithful.mp3"},{"id":"tta:4","name":"Solemn Vow","tags":[],"url":"https://sounds.tabletopaudio.com/4_Solemn_Vow-a.mp3"},{"id":"tta:5","name":"Desert Bazaar","tags":[],"url":"https://sounds.tabletopaudio.com/5_Desert_Bazaar.mp3"}],"total":539}

=== 4. Play Track A via REST PUT /v1/play/url ===
HTTP 200: {"playing":true,"volume":1,"track":{"id":"url:437835cd407f","name":"Tavern Hearth (Demo)","url":"http://127.0.0.1:37155/tavern-hearth.wav"}}
Real Player view (Howler) confirmed Track A: {"playing":true,"volume":1,"muted":false,"shuffle":false,"repeat":"playlist","track":{"id":"url:437835cd407f","url":"http://127.0.0.1:37155/tavern-hearth.wav","title":"Tavern Hearth (Demo)","progress":0,"duration":15},"playlist":{"id":"tabletopaudio","title":"TabletopAudio"}}
Howler playback progress check: 0s -> 0s (duration 15s)
[screenshot] saved docs/screenshots/02-playing-via-rest.png

=== 5. Connect real MCP client to /mcp ===
MCP tools: [
  'tabletop_search',
  'play_track',
  'play_url',
  'stop',
  'set_volume',
  'now_playing'
]

=== 6. MCP tabletop_search (query: 'library', limit: 3) ===
tabletop_search (isError=false): {
  "tracks": [
    {
      "id": "tta:73",
      "siteId": "song_73",
      "number": 73,
      "name": "Medieval Library",
      "tags": [],
      "url": "https://sounds.tabletopaudio.com/73_Medieval_Library.mp3",
      "artist": "Tabletop Audio"
    },
    {
      "id": "tta:539",
      "siteId": "song_539",
      "number": 539,
      "name": "Spectral Library",
      "tags": [],
      "url": "https://sounds.tabletopaudio.com/539_Spectral_Library.mp3",
      "artist": "Tabletop Audio"
    }
  ],
  "total": 2
}

=== 7. MCP play_track without Referer opt-in (must refuse) ===
play_track (isError=true): 403 Forbidden: Streaming "Wildwood Clan" needs the tabletopaudio.com Referer, which works around the site's hot-link protection. Get the site owner's permission (gm@tabletopaudio.com), then set KENKU_TABLETOPAUDIO_REFERER_OK=1.

=== 8. Switch to Track B via MCP play_url + set_volume(0.42) ===
MCP play_url: {
  "playing": true,
  "volume": 1,
  "track": {
    "id": "url:20329befdbd3",
    "name": "Spectral Library (Demo)",
    "url": "http://127.0.0.1:37155/spectral-library.wav"
  }
}
MCP set_volume: {
  "volume": 0.42
}
Real Player view (Howler) confirmed Track B: {"playing":true,"volume":0.42,"muted":false,"shuffle":false,"repeat":"playlist","track":{"id":"url:20329befdbd3","url":"http://127.0.0.1:37155/spectral-library.wav","title":"Spectral Library (Demo)","progress":0,"duration":15},"playlist":{"id":"tabletopaudio","title":"TabletopAudio"}}

=== 9. MCP now_playing (service state + live Howler state) ===
MCP now_playing: {
  "playing": true,
  "volume": 0.42,
  "track": {
    "id": "url:20329befdbd3",
    "name": "Spectral Library (Demo)",
    "url": "http://127.0.0.1:37155/spectral-library.wav"
  },
  "player": {
    "playing": true,
    "volume": 0.42,
    "muted": false,
    "shuffle": false,
    "repeat": "playlist",
    "track": {
      "id": "url:20329befdbd3",
      "url": "http://127.0.0.1:37155/spectral-library.wav",
      "title": "Spectral Library (Demo)",
      "progress": 0,
      "duration": 15
    },
    "playlist": {
      "id": "tabletopaudio",
      "title": "TabletopAudio"
    }
  }
}
[screenshot] saved docs/screenshots/03-switched-via-mcp.png

=== 10. MCP stop ===
MCP stop: {
  "playing": false,
  "volume": 0.42,
  "track": null
}

=== Audio server requests received from Chromium/Howler ===
[ 'GET /tavern-hearth.wav', 'GET /spectral-library.wav' ]
```
