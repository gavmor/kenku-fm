# Kenku FM × TabletopAudio — survey notes

Survey date: 2026-12-30 (site state as observed that day). Upstream commit surveyed: `dd534f1` (v1.5.5, `main`).

## 0. Fork status

- Target fork: **https://github.com/gavmor/kenku-fm** (parent `owlbear-rodeo/kenku-fm`).
- **NOT YET VERIFIED / CREATED.** The `gh` CLI in the worker environment hangs on every authenticated call (`gh api user` times out; `gh auth status` reports the token for `gavmor` as invalid). SSH auth to GitHub works (`ssh -T git@github.com` → "Hi gavmor!"), but SSH cannot create a fork. This note was written against a plain clone of upstream. Once `gh auth login` is fixed, run:
  `gh repo fork owlbear-rodeo/kenku-fm --clone=false && gh repo view gavmor/kenku-fm --json isFork,parent`
  then repoint `origin` at the fork and push this commit.

## 1. Build / run

| Item | Finding |
|---|---|
| Package manager | **Yarn 1.22** (`yarn.lock`; no package-lock). Host had yarn 1.22.22. |
| Node | No `.nvmrc`/`engines`. Host: Node v26.8.1, npm 11.19. Electron 37.6 (castlabs fork `electron-releases#37.6.0+wvcus`, Widevine). Pick a Node LTS compatible with electron-forge 7 for CI. |
| Install | `yarn install --frozen-lockfile --ignore-scripts` → exit 0 in ~26 s. Without `--ignore-scripts`, the castlabs Electron binary download runs (not exercised). |
| Typecheck | `npx tsc --noEmit -p .` → exit 0. |
| Dev run | `yarn start` (electron-forge + webpack). **Not run here**: the Electron binary was not downloaded (`--ignore-scripts`) and the host has no verified display. Headless would need `xvfb-run yarn start`; the app is GUI-only (no server mode). |
| Tests | None in repo (`package.json` has only `start/package/make/publish/lint`). |
| Lint | `yarn lint` (eslint). |

## 2. Existing primitives (paths relative to repo root)

### 2.1 Remote-control API (HTTP, Fastify) — `src/main/remote/`
- `src/main/managers/PlayerManager.ts` — owns the Fastify instance. Default **`127.0.0.1:3333`**, started/stopped from the UI (Settings → Remote) via IPC `PLAYER_START_REMOTE` / `PLAYER_STOP_REMOTE`. Address/port persisted in `src/renderer/features/settings/settingsSlice.ts` (`remoteEnabled`, `remoteAddress`, `remotePort`). `Fastify()` is created with no plugins: **no auth, no CORS, no TLS, no WebSocket**.
- `src/main/remote/index.ts` — `registerRemote()` mounts routes. Error shape `ReplyError {statusCode,error,message}`; `VIEW_ERROR` = 503 when no player view is registered.
- Routes (schemas via `@sinclair/typebox`):
  - `GET  /v1/playlist` → `PlaylistsReply` (`routes/playlist/index.ts`)
  - `PUT  /v1/playlist/play` body `{id}` — id may be a **playlist or track id** (`routes/playlist/play.ts`)
  - `GET  /v1/playlist/playback` → `PlaylistPlaybackReply`
  - `PUT  /v1/playlist/playback/{play,pause}`, `/mute {mute}`, `/volume {volume 0..1, clamped}`, `/seek {to}`, `/repeat {off|track|playlist}`, `/shuffle {shuffle}`; `POST .../next`, `.../previous` (`routes/playlist/playback.ts`)
  - `GET /v1/soundboard`, `PUT /v1/soundboard/play {id}`, `PUT /v1/soundboard/stop {id}`, `GET /v1/soundboard/playback` (`routes/soundboard/*.ts`)
- Response types: `src/types/player.ts` (`PlaylistsReply`, `PlaylistPlaybackReply`, `SoundboardPlaybackReply`, …).
- Gaps relevant to our feature: **no "stop" for playlists** (only pause), **no "play arbitrary URL" endpoint**, **no way to add tracks**, **no push/event channel**.

