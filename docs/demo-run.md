# Demo run: switching TabletopAudio tracks in a live Kenku FM

Date: 2026-12-30/31 (host clock, UTC 06:12–06:15 Dec 31). Repo state: see `git log` for the commit that added this file.

This is a real run of the Electron app (`electron-forge start`, castlabs Electron 37.6 under Xvfb), driven over its HTTP API, its WebSocket and the MCP server. One thing is **not** the real site: the mp3 bytes. See "What is real and what is not".

## What is real and what is not

| Part | Real? |
|---|---|
| Kenku FM app, main process, Fastify remote on `127.0.0.1:3333`, player renderer, Howler `html5` playback, `/v1/playlist/playback` state | Real (dev build, `yarn start` equivalent, headless via Xvfb) |
| TabletopAudio catalog (539 tracks, parsed from `tabletopaudio.com`'s `SongList`) | Real: the app fetched it from the live site (two GETs, descriptive User-Agent) |
| HTTP API calls, WebSocket frames, MCP server (built `mcp/dist/index.js`, stdio, official MCP SDK client) | Real |
| mp3 bytes | **Stand-in.** `scripts/demo/standin-server.js` serves two generated 10-minute sine tones (440 Hz / 660 Hz, 192 kbit/s) as `sounds.tabletopaudio.com`. Chromium was started with `--host-resolver-rules` mapping that hostname to `127.0.0.1:8443` and failing every other `*.tabletopaudio.com` lookup closed. |

Why a stand-in: `sounds.tabletopaudio.com` is hot-link protected (403 unless `Referer: https://tabletopaudio.com/`), and the app only plays tracks when the operator sets `KENKU_TABLETOPAUDIO_REFERER_OK=1`, which sends that Referer. The terms do not cover third-party apps and we do not have the site owner's permission (gm@tabletopaudio.com), so this run did **not** send the Referer to the real CDN. The opt-in was set only after the mapping was verified (probe below). A bare request to the real CDN without the Referer, from this host:

```
$ curl -sS -I https://sounds.tabletopaudio.com/538_Wildwood_Clan.mp3
HTTP/2 403
```

So "audio bytes from the real tabletopaudio.com stream URL" is **not** demonstrated. What is demonstrated: the player requested `https://sounds.tabletopaudio.com/<n>_<Title>.mp3` (the real catalog URL) with `Referer: https://tabletopaudio.com/` and `Range: bytes=0-`, received 206 audio/mpeg, reported `duration: 600`, and `progress` advanced. To repeat this against the real CDN, get permission, drop the `--host-resolver-rules` flag and set `KENKU_TABLETOPAUDIO_REFERER_OK=1`.

Whether sound actually came out of a speaker is not verified (Xvfb, no audio device). Evidence for "streaming" is the player's own state (progress advancing, duration known) and the server-side byte counts.

## Environment and commands

- Node v26.8.1, yarn 1.22.22. `yarn install --frozen-lockfile` fails on this Node because the native `zlib-sync` module does not compile, so deps were installed with `--ignore-scripts`; the Electron binary was fetched by its installer (zip downloaded, then unzipped into `node_modules/electron/dist` by hand because the installer's extractor exits silently on Node 26) and `node_modules/electron/path.txt` set to `electron`. `zlib-sync` is an optional Discord-voice dependency and is not used by this demo.
- Ports 3000 and 9000 were already taken on the host, so `forge.config.js` was temporarily given `port: 3411, loggerPort: 9411` (reverted, not committed).
- `cd mcp && npm ci && npm run build`
- Stand-in: `node scripts/demo/standin-server.js 8443 $TMPDIR/tta-standin`
- App: `scripts/demo/run-app.sh` (isolated `--user-data-dir`, `--remote-debugging-port=9222`, Xvfb). Remote API turned on by calling the same IPC the Settings → Remote button calls (`window.kenku.playerStartRemote('127.0.0.1','3333')` over CDP), since the UI is not usable headless.
- Driver: `node scripts/demo/e2e-demo.mjs` (HTTP → MCP → WebSocket log).

## Bugs the real run found (fixed in the same commit)

1. **The TabletopAudio source was never attached to the running app.** `PlayerManager.setTabletopAudioSource` existed, but nothing called it, so every `/v1/tabletopaudio/*` route would answer 503 in the packaged/dev app. Unit and contract tests use a mock source, so they passed. Fix: `PlayerManager` now attaches `getRemoteTabletopAudioSource(this)` (a small adapter in `src/main/tabletopaudio/index.ts`, needed because `TabletopAudio.setVolume` resolves a number and the remote interface wants `void`).
2. **Error classes broke under the app's compile target.** The repo `tsconfig.json` has no `target` (ES5), so `class ApiError extends Error` lost its prototype in the webpack build: `POST /play` returned `502 {"message":"apiError.toReply is not a function"}` instead of the real error (observed in this run before the fix). Vitest/esbuild compiles to ES2022 and never showed it. Fix: `Object.setPrototypeOf(this, new.target.prototype)` in `ApiError` and `TrackNotFoundError`, plus `errors.es5.test.ts`, which transpiles `types.ts` with the app's settings (verified to fail without the fix).

## Probe: the host mapping, with the Referer opt-in still OFF

App started without `KENKU_TABLETOPAUDIO_REFERER_OK`. From the main window, `fetch(url, {mode: 'no-cors'})`:

```
https://sounds.tabletopaudio.com/probe_1.mp3  -> ok type=opaque status=0     (reached the stand-in)
https://tabletopaudio.com/                    -> error: Failed to fetch      (fails closed)
https://images.tabletopaudio.com/x.jpg        -> error: Failed to fetch      (fails closed)
```

Stand-in log for that probe (403 because the page's Referer is `http://localhost:3411/`, not the allowed one):

```
{"t":"2026-12-31T06:12:48.600Z","method":"GET","url":"/probe_1.mp3","referer":"http://localhost:3411/","range":null,"status":403}
```

Then the app was restarted with `STANDIN_VERIFIED=1` (which exports `KENKU_TABLETOPAUDIO_REFERER_OK=1`) and the run below was made.

Disclosure: an earlier launch, before this verification step existed, already had the opt-in on together with the same host mapping (without the fail-closed rules), and one `play` call (Wildwood Clan, ~10 s, then stop) was made. The stand-in then logged only completion lines and my curl, no line for that request, because it logged on connection close only; the player reported `duration: 600` and `progress: 3`, which matches the stand-in's 600 s file, and the mapping was shown to work afterwards, so it almost certainly hit the stand-in, but I cannot prove it did not touch the real CDN in that window. I stopped, added the probe step and request-time logging, and did not repeat it.

## Transcript: `node scripts/demo/e2e-demo.mjs`

Track A/B in part 1 are `tta:538 Wildwood Clan` → `tta:433 Spectral Abbey` (HTTP); in part 2 `tta:1 The Inner Core` → `tta:2 Bubbling Pools` (MCP). Each `CHECK` is asserted by the script; exit code 0.

```
## Part 1 — HTTP API

### 1.1 idle state
$ curl -X GET http://127.0.0.1:3333/v1/tabletopaudio/state
HTTP 200  {"playing":false,"volume":1,"track":null}
CHECK PASS: idle before play

### 1.2 list tracks (real catalog from tabletopaudio.com)
$ curl -X GET http://127.0.0.1:3333/v1/tabletopaudio/tracks?limit=2
HTTP 200  {"tracks":[{"id":"tta:1","name":"The Inner Core","tags":[],"url":"https://sounds.tabletopaudio.com/1_The_Inner_Core.mp3"},{"id":"tta:2","name":"Bubbling Pools","tags":[],"url":"https://sounds.tabletopaudio.com/2_Bubbling_Pools.mp3"}],"total":539}
CHECK PASS: catalog has many tracks (total=539)
$ curl -X GET http://127.0.0.1:3333/v1/tabletopaudio/tracks?q=wildwood
HTTP 200  {"tracks":[{"id":"tta:538","name":"Wildwood Clan","tags":[],"url":"https://sounds.tabletopaudio.com/538_Wildwood_Clan.mp3"}],"total":1}
$ curl -X GET http://127.0.0.1:3333/v1/tabletopaudio/tracks?q=spectral
HTTP 200  {"tracks":[{"id":"tta:433","name":"Spectral Abbey","tags":[],"url":"https://sounds.tabletopaudio.com/433_Spectral_Abbey.mp3"},{"id":"tta:539","name":"Spectral Library","tags":[],"url":"https://sounds.tabletopaudio.com/539_Spectral_Library.mp3"}],"total":2}
CHECK PASS: found track A and B (tta:538 / tta:433)

### 1.3 play track A (Wildwood Clan)
$ curl -X POST http://127.0.0.1:3333/v1/tabletopaudio/play -d '{"id":"tta:538"}'
HTTP 200  {"playing":true,"volume":1,"track":{"id":"tta:538","name":"Wildwood Clan","tags":[],"url":"https://sounds.tabletopaudio.com/538_Wildwood_Clan.mp3"}}
CHECK PASS: play A -> state.playing with track A
player /v1/playlist/playback: {"playing":true,"volume":1,"muted":false,"shuffle":false,"repeat":"playlist","track":{"id":"tta:538","url":"https://sounds.tabletopaudio.com/538_Wildwood_Clan.mp3","title":"Wildwood Clan · Tabletop Audio","progress":0,"duration":600},"playlist":{"id":"tabletopaudio","title":"TabletopAudio"}}
CHECK PASS: kenku player is playing the A stream (Wildwood Clan · Tabletop Audio)
3 s later: {"playing":true,"volume":1,"muted":false,"shuffle":false,"repeat":"playlist","track":{"id":"tta:538","url":"https://sounds.tabletopaudio.com/538_Wildwood_Clan.mp3","title":"Wildwood Clan · Tabletop Audio","progress":3,"duration":600},"playlist":{"id":"tabletopaudio","title":"TabletopAudio"}}
CHECK PASS: A progress advancing (audio is being consumed) (0 -> 3)

### 1.4 switch to track B (Spectral Abbey) by name
$ curl -X POST http://127.0.0.1:3333/v1/tabletopaudio/play -d '{"name":"Spectral Abbey"}'
HTTP 200  {"playing":true,"volume":1,"track":{"id":"tta:433","name":"Spectral Abbey","tags":[],"url":"https://sounds.tabletopaudio.com/433_Spectral_Abbey.mp3"}}
CHECK PASS: state switched to B
player /v1/playlist/playback: {"playing":true,"volume":1,"muted":false,"shuffle":false,"repeat":"playlist","track":{"id":"tta:433","url":"https://sounds.tabletopaudio.com/433_Spectral_Abbey.mp3","title":"Spectral Abbey · Tabletop Audio","progress":0,"duration":600},"playlist":{"id":"tabletopaudio","title":"TabletopAudio"}}
CHECK PASS: player now on B, not A (Spectral Abbey · Tabletop Audio)

### 1.5 volume, stop
$ curl -X PUT http://127.0.0.1:3333/v1/tabletopaudio/volume -d '{"volume":0.4}'
HTTP 200  {"volume":0.4}
CHECK PASS: volume 0.4 accepted
player volume now: 0.4
CHECK PASS: player volume follows (player.volume=0.4)
$ curl -X PUT http://127.0.0.1:3333/v1/tabletopaudio/volume -d '{"volume":7}'
HTTP 400  {"statusCode":400,"code":"FST_ERR_VALIDATION","error":"Bad Request","message":"body/volume must be <= 1"}
CHECK PASS: out-of-range volume -> 400
$ curl -X POST http://127.0.0.1:3333/v1/tabletopaudio/play -d '{"name":"no such track xyzzy"}'
HTTP 404  {"statusCode":404,"error":"Not Found","message":"No TabletopAudio track matches \"no such track xyzzy\"."}
CHECK PASS: unknown track -> 404
$ curl -X POST http://127.0.0.1:3333/v1/tabletopaudio/stop
HTTP 200  {"playing":false,"volume":0.4,"track":null}
CHECK PASS: stop -> not playing
player after stop: {"playing":false,"volume":0.4,"muted":false,"shuffle":false,"repeat":"playlist","track":{"id":"tta:433","url":"https://sounds.tabletopaudio.com/433_Spectral_Abbey.mp3","title":"Spectral Abbey · Tabletop Audio","progress":0,"duration":600},"playlist":{"id":"tabletopaudio","title":"TabletopAudio"}}

## Part 2 — MCP server (stdio, node mcp/dist/index.js)
kenku-fm-mcp: ready on stdio
tools/list -> list_tracks, play_track, stop, set_volume, get_status
CHECK PASS: 5 tools

### 2.1 list_tracks
tools/call list_tracks {"query":"inner core","limit":3} -> isError=false {"tracks":[{"id":"tta:1","name":"The Inner Core","tags":[],"url":"https://sounds.tabletopaudio.com/1_The_Inner_Core.mp3"}],"total":1}
tools/call list_tracks {"query":"bubbling pools","limit":1} -> isError=false {"tracks":[{"id":"tta:2","name":"Bubbling Pools","tags":[],"url":"https://sounds.tabletopaudio.com/2_Bubbling_Pools.mp3"}],"total":1}
CHECK PASS: MCP list_tracks finds A and B (tta:1 / tta:2)

### 2.2 play_track A (The Inner Core)
tools/call play_track {"id":"tta:1"} -> isError=false {"playing":true,"volume":0.4,"track":{"id":"tta:1","name":"The Inner Core","tags":[],"url":"https://sounds.tabletopaudio.com/1_The_Inner_Core.mp3"}}
CHECK PASS: MCP play A
player: {"playing":true,"volume":0.4,"muted":false,"shuffle":false,"repeat":"playlist","track":{"id":"tta:1","url":"https://sounds.tabletopaudio.com/1_The_Inner_Core.mp3","title":"The Inner Core · Tabletop Audio","progress":0,"duration":600},"playlist":{"id":"tabletopaudio","title":"TabletopAudio"}}

### 2.3 get_status
tools/call get_status {} -> isError=false {"playing":true,"volume":0.4,"track":{"id":"tta:1","name":"The Inner Core","tags":[],"url":"https://sounds.tabletopaudio.com/1_The_Inner_Core.mp3"}}
CHECK PASS: MCP get_status shows A

### 2.4 switch: play_track B (Bubbling Pools)
tools/call play_track {"name":"Bubbling Pools"} -> isError=false {"playing":true,"volume":0.4,"track":{"id":"tta:2","name":"Bubbling Pools","tags":[],"url":"https://sounds.tabletopaudio.com/2_Bubbling_Pools.mp3"}}
CHECK PASS: MCP switched to B
player: {"playing":true,"volume":0.4,"muted":false,"shuffle":false,"repeat":"playlist","track":{"id":"tta:2","url":"https://sounds.tabletopaudio.com/2_Bubbling_Pools.mp3","title":"Bubbling Pools · Tabletop Audio","progress":0,"duration":600},"playlist":{"id":"tabletopaudio","title":"TabletopAudio"}}
CHECK PASS: player title changed A -> B (The Inner Core · Tabletop Audio -> Bubbling Pools · Tabletop Audio)

### 2.5 set_volume, error path, stop
tools/call set_volume {"volume":0.25} -> isError=false {"volume":0.25}
CHECK PASS: MCP set_volume
tools/call play_track {"name":"no such track xyzzy"} -> isError=true Kenku FM API POST /play failed (404): No TabletopAudio track matches "no such track xyzzy".
CHECK PASS: MCP unknown track -> isError
tools/call stop {} -> isError=false {"playing":false,"volume":0.25,"track":null}
CHECK PASS: MCP stop
tools/call get_status {} -> isError=false {"playing":false,"volume":0.25,"track":null}
CHECK PASS: MCP final status idle

## WebSocket state pushes seen by one connected client (/v1/tabletopaudio/ws)
2026-12-31T06:14:20.005Z {"type":"state","state":{"playing":false,"volume":1,"track":null}}
2026-12-31T06:14:26.862Z {"type":"state","state":{"playing":true,"volume":1,"track":{"id":"tta:538","siteId":"song_538","number":538,"name":"Wildwood Clan","tags":[],"url":"https://sounds.tabletopaudio.com/538_Wildwood_Clan.mp3","artist":"Tabletop Audio"}}}
2026-12-31T06:14:30.402Z {"type":"state","state":{"playing":true,"volume":1,"track":{"id":"tta:433","siteId":"song_433","number":433,"name":"Spectral Abbey","tags":[],"url":"https://sounds.tabletopaudio.com/433_Spectral_Abbey.mp3","artist":"Tabletop Audio"}}}
2026-12-31T06:14:30.918Z {"type":"state","state":{"playing":true,"volume":0.4,"track":{"id":"tta:433","siteId":"song_433","number":433,"name":"Spectral Abbey","tags":[],"url":"https://sounds.tabletopaudio.com/433_Spectral_Abbey.mp3","artist":"Tabletop Audio"}}}
2026-12-31T06:14:30.931Z {"type":"state","state":{"playing":false,"volume":0.4,"track":null}}
2026-12-31T06:14:31.136Z {"type":"state","state":{"playing":true,"volume":0.4,"track":{"id":"tta:1","siteId":"song_1","number":1,"name":"The Inner Core","tags":[],"url":"https://sounds.tabletopaudio.com/1_The_Inner_Core.mp3","artist":"Tabletop Audio"}}}
2026-12-31T06:14:31.656Z {"type":"state","state":{"playing":true,"volume":0.4,"track":{"id":"tta:2","siteId":"song_2","number":2,"name":"Bubbling Pools","tags":[],"url":"https://sounds.tabletopaudio.com/2_Bubbling_Pools.mp3","artist":"Tabletop Audio"}}}
2026-12-31T06:14:32.170Z {"type":"state","state":{"playing":true,"volume":0.25,"track":{"id":"tta:2","siteId":"song_2","number":2,"name":"Bubbling Pools","tags":[],"url":"https://sounds.tabletopaudio.com/2_Bubbling_Pools.mp3","artist":"Tabletop Audio"}}}
2026-12-31T06:14:32.180Z {"type":"state","state":{"playing":false,"volume":0.25,"track":null}}
CHECK PASS: WS saw both HTTP and MCP track changes

ALL CHECKS PASSED
```

## Stand-in server log for the same run (the "bytes flowing" evidence)

One `received` line per request as it arrives, then a completion line when the connection closes. `bytes_requested` is the whole file (`Range: bytes=0-`); `bytes_sent` is how much Chromium had pulled when it dropped the connection on track switch/stop (it buffers ahead of the playhead). `tone_hz` shows which generated tone was served: even track numbers are 440 Hz and odd ones 660 Hz, so the A→B switch changed the served file.

```
{"t":"2026-12-31T06:14:26.892Z","method":"GET","url":"/538_Wildwood_Clan.mp3","referer":"https://tabletopaudio.com/","range":"bytes=0-","status":"request","note":"received"}
{"t":"2026-12-31T06:14:30.415Z","method":"GET","url":"/433_Spectral_Abbey.mp3","referer":"https://tabletopaudio.com/","range":"bytes=0-","status":"request","note":"received"}
{"t":"2026-12-31T06:14:31.147Z","method":"GET","url":"/1_The_Inner_Core.mp3","referer":"https://tabletopaudio.com/","range":"bytes=0-","status":"request","note":"received"}
{"t":"2026-12-31T06:14:31.427Z","method":"GET","url":"/538_Wildwood_Clan.mp3","referer":"https://tabletopaudio.com/","range":"bytes=0-","status":206,"track":538,"tone_hz":440,"bytes_requested":14401454,"bytes_sent":8978432}
{"t":"2026-12-31T06:14:31.668Z","method":"GET","url":"/2_Bubbling_Pools.mp3","referer":"https://tabletopaudio.com/","range":"bytes=0-","status":"request","note":"received"}
{"t":"2026-12-31T06:14:32.157Z","method":"GET","url":"/433_Spectral_Abbey.mp3","referer":"https://tabletopaudio.com/","range":"bytes=0-","status":206,"track":433,"tone_hz":660,"bytes_requested":14401454,"bytes_sent":10289152}
{"t":"2026-12-31T06:14:32.677Z","method":"GET","url":"/1_The_Inner_Core.mp3","referer":"https://tabletopaudio.com/","range":"bytes=0-","status":206,"track":1,"tone_hz":660,"bytes_requested":14401454,"bytes_sent":8192000}
{"t":"2026-12-31T06:14:56.701Z","method":"GET","url":"/2_Bubbling_Pools.mp3","referer":"https://tabletopaudio.com/","range":"bytes=0-","status":206,"track":2,"tone_hz":440,"bytes_requested":14401454,"bytes_sent":8585216}
```

Reading it: `request` lines arrive within ~30 ms of each play call in the transcript (06:14:26.86 play A → 26.89 request for 538; 06:14:30.40 switch → 30.42 request for 433; 31.14 MCP play → 31.15 request for track 1; 31.66 MCP switch → 31.67 request for track 2). Completion lines come later because Chromium drops a replaced track's connection lazily, and the last one (track 2, 06:14:56) is when the app was shut down. `tone_hz` is 440 for even track numbers and 660 for odd, so each A→B switch changed which file was served (538 440 Hz → 433 660 Hz; 1 660 Hz → 2 440 Hz).

## Test suites

- Root: `yarn test` → 6 files, 112 tests passed (109 existing + 3 new ES5 error tests). `npx tsc --noEmit -p .` exit 0.
- MCP: `cd mcp && npm test` → 3 files, 25 tests passed; `npm run typecheck` exit 0 (the contract test ran, since the repo root had `node_modules`).

## Not verified

- No audio device: nothing was heard. Playback state and byte counts are the evidence.
- Not against the real CDN (see above).
- Not in a packaged build (`yarn make`), only the dev build; not on macOS/Windows.
- Not through a real Claude Desktop/Claude Code client; the MCP calls come from the official SDK client over stdio.
- `yarn lint` was not run (eslint is already broken in this repo: eslint 7 with @typescript-eslint 7).
