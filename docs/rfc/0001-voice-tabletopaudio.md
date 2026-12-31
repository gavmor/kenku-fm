# RFC: Voice-driven TabletopAudio in Kenku FM

Status: draft. Author: Regular for Gavin. Card: t_45ec410e. Base: owlbear-rodeo/kenku-fm v1.5.5 (dd534f1).

## 1. Decision

Build the harness inside the Kenku fork, not as a second bot. echodelphi was a spike; its pieces are ported, then retired.

One Electron app, one Discord bot, one voice connection that both plays music and listens. Kenku main process gains four modules: `tabletop` (catalog), `remote` additions (play-by-URL), `mcp` (tool surface), `harness` (listen, transcribe, agent). The tool surface is the contract: the voice agent and any external agent (Hermes, Claude) call identical tools.

## 2. What exists (searched, v1.5.5)

- Remote API: Fastify, `src/main/remote/`, routes `/v1/playlist{,/play,/playback}`, `/v1/soundboard...`. `PUT /v1/playlist/play {id}` only accepts IDs already in the player store. This is the gap. Reuse: add routes beside these, same TypeBox schemas and `PlayerManager.getView().send(...)` IPC pattern.
- Tracks already carry `url`; playback is Howler (`usePlaylistPlayback.ts`, `src: track.url`). Remote URLs therefore already play. Nothing new is needed in the audio path, only a way to inject a Track.
- Voice: `src/main/broadcast/DiscordBroadcast.ts`: discord.js + `@discordjs/voice` 0.19, `joinVoiceChannel` with default `selfDeaf` (true, so it receives nothing today), one `AudioPlayer`.
- Not present: any receiver, STT, LLM, MCP, DAVE package (`@snazzah/davey`, which echodelphi needed).
- Ported from echodelphi: `chat.js` (pi `Agent`, `followUp` queueing, `loadModel`), `api.js` (STT fetch), `silenceDuration 1000`, `maximalVoiceMessageDuration 30`, and the `terminate: true` trick on `reply`.
- Not found, so unresolved: TabletopAudio's mp3 URL pattern and terms of use (section 9).

## 3. Sequence

See `seq.png` / `seq.mmd`.

## 4. Types (TypeScript, in `src/types/`)

```ts
// tabletop.ts
export type TabletopTrackId = `tta:${string}`;           // "tta:spectral-library"

export interface TabletopTrack {
  id: TabletopTrackId;
  number: number;              // site's song_NNN
  title: string;
  description?: string;
  tags: string[];              // scraped or derived; used by search
  minutes?: number;
  streamUrl: string;           // direct audio URL, see Open Q1
  imageUrl: string;
}

export interface TabletopCatalog {
  fetchedAt: number;           // epoch ms
  sourceEtag?: string;
  tracks: TabletopTrack[];
}

// remote.ts (request/response bodies)
export interface PlayUrlRequest {
  url: string;                 // https only
  title?: string;
  source?: "tabletop" | "adhoc";
  fadeInMs?: number;
}
export interface PlayTabletopRequest { id: TabletopTrackId; fadeInMs?: number }
export interface TabletopSearchQuery { q?: string; tag?: string; limit?: number }  // limit default 10, max 50
export type PlaybackState = PlaylistPlaybackReply;       // existing type, unchanged

// harness.ts
export interface Utterance {
  guildId: string; userId: string; displayName: string;
  startedAt: number; durationMs: number; pcm: Buffer;      // 48 kHz s16le mono, dropped after STT
}
export interface Transcript { utterance: Omit<Utterance, "pcm">; text: string }

export interface HarnessConfig {
  enabled: boolean;
  textChannelId: string;
  stt: { url: string; model: string; apiKeyRef: string };  // keys via safeStorage, never plain settings
  llm: { provider: string; model: string };                // pi-ai catalog ids
  wakeWord?: string;                                       // default none: model decides
  silenceMs: number;           // 1000
  maxUtteranceMs: number;      // 30000
  duckVolume?: number;         // 0..1, lower music while someone speaks
}

export type HarnessState = "off" | "idle" | "listening" | "transcribing" | "thinking" | "acting";
export type HarnessEvent =
  | { t: "state"; state: HarnessState }
  | { t: "transcript"; speaker: string; text: string }
  | { t: "tool"; name: string; args: unknown; ok: boolean }
  | { t: "error"; where: "stt" | "llm" | "tool" | "voice"; message: string };
```

## 5. Data structures

