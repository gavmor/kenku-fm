[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://www.gnu.org/licenses/gpl-3.0)

# Kenku FM

Kenku FM is a desktop application for Windows, MacOS and Linux designed to be the easiest way to share music in a Discord voice call.

- Use the Kenku Player interface to share your **local music** and sound effects to your discord calls.
- Use the built in web browser to share audio from your favourite websites like **YouTube** and **Spotify**.
- Trigger and control sounds with the Kenku FM plugin for the **Elgato Stream Deck**.
- If you already have a **virtual audio cable** setup use Kenku FM as an easy way to connect to Discord with your existing software.

<p align="center">
  <img src="./docs/example.png" alt="Kenku FM Interface" width="738">
</p>

## Installing

Prebuilt binaries can be found at [kenku.fm](https://www.kenku.fm) or from the [GitHub releases](https://github.com/owlbear-rodeo/kenku-fm/releases).

## Docs

Docs on using Kenku FM can be found [here](https://www.kenku.fm/docs).

## How it Works

1. Kenku FM is an [Electron](https://www.electronjs.org/) application primarily written in [Typescript](https://www.typescriptlang.org/) and [React](https://reactjs.org/).
2. Electron browser views are used to display external web content or the built in audio player app.
3. The user creates and provides their own Discord bot token to connect to Discord.
4. The Electron media capture API is used to capture audio from each browser view. The audio is then mixed using a Web Audio Context and sent to a Discord voice call using [Eris](https://github.com/abalabahaha/eris).
5. An optional HTTP server allows users to trigger and control the playback of the built in player app. An example of this in action can be seen with our [Stream Deck plugin](https://www.kenku.fm/docs/using-kenku-remote).
6. Enable external inputs to allow mixing in OS audio inputs.
7. Enable multiple outputs to send your audio to multiple Discord servers at once.
8. If you plan to use Kenku FM for streaming you can also output to your local machine for capture by a streaming app and a discord call for your players at the same time.

## Building

Kenku FM uses [Yarn](https://yarnpkg.com/) as a package manager and [Electron Forge](https://www.electronforge.io/) as an Electron builder.

To install all the dependencies run:

`yarn`

To run Kenku FM in a development mode run:

`yarn start`

To make a production build run:

`yarn make`

If you wish to add protected media playback support follow the build steps from the [Electron for Content Security](https://github.com/castlabs/electron-releases) repo.

## Stream Deck

The stream deck plugin can be found [here](https://github.com/owlbear-rodeo/kenku-fm-stream-deck).

## TabletopAudio Remote API & MCP Server

The remote HTTP API (Settings → Remote, default `http://127.0.0.1:3333`, or start headless with `KENKU_FM_REMOTE_AUTOSTART=1`) exposes TabletopAudio catalog and playback control over REST (`/v1/tabletopaudio/*`, `PUT /v1/play/url`), WebSocket (`/v1/tabletopaudio/ws`), and a Streamable HTTP MCP server (`/mcp`) on the same Fastify instance. Source: `src/main/tabletopaudio/`, `src/main/remote/tabletopaudio/`, `src/main/remote/mcp/`. Run the tests with `yarn test`.

### TabletopAudio Terms of Use & Attribution

Survey details: [`docs/tabletopaudio-notes.md`](./docs/tabletopaudio-notes.md) and [`docs/tabletopaudio.md`](./docs/tabletopaudio.md).

- **License (10-minute ambiences):** All 10-minute ambiences on [tabletopaudio.com](https://tabletopaudio.com) are licensed under [Creative Commons Attribution-NonCommercial-NoDerivatives 4.0 (CC BY-NC-ND 4.0)](https://creativecommons.org/licenses/by-nc-nd/4.0/).
  - **Attribution:** Always credit **Tabletop Audio** (`https://tabletopaudio.com`). Kenku FM formats TabletopAudio track titles as `<name> · Tabletop Audio`.
  - **Non-commercial:** Personal, non-commercial tabletop and Discord/Twitch streams are permitted with attribution. Monetized channels require a Patreon subscription or licensing arrangement per Tabletop Audio's terms (`https://tabletopaudio.com/about.html`).
  - **No derivatives / no caching:** Audio is streamed directly at playback time and never re-encoded, bundled, cached to disk, or redistributed.
- **Excluded content:** SoundPad sounds (*"not meant to be downloaded and are not for use outside tabletopaudio.com"*) and Patreon session-gated alternate versions are excluded.
- **Hot-link protection (off by default):** While the terms do not explicitly prohibit third-party apps from streaming the 10-minute ambiences, `sounds.tabletopaudio.com` returns `403` unless the request carries `Referer: https://tabletopaudio.com/`. Kenku FM **does not** work around this access control by default: `play_track` and `POST /v1/tabletopaudio/play` refuse with `403 Forbidden` (`STREAM_NOT_PERMITTED`) until an operator obtains permission from `gm@tabletopaudio.com` and explicitly starts Kenku FM with `KENKU_TABLETOPAUDIO_REFERER_OK=1`. Catalog browsing (`GET /v1/tabletopaudio/tracks`, `tabletop_search`) works without it. As a ToS-clean alternative that requires no `Referer` header rule, open `https://tabletopaudio.com` directly in a Kenku FM browser tab (Kenku captures tab audio natively).

### REST Endpoints

Types: `Track = {id, name, description?, tags?, url?}` · `State = {playing: boolean, volume: number /* 0-1 */, track: Track | null}`.

| Method & path | Body / query | Success | Errors |
|---|---|---|---|
| `GET /v1/tabletopaudio/tracks` | `?q=<text>&limit=<n>` (`q` searches id, name, description, tags; case-insensitive) | `200 {tracks: Track[], total}` | 400 bad `limit`, 502, 503 |
| `POST /v1/tabletopaudio/play` | `{"id": "tta:538"}` or `{"name": "Wildwood Clan"}` | `200 State` | 400 neither given, **403 Referer not opted in**, **404 unknown track**, 409 ambiguous, 502, 503 |
| `PUT /v1/play/url` (or `POST /v1/tabletopaudio/play-url`) | `{"url": "https://...", "title": "..."}` (`https://` only by default) | `200 State` | 400 invalid/non-https URL, 403 TabletopAudio host without opt-in, 503 |
| `POST /v1/tabletopaudio/stop` | – | `200 State` (`playing: false`, `track: null`) | 502, 503 |
| `GET /v1/tabletopaudio/volume` | – | `200 {volume}` | 503 |
| `PUT` or `POST /v1/tabletopaudio/volume` | `{"volume": 0.5}` (0-1, same scale as `/v1/playlist/playback/volume`; out of range → 400, not clamped) | `200 {volume}` | 400, 502, 503 |
| `GET /v1/tabletopaudio/state` | – | `200 State` (now playing) | 503 |

Errors use the existing shape `{statusCode, error, message}`. `503` means no TabletopAudio source or player view is available; `502` means the source failed (network, stream).

```sh
curl 'http://127.0.0.1:3333/v1/tabletopaudio/tracks?q=library&limit=5'
curl -X PUT  -H 'content-type: application/json' -d '{"url":"https://example.com/rain.mp3","title":"Rain"}' http://127.0.0.1:3333/v1/play/url
curl -X POST -H 'content-type: application/json' -d '{"name":"Spectral Library"}' http://127.0.0.1:3333/v1/tabletopaudio/play
curl -X PUT  -H 'content-type: application/json' -d '{"volume":0.4}' http://127.0.0.1:3333/v1/tabletopaudio/volume
curl -X POST http://127.0.0.1:3333/v1/tabletopaudio/stop
```

### WebSocket

`ws://127.0.0.1:3333/v1/tabletopaudio/ws` — JSON frames; an optional `requestId` is echoed on the reply.

| Client sends | Reply |
|---|---|
| `{type:"list_tracks", query?, limit?}` | `{type:"tracks", tracks, total}` |
| `{type:"play", id?\|name?}` / `{type:"play_url", url, title?}` / `{type:"stop"}` / `{type:"get_state"}` | `{type:"state", state}` |
| `{type:"get_volume"}` / `{type:"set_volume", volume}` | `{type:"volume", volume}` |
| (any failure) | `{type:"error", statusCode, error, message}` (same codes as HTTP) |

Whenever playback state changes (from any socket, HTTP call, MCP tool call, or the source), every connected socket receives `{type:"state", state}` without a `requestId`; new connections get the current state immediately.

### MCP Server (`/mcp`)

Kenku FM serves a stateless Streamable HTTP MCP server (`@modelcontextprotocol/sdk`) at `http://127.0.0.1:3333/mcp` on the same Fastify instance, calling the exact same `TabletopAudioService` functions as REST:

| Tool | Arguments | Behaviour |
|---|---|---|
| `tabletop_search` | `{ query?, limit? }` (default 10, max 50) | Search the TabletopAudio catalog |
| `play_track` | `{ id?, name? }` | Play a TabletopAudio track (requires `KENKU_TABLETOPAUDIO_REFERER_OK=1`) |
| `play_url` | `{ url, title? }` | Stream an `https://` audio URL through the Kenku player (Howler → Discord AudioPlayer) |
| `stop` | `{}` | Stop current playback |
| `set_volume` | `{ volume }` (`0..1`) | Set playback volume |
| `now_playing` | `{}` | Return current state plus live player view telemetry (`duration`, `progress`, `muted`, `track`) |

Example MCP client configuration:

```json
{
  "mcpServers": {
    "kenku-fm": {
      "type": "http",
      "url": "http://127.0.0.1:3333/mcp",
      "headers": {
        "Authorization": "Bearer ${KENKU_FM_REMOTE_TOKEN}"
      }
    }
  }
}
```

### Auth & Headless Demo

- **Auth (opt-in):** Start Kenku FM with `KENKU_FM_REMOTE_TOKEN=<secret>` to require `Authorization: Bearer <secret>` on every `/v1/*` and `/mcp` request (the WebSocket also accepts `?token=<secret>`). Always set this before binding the remote to `0.0.0.0`.
- **Headless autostart:** Set `KENKU_FM_REMOTE_AUTOSTART=1` (with optional `KENKU_FM_REMOTE_ADDRESS` / `KENKU_FM_REMOTE_PORT`) to start the remote API and MCP server automatically on launch.
- **End-to-end demo:** See [`docs/demo-run.md`](./docs/demo-run.md) for a verified headless run (screenshots + transcript) switching tracks across REST and MCP, or run `node scripts/demo/e2e-demo.mjs` against a Kenku FM instance started with `KENKU_FM_REMOTE_AUTOSTART=1 KENKU_FM_ALLOW_LOCALHOST_URL=1`.

### Voice DJ Harness (Gemini Live, OpenAI-Compatible, & Local Ollama)

Kenku FM's single Discord bot can optionally listen (`selfDeaf: false` only when enabled, using `@discordjs/voice` + `@snazzah/davey` DAVE decryption) and drive playback automatically over the same shared tool allowlist (`tabletop_search`, `play_track`, `play_url`, `stop`, `set_volume`, `now_playing`, plus agent-only `reply`):

- **Gemini Live Native Audio (default, recommended):** Built on the official `@google/genai` SDK (`ai.live.connect`, default model `gemini-live-1`; also supports `gemini-4-live` and `gemini-2.5-flash-native-audio-preview-12-2025`). Streams 48 kHz Discord voice downsampled in real time to 16 kHz s16le mono PCM directly into a persistent Gemini Live WebSocket session — **no external Whisper STT server required**. Includes `proactiveAudio` (ignores casual table chatter), live `inputAudioTranscription`, `contextWindowCompression` (`slidingWindow` for multi-hour tabletop sessions), automatic `sessionResumption` across `goAway` rotations, `toolCallCancellation` on barge-in, and optional `thinkingLevel` (`MINIMAL`/`LOW`/`MEDIUM`/`HIGH`). Provide `GEMINI_API_KEY` or store the key via OS `safeStorage` in **Settings → Voice Harness**.
- **STT + `pi-agent-core` providers:** Alternatively switch to `openai-compatible`, `ollama-local` (one-click local Ollama + local Whisper preset with zero API keys), `pi` catalog, or `gemini-live` with `audioMode: "text"` to pair any OpenAI-compatible `/v1/audio/transcriptions` endpoint with a per-guild `pi-agent-core` agent.
- **Control & Event Stream:** `GET /v1/harness`, `PUT /v1/harness`, and SSE `GET /v1/harness/events` (state, transcript, tool, and error events). Audio is processed in memory and never written to disk; enabling the harness posts a consent notice to the configured Discord text channel with `allowedMentions: { parse: [] }`.

## Protected Media

As we act as a web browser in order to play protected media we need to support Google's Widevine [Content Decryption Module (CDM)](https://www.widevine.com/). To do this Kenku FM uses the [Electron for Content Security](https://github.com/castlabs/electron-releases) version of Electron provided by Castlabs.

This allows us to support loading of DRM protected media on Windows and MacOS.

Unfortunately the story isn't as simple on Linux. While we are able to provide support for protected media on x64 Linux builds, Linux doesn't support the Widevine Verified Media Path (VMP) this means that sites that require the use of VMP will not work. Unfortunately at this time Spotify requires VMP. You can read more about VMP and Linux [here](https://arstechnica.com/gadgets/2020/08/hbo-max-cranks-up-the-widevine-drm-leaves-linux-users-in-the-cold/).

Next Google doesn't provide a publicly available ARM Linux version of their Widevine Content Delivery Module so we are unable to provide any protected media support on ARM Linux.

If any of these change we'll be happy to update Kenku FM with full support for protected media on Linux.

## Project Structure

All source files can be found in the `src` folder, our build scripts for CI/CD are in the `publish` folder.

Within the `src` folder the `index.ts` file and `main` folder contains the code for the main process of Electron. This includes things like managing the Discord connection, creating the HTTP server for the remote control and managing the browser views.

The `renderer.ts` file and `renderer` folder contains code for the renderer process of Electron. The renderer is written in React and uses Redux Toolkit for state management.

The `preload.ts` file and `preload` folder contains code for the preload script for the renderer. The preload script mainly acts as a bridge to expose functionality from the main process to the renderer.

The `player` folder contains the code for the built in audio player. This runs as a separate web view and is loaded as a separate entry point in the `forge.config.js`. The player app is written in React and also uses Redux Toolkit for state management.

## Licence

Kenku FM is licensed under the GNU General Public Licence v3.0.

## Contributing

For our own wellbeing Kenku FM follows a similar contribution policy projects like [Litestream](https://github.com/benbjohnson/litestream#open-source-not-open-contribution).

This means we are open to pull requests for bug fixes only. Pull requests for new features will not be accepted due to the burden of maintaining these features into the future.
