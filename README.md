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

## TabletopAudio

Kenku FM can stream the free 10-minute ambiences from [Tabletop Audio](https://tabletopaudio.com) through its normal playlist player, and control them over HTTP, WebSocket and MCP. Nothing is downloaded, bundled or stored: the player gets a plain `https://sounds.tabletopaudio.com/<n>_<Title>.mp3` URL, as it does for any URL track.

- **Source** (`src/main/tabletopaudio/`): reads the site's own track list (home page → versioned player script → its `SongList` literal; the script is parsed, never executed), caches it in memory for 24 h, resolves ids (`tta:538`, `song_538`, `538`) and names (exact, prefix, all-words, typo-tolerant; ambiguity is an error, not a guess) and plays through the player view. Details and error codes: [docs/tabletopaudio.md](docs/tabletopaudio.md). Recon notes on the site and the upstream codebase: [docs/tabletopaudio-notes.md](docs/tabletopaudio-notes.md). Design of the voice-driven use case: [docs/rfc/0001-voice-tabletopaudio.md](docs/rfc/0001-voice-tabletopaudio.md).
- **Remote API and MCP server**: next two sections.
- **Live run**: [docs/demo-run.md](docs/demo-run.md) is a transcript of the app listing tracks, playing one, switching to another, changing volume and stopping, over HTTP and through the MCP server. Read its "What is real and what is not" before relying on it: the mp3 bytes came from a local stand-in, not the real CDN.

### Terms of use and attribution (read before enabling)

From tabletopaudio.com's [about page](https://tabletopaudio.com/about.html) and `robots.txt`, as checked on 2026-12-30 (they can change; the site is the authority):

- **License.** The 10-minute ambiences are CC BY-NC-ND 4.0: attribution, **non-commercial**, **no derivatives**. Play files unmodified. Kenku's crossfade and volume are playback-time only; never re-encode, trim, loop-splice, redistribute, cache to disk or bundle the audio.
- **Attribution.** Tracks from this source are titled `<name> · Tabletop Audio`; link to https://tabletopaudio.com wherever you present them.
- **Streaming to an audience.** The site says monetized video/stream use of the ambiences needs a conversation about licensing (a Patreon subscription can serve as a commercial license). Kenku users who broadcast to a monetized Discord/Twitch should read the site's terms first.
- **Out of scope.** SoundPad sounds ("not for use outside tabletopaudio.com") and Patreon-only/alternate versions (time-limited signed links) are not touched.
- **robots.txt.** Disallows many AI crawlers (ClaudeBot, anthropic-ai, GPTBot, CCBot, …). The source makes one catalog fetch per 24 h at the user's request with a descriptive User-Agent; do not turn it into a bulk crawler, and do not have an automated AI agent crawl the site.
- **Hot-link protection.** `sounds.tabletopaudio.com` answers 403 unless the request carries `Referer: https://tabletopaudio.com/`. Sending that Referer works around an access control the site owner set up, and the terms do not address third-party apps, so it is **off by default**: `play` fails (`STREAM_NOT_PERMITTED`, HTTP 502) while listing still works. Get permission from gm@tabletopaudio.com first; then start Kenku FM with `KENKU_TABLETOPAUDIO_REFERER_OK=1`. The Referer is added only to https requests for `sounds.tabletopaudio.com`.

Not guaranteed: no rate limits are published, and the site's markup and player script can change, in which case the catalog fetch fails with a clear `CATALOG_FORMAT_CHANGED` error rather than playing the wrong thing. `tags` and `description` are empty today (the `SongList` carries only title and file).

## TabletopAudio Remote API

The remote HTTP API (Settings → Remote, default `http://127.0.0.1:3333`) has TabletopAudio track control under `/v1/tabletopaudio`, plus a WebSocket on the same port. Source: `src/main/remote/tabletopaudio/`. Run the tests with `yarn test`.

Types: `Track = {id, name, description?, tags?, url?}` · `State = {playing: boolean, volume: number /* 0-1 */, track: Track | null}`.

| Method & path | Body / query | Success | Errors |
|---|---|---|---|
| `GET /tracks` | `?q=<text>&limit=<n>` (`q` searches id, name, description, tags; case-insensitive) | `200 {tracks: Track[], total}` | 400 bad `limit`, 502, 503 |
| `POST /play` | `{"id": "song_538"}` or `{"name": "Wildwood Clan"}` | `200 State` | 400 neither given, **404 unknown track**, 502, 503 |
| `POST /stop` | – | `200 State` (`playing: false`, `track: null`) | 502, 503 |
| `GET /volume` | – | `200 {volume}` | 503 |
| `PUT` or `POST /volume` | `{"volume": 0.5}` (0-1, same scale as `/v1/playlist/playback/volume`; out of range → 400, not clamped) | `200 {volume}` | 400, 502, 503 |
| `GET /state` | – | `200 State` (now playing) | 503 |

Errors use the existing shape `{statusCode, error, message}`. `503` means no TabletopAudio source is attached; `502` means the source failed (network, stream).

```sh
curl 'http://127.0.0.1:3333/v1/tabletopaudio/tracks?q=eerie'
curl -X POST -H 'content-type: application/json' -d '{"name":"Spectral Library"}' http://127.0.0.1:3333/v1/tabletopaudio/play
curl -X PUT  -H 'content-type: application/json' -d '{"volume":0.4}' http://127.0.0.1:3333/v1/tabletopaudio/volume
curl -X POST http://127.0.0.1:3333/v1/tabletopaudio/stop
```

**WebSocket** `ws://127.0.0.1:3333/v1/tabletopaudio/ws` — JSON frames; an optional `requestId` is echoed on the reply.

| Client sends | Reply |
|---|---|
| `{type:"list_tracks", query?, limit?}` | `{type:"tracks", tracks, total}` |
| `{type:"play", id?\|name?}` / `{type:"stop"}` / `{type:"get_state"}` | `{type:"state", state}` |
| `{type:"get_volume"}` / `{type:"set_volume", volume}` | `{type:"volume", volume}` |
| (any failure) | `{type:"error", statusCode, error, message}` (same codes as HTTP) |

Whenever playback state changes (from any socket, an HTTP call, or the source), every connected socket receives `{type:"state", state}` without a `requestId`; new connections get the current state immediately.

**Auth (opt-in).** The upstream remote API has none. Start Kenku FM with `KENKU_FM_REMOTE_TOKEN=<secret>` to require `Authorization: Bearer <secret>` on every `/v1/*` request (the WebSocket also accepts `?token=<secret>`); otherwise behaviour is unchanged. Do this before binding the remote to `0.0.0.0`.

## MCP Server

`mcp/` is a small, separate package (`kenku-fm-mcp`) that exposes the TabletopAudio API above to MCP clients (Claude Desktop, Claude Code, …) over **stdio**. It is a thin translator built on `@modelcontextprotocol/sdk`: every tool is one HTTP call to a running Kenku FM, and API errors come back as MCP tool errors (`isError`) carrying the API's message.

| Tool | Arguments | Calls |
|---|---|---|
| `list_tracks` | `query?` (search text), `limit?` | `GET /v1/tabletopaudio/tracks` |
| `play_track` | `id?` or `name?` | `POST /v1/tabletopaudio/play` |
| `stop` | – | `POST /v1/tabletopaudio/stop` |
| `set_volume` | `volume` (0-1) | `PUT /v1/tabletopaudio/volume` |
| `get_status` | – | `GET /v1/tabletopaudio/state` |

Configuration (environment of the MCP process):

| Variable | Default | Meaning |
|---|---|---|
| `KENKU_FM_URL` | `http://127.0.0.1:3333` | Base URL of the Kenku FM remote (Settings → Remote) |
| `KENKU_FM_REMOTE_TOKEN` | unset | Bearer token; set it if Kenku FM was started with `KENKU_FM_REMOTE_TOKEN` |

Setup (Node 18+; Kenku FM must be running):

```sh
cd mcp && npm install && npm run build   # produces mcp/dist/index.js
npm run mcp                              # run from source via tsx (stdio; for manual testing)
npm test                                 # unit + stdio smoke + contract tests
```

The contract test runs the tools against the app's real Fastify routes; it activates when the repo root has its dependencies installed (`yarn install --ignore-scripts`) and is skipped otherwise.

**Claude Code**

```sh
claude mcp add kenku-fm -e KENKU_FM_URL=http://127.0.0.1:3333 -- node /absolute/path/to/kenku-fm/mcp/dist/index.js
```

**Claude Desktop** (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "kenku-fm": {
      "command": "node",
      "args": ["/absolute/path/to/kenku-fm/mcp/dist/index.js"],
      "env": {
        "KENKU_FM_URL": "http://127.0.0.1:3333",
        "KENKU_FM_REMOTE_TOKEN": "optional-secret"
      }
    }
  }
}
```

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