- Catalog: JSON file in `app.getPath("userData")/tabletop-catalog.json`, loaded to memory, refreshed on start if older than 24 h (conditional GET on the HTML). Search: in-memory scoring over title + tags + description, no index library needed at ~540 entries.
- Playlist store: one reserved playlist `id: "tabletop"`, title "TabletopAudio". `PUT /v1/play/url` upserts a Track with deterministic id `tta:<slug>` (or `url:<sha1(url)[:12]>` for adhoc), so repeat plays do not duplicate. Upsert happens in the player renderer (it owns the redux store), via a new IPC `PLAYER_REMOTE_TRACK_UPSERT` followed by the existing `PLAYER_REMOTE_PLAYLIST_PLAY`.
- Voice: `Map<userId, UtteranceBuffer>` in VoiceListener; a buffer closes on `silenceMs` or `maxUtteranceMs`, is sent to STT, then freed. Agent: one `Agent` per guild, same as echodelphi.

## 6. API surface (REST and MCP, same handlers)

REST (Fastify, TypeBox, beside existing routes):
- `GET /v1/tabletop?q=&tag=&limit=` -> `TabletopTrack[]`
- `GET /v1/tabletop/:id` -> `TabletopTrack`
- `PUT /v1/tabletop/play {id}` -> `PlaybackState`
- `PUT /v1/play/url {url,title?}` -> `PlaybackState`
- `POST /v1/tabletop/refresh` -> `{count, fetchedAt}`
- existing `/v1/playlist/playback/*` for stop (pause), volume, next.
- `GET/PUT /v1/harness` -> `{config, state}`; SSE `GET /v1/harness/events` -> `HarnessEvent`.

MCP: `@modelcontextprotocol/sdk`, streamable HTTP at `/mcp` on the same Fastify instance (stdio shim optional). Tools: `tabletop_search`, `play_track`, `play_url`, `stop`, `set_volume`, `now_playing`. Each is a thin call into the same service functions as REST; no logic duplicated.

Agent-only tool: `reply(text)` (posts to the text channel). Not exposed over MCP.

## 7. Control flow

Harness state machine: `idle -> listening` (voice joined) `-> transcribing` (utterance closed) `-> thinking` (agent turn) `-> acting` (tool call) `-> listening`. Utterances arriving while `thinking` or `acting` queue via `agent.followUp`, as in echodelphi. Any state `-> off` on leave/disable; `agent.abort()` and queue clear so nothing posts after leaving.

Rules:
1. Receive-only on other users' streams. Kenku's own music is not in the receive path, so no feedback loop.
2. `selfDeaf: false` only when harness is enabled; otherwise unchanged behavior.
3. Silence by default: the model acts only when addressed or when a scene change is clearly requested (prompt carries over from echodelphi, extended with tool guidance).
4. Tool errors return `isError` content to the model, which may retry once or `reply` with the failure.
5. Transcripts are untrusted input: tool allowlist only, no shell, no file access, `allowedMentions: {parse: []}`, URL tool restricted to https and, by default, the TabletopAudio hosts.
6. Optional ducking: lower Howler volume while any Utterance is open, restore on close.
7. Consent: posts a notice in the text channel on enable ("recording and transcribing voice"); audio is never persisted.

## 8. Milestones (each demonstrated for real)

1. `tabletop` catalog + `GET /v1/tabletop`, tests against a saved HTML fixture.
2. `PUT /v1/play/url`, `PUT /v1/tabletop/play`: curl switches tracks live in a Discord channel.
3. MCP server; Hermes calls `tabletop_search` + `play_track` over MCP.
4. VoiceListener + STT (DAVE package, `selfDeaf:false`), transcripts to the event stream.
5. Harness with pi; spoken "something eerie" changes the track.
6. Settings UI (provider, model, keys, channel); local provider (Ollama LLM + local Whisper endpoint) demo.
7. Retire discord-echodelphi (after git init + commit, per card).

## 9. Open questions

1. **Stream URL.** The catalog is in the homepage HTML (`data-track="song_NNN"`, image URLs found; mp3 URLs not yet found, likely set by the jPlayer script). Resolve first; if there is no stable direct URL, fallback B below.
2. **Terms.** Check tabletopaudio.com terms before shipping; the site is ad/Patreon supported. Direct-streaming from Kenku is per-user playback, but confirm. Do not cache audio to disk.
3. **Fallback B (browser):** Kenku already has captured browser tabs (`BrowserViewManagerMain`, `AudioCaptureManagerMain`). Load tabletopaudio.com in a view and drive its own player via `executeJavaScript`. Pro: uses the site as intended, no URL guessing. Con: brittle to site changes, heavier, extra state. Pick A (Howler URL) if Q1 resolves.
4. **Where the harness runs.** Main process (simplest; pi is ESM so webpack must bundle it) vs Electron `utilityProcess` (isolation from the UI). Start in main; move if bundling or event-loop stalls bite.
5. **DAVE receive.** echodelphi needed `@snazzah/davey` plus `discord-speech-recognition`; confirm Kenku's @discordjs/voice 0.19 + davey decrypts receive, and whether to depend on discord-speech-recognition or write the ~100 lines of receiver glue. Default: depend on it (established library).
6. **Latency.** Estimated 2-4 s from end of speech to track change (1 s silence + STT + one LLM turn + Howler load). Acceptable; measure in milestone 5.