### 2.2 How main talks to the renderer (state sharing)
- The audio "Player" is a **separate renderer** (its own React/Redux app) hosted as a BrowserView tab: `src/renderer/features/player/PlayerTab.tsx` calls `window.kenku.playerRegisterView(id)` → `PLAYER_REGISTER_VIEW` → `PlayerManager.registeredViewId`; `PlayerManager.getView()` returns the `webContents`.
- Pattern is **command via `view.send(channel, …)`**, **query via request/reply**: route sends `PLAYER_REMOTE_*_REQUEST`, the player replies on `ipcMain` channel `PLAYER_REMOTE_*_REPLY` (`ipcMain.once`, 5 s timeout → 408). Whitelisted channels + reply senders: `src/player/preload.ts` (`validChannels`, `playlistPlaybackReply`, `playlistGetAllReply`, …). Main-process state is minimal; **the source of truth is the player's Redux store** (`src/player/app/store.ts`, `redux-persist` whitelist `playlists`, `soundboards`).
- Renderer handlers: `src/player/features/playlists/PlaylistRemote.tsx` (all `PLAYER_REMOTE_PLAYLIST_*` listeners) and `src/player/features/soundboards/SoundboardRemote.tsx`.
- Note: `PlaylistRemote.tsx` contains a no-op `PLAYER_REMOTE_PLAYLIST_PLAYBACK_SEEK` listener (lines ~136-140) alongside the real one, and `removeAllListeners` clean-up omits it — harmless, but sloppy to copy.
- **No event broadcasting exists.** State is poll-only (`GET .../playback`). The only push is main → main-window `PLAYER_REMOTE_ENABLED` and `ERROR` (`PlayerManager.startRemote`).

### 2.3 Playlist / track / sound model
- `src/player/features/playlists/playlistsSlice.ts`: `Track {id, url, title}`; `Playlist {id, title, background, tracks: string[]}`; normalized `{playlists:{byId,allIds}, tracks}`. Reducers: `addPlaylist/removePlaylist/editPlaylist/addTrack/addTracks/removeTrack/editTrack/moveTrack/movePlaylist`.
- `src/player/features/soundboards/soundboardsSlice.ts`: `Sound {id,url,title,loop,volume,fadeIn,fadeOut}`, `Soundboard`.
- Playback state: `playlistPlaybackSlice.ts` (volume, muted, shuffle, repeat, queue, current track, progress), `soundboardPlaybackSlice.ts`.

### 2.4 URL-source support — **a track is just a URL string**
- `src/player/features/playlists/usePlaylistPlayback.ts` `play(track)`: `new Howl({ src: track.url, html5: true, mute, volume: 0 })`, 1 s cross-fade in/out, `onError` → `stopTrack`. `html5: true` ⇒ an HTMLAudioElement streams `track.url` (any http(s) URL or file path); duration/progress read from Howler. Soundboard equivalent: `src/player/features/soundboards/Sound.ts` / `useSoundboardPlayback.ts`.
- UI entry: `src/player/features/playlists/TrackAdd.tsx` + `src/player/common/AudioSelector.tsx` (free-text URL or file drop; `encodeFilePath` for local files). **No YouTube/resolver code** — YouTube etc. is played by browsing it in a normal tab (`src/renderer/features/tabs/*`, `src/main/managers/BrowserViewManagerMain.ts`) and capturing that tab's audio.
- Consequence: any URL the Chromium media stack can fetch with the player page's request headers plays today. Hence TabletopAudio mp3s are playable **iff the Referer check (§3.3) is satisfied**.

### 2.5 Volume / mute / stop
- Playlist: Redux `adjustVolume`, `mute`, `playPause` → `PlaylistPlaybackSync.tsx` applies to the Howl (`onVolume/onMute/onPauseResume`). `stop()` in `usePlaylistPlayback.ts` = pause + progress 0 (not exposed over HTTP).
- Soundboard: per-sound volume/fade; stop by id (`/v1/soundboard/stop`).
- Capture/broadcast side (renderer tabs → Discord): `src/main/managers/AudioCaptureManagerMain.ts` (`AUDIO_CAPTURE_SET_MUTED`, `SET_LOOPBACK`), `PlaybackManager.ts` → `DiscordBroadcast.ts` (`@discordjs/voice`). The player view is captured the same way as browser tabs.

### 2.6 Request-header hook already in the codebase
- `src/index.ts` `spoofUserAgent()` → `session.defaultSession.webRequest.onBeforeSendHeaders` rewrites `User-Agent` for **all** requests. A header rewrite for a specific host would slot in here (see §5 and the ToS caveat).

## 3. TabletopAudio mechanism (observed 2026-12-30)

### 3.1 Catalog
- There is **no JSON API / RSS / sitemap of tracks**. The catalog is baked into two static assets of `https://tabletopaudio.com/` (`index.html`, ~900 KB):
  1. HTML cards: `<!--song 539--> <div class="col-md-3 mix fantasy"> … <h3>Spectral Library</h3> … <i>ambience + music</i> … data-track="song_539"` — gives title, kind, category classes (`fantasy`, `scifi`, `historical`, `horror`, `nature`, `modern`, `music`, …), blurb, image `https://images.tabletopaudio.com/<slug>.jpg`.
  2. `https://tabletopaudio.com/bootstrap/js/tta4XFADE4_min.js?d=…` contains `SongList={song_1:{title:"The Inner Core",artist:i,mp3:e+"1_The_Inner_Core.mp3"}, …}` where `e="https://sounds.tabletopaudio.com/"`. 538 `song_N` entries matched by regex at survey time (HTML shows 539+; the newest entry's plumbing differs/lags).
  3. `bootstrap/js/tags_data.js` has a tag taxonomy (Civ / Biome / Mood / Action) mapped per track via `keys_<N>` spans.
- Sample (verbatim from the JS):
  ```
  song_1:   {title:"The Inner Core",        artist:"Tabletop Audio", mp3:"https://sounds.tabletopaudio.com/1_The_Inner_Core.mp3"}
  song_4:   {title:"Solemn Vow",            …, mp3:".../4_Solemn_Vow-a.mp3"}      // filenames are NOT a pure slug of the title
  song_538: {title:"Wildwood Clan",         …, mp3:".../538_Wildwood_Clan.mp3"}
  ```
- ID scheme: `song_<n>` numeric, monotonically increasing; file = `<n>_<Title_With_Underscores>.mp3` with occasional suffixes (`-a`, `_a`) → **must be read from `SongList`, not guessed.** Patreon "sneak-peek" cards exist in the HTML with no playable button and no `SongList` entry (2 seen). Patreon "alternate versions" are streamed via time-limited links created for a signed-in session (per the site's privacy policy) — **out of scope**.

### 3.2 Stream
- `https://sounds.tabletopaudio.com/<n>_<Title>.mp3` — Cloudflare-fronted (AWS storage per the privacy policy). 10-minute ambience: verified `Content-Type: audio/mpeg`, mp3 **192 kbit/s**, **duration 600.03 s**, 44.1 kHz (ffprobe), ~14 MB; Range requests work (`206`, `Content-Range: bytes 0-4095/14420711`), `cf-cache-status: HIT`.
- Verified working request (exit 0, 206, `audio/mpeg`, ID3v2.3 header, ffprobe-parseable):
  ```
  curl -r 0-1048575 -e "https://tabletopaudio.com/" -A "Mozilla/5.0 Chrome/120" \
       https://sounds.tabletopaudio.com/538_Wildwood_Clan.mp3
  ```

### 3.3 Access control (hot-link protection)
Tested against `https://sounds.tabletopaudio.com/539_Spectral_Library.mp3`:

| Request | Result |
|---|---|
| bare curl (no Referer) | **403** (Cloudflare "Sorry, you have been blocked") |
| browser UA only | 403 |
| `Referer: https://tabletopaudio.com/` (curl UA) | **206 audio/mpeg** |
| `Referer: http://localhost:3333/` + browser UA | 403 |
| `Referer: https://evil.example/` | 403 |
| `OPTIONS` w/ Origin | 403 |

- Conclusion: **the CDN allows only requests whose Referer is tabletopaudio.com.** No cookie/auth is needed for the free 10-min ambiences. No `Access-Control-Allow-Origin` header was seen on the (successful) response, so XHR/fetch from another origin is not CORS-readable; `<audio>` element playback (what Howler `html5:true` uses) does not need CORS.
- Kenku's player page therefore **cannot play these URLs as-is** (its Referer is the app's own origin).
- Rate limits: none documented; Cloudflare bot protection is active (cookie-capable, may challenge automated clients).

## 4. Terms and constraints

Source: **https://tabletopaudio.com/about.html** (section "Terms of Use / License", FAQ, Privacy Policy) and **https://tabletopaudio.com/robots.txt**. There are no separate `/terms` or `/faq` pages (404).

Exact wording:

1. **License** (`about.html#terms`): *"All of the 10 minute ambiences on this site are licensed under a Creative Commons Attribution-NonCommercial-NoDerivatives 4.0 International License."* (https://creativecommons.org/licenses/by-nc-nd/4.0/) → **BY (attribution), NC (no commercial use), ND (no derivatives).**
2. **SoundPads** (`about.html#terms`): *"SoundPad sounds are not meant to be downloaded and are not for use outside tabletopaudio.com."* and (`#soundpad`) *"SoundPad sounds are not included in under the Creative Commons license"* → **exclude SoundPads entirely.**
3. **Videos/streams** (`about.html#videos`): *"If your Twitch/Video channel is non-profit, then yes, absolutely, with attribution."* (`#monetize`): if monetizing "a little bit of extra money on the side … I'm fine with you using the 10 minute ambiences in your videos. If you're making more than that, (you decide where this line is drawn) then it doesn't seem unreasonable that we discuss some sort of licensing fee arrangement." *"A monthly Patreon subscription can absolutely double as a license for commercial podcast/video use."* → relevant to Kenku users who broadcast to Discord/Twitch.
4. **Patron content** (`#ambience`, privacy policy): alternate versions are Patreon-tier gated; *"Member-only audio is streamed through time-limited links created for your session."* → **do not touch.**
5. **Bandwidth/cost** (`#help`): *"The costs for hosting and bandwidth are increasing each month."* Site is ad-free and donation-supported.
6. **robots.txt**: `User-agent: *  Content-Signal: search=yes,ai-train=no,use=reference  Allow: /`; disallows `/testing.html` and `/custom_sp.html?`; **explicitly disallows many AI crawlers incl. ClaudeBot, anthropic-ai, GPTBot, CCBot.** Any *bulk* crawling of the site must not be done by automated AI agents — the catalog snapshot should be produced by a human-run or at-runtime, single-request client, not by an AI crawler.
7. **Not stated anywhere** (explicitly absent): no rate-limit numbers, no "no scraping" sentence, no attribution wording beyond "with attribution", no statement about third-party apps/hot-linking. The hotlink block in §3.3 is, however, a clear technical signal that direct linking from other origins is *not* intended.

Disclosure on how this survey was done: I fetched `index.html`, five static JS files, `about.html`, `robots.txt` and ~12 range/HEAD requests for two mp3s using curl with a browser-like User-Agent, at human scale, on the user's instruction. No bulk download of audio.

### Implications for Kenku
- Personal, non-commercial streaming = within license. Kenku users who stream to a *monetized* Discord/Twitch channel fall under the "licensing fee / Patreon" discussion → surface this to users in the UI/docs.
- ND: play the file unmodified. Kenku's 1 s cross-fade between tracks and volume scaling are playback-time, not saved derivatives, but **never re-encode, trim, loop-splice, or redistribute** the files; **never cache/bundle them in the repo or in releases.**
- Attribution: show "Tabletop Audio" + link to https://tabletopaudio.com on any track from this source.
- **Spoofing `Referer` to defeat the CDN hot-link block is the technically easy path and the ethically/legally unsafe one** — it deliberately circumvents an access control the owner has put in place. Do not ship it without written permission from the site owner (gm@tabletopaudio.com).

## 5. Recommended integration design

Decision order: (A) get permission, (B) ship the ToS-clean variant meanwhile.

### Option B (recommended now): drive the real site in a Kenku browser tab
Kenku already plays any website by capturing the tab's audio (`BrowserViewManagerMain.ts`, `AudioCaptureManagerMain.ts`). Playing tabletopaudio.com in a tab uses the site's own player with its own Referer, ads-free, attribution inherent, no hot-link issue, and no change to the player's track model.
- `src/main/remote/routes/tabletopaudio/index.ts` (new): `GET /v1/tabletopaudio/tracks` (catalog), `PUT /v1/tabletopaudio/play {id:"song_539"}`, `PUT /v1/tabletopaudio/{pause,resume,stop}`, `PUT /v1/tabletopaudio/volume`. Register in `src/main/remote/index.ts` under prefix `/v1/tabletopaudio`.
- `src/main/managers/BrowserViewManagerMain.ts`: add `getViewByUrl(host)` / a method that `webContents.executeJavaScript` clicks `button.play-now[data-track="song_N"]` (and uses the site's jPlayer instance for transport; selector not yet verified). Fragile to site markup changes; document as such.
- Catalog: scrape-free — read `SongList` from the loaded tab via `executeJavaScript("SongList")` (no extra HTTP to the site), or have the user's tab expose it.
- `src/types/player.ts`: add `TabletopAudioTrack {id,title,category,url?}` reply types.
- `src/renderer/features/settings/Settings.tsx`: ToS notice + enable toggle.

### Option A (only with written permission): native track source
- `src/index.ts` `spoofUserAgent()` → add a host-scoped `onBeforeSendHeaders` rule setting `Referer: https://tabletopaudio.com/` for `sounds.tabletopaudio.com` **only**.
- `src/player/features/playlists/playlistsSlice.ts`: extend `Track` with optional `source?: "url" | "tabletopaudio"` and `attribution?: string`; no change to `usePlaylistPlayback.ts` (Howl already streams the URL).
- `src/player/features/playlists/TrackAdd.tsx` / new `TabletopAudioBrowser.tsx`: catalog picker.
- New main-side catalog module `src/main/tabletopaudio/catalog.ts`: single fetch of `index.html` + `tta4XFADE4_min.js` at user request (cache in memory ≤24 h, honor robots, send a descriptive User-Agent, no bulk mp3 downloads).
- API: `PUT /v1/playlist/play` already accepts track ids; add `POST /v1/playlist/tracks {url,title,source}` and `PUT /v1/playlist/playback/stop` (new, small) in `routes/playlist/`.

### API hardening needed either way
- Add a bearer-token or at least `Host`/`Origin` check in `PlayerManager.startRemote` (currently open, but bound to loopback by default; Settings lets users bind `0.0.0.0`).
- Add a push channel if "event/state broadcasting" is wanted: `@fastify/websocket` (not a dependency yet; `ws` is) fed from the player's Redux store via a new `PLAYER_REMOTE_STATE_EVENT` channel added to `src/player/preload.ts` `validChannels`, emitted from a store subscriber in `src/player/app/store.ts`.

## 6. Open items
1. Fix `gh` auth, create the real fork, push this commit (see §0).
2. Run `yarn start` on a machine with a display to confirm the dev app runs (install + typecheck verified only).
3. Decide A vs B; if A, email gm@tabletopaudio.com first.
