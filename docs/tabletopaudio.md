# TabletopAudio source

Streams 10-minute ambiences from tabletopaudio.com through Kenku FM's normal playlist player. Nothing is downloaded, bundled or stored; the player gets a plain `https://sounds.tabletopaudio.com/...mp3` URL, as it does for any URL track. Recon and terms: [tabletopaudio-notes.md](tabletopaudio-notes.md).

## API (main process, `src/main/tabletopaudio/`)

```ts
const tta = getTabletopAudio(playerManager);   // index.ts, shared instance

await tta.listTracks({ query?, limit?, refresh? }); // TabletopTrack[]: {id, siteId, number, name, tags, description?, url, artist}
await tta.playTrack("tta:538" | "song_538" | "538" | "wildwood clan");
await tta.stop();
await tta.setVolume(0.5);                      // clamped to 0..1
```

Errors are `TabletopAudioError` subclasses with a `.code`: `CATALOG_FETCH_FAILED`, `CATALOG_FORMAT_CHANGED`, `TRACK_NOT_FOUND` (with suggestions), `TRACK_AMBIGUOUS` (with candidates), `STREAM_NOT_PERMITTED`, `PLAYER_UNAVAILABLE`, `INVALID_ARGUMENT`.

## How it works

- **Catalog**: one GET of the home page to find the versioned player script (`bootstrap/js/tta…_min.js`), one GET of that script, then a regex parse of its `SongList={song_N:{title,artist,mp3}}` literal. The script is never evaluated. Cached in memory for 24 h, no disk. If a refresh fails the stale catalog keeps serving (retry no sooner than 60 s); an explicit `refresh: true` reports the failure. Requests carry a descriptive `User-Agent` naming this fork and have a 10 s timeout.
- **Format drift**: no `SongList`, no parseable entries, or fewer than 90 % of entries parseable throws `CatalogFormatError`. Entries whose URL is not https on `sounds.tabletopaudio.com` are dropped, so a changed catalog cannot redirect playback to another host.
- **Name matching**: id forms, then exact name, name prefix, all words present, then typo-tolerant (Levenshtein). Ties throw `TRACK_AMBIGUOUS` instead of guessing.
- **Playback**: main sends `PLAYER_REMOTE_TABLETOPAUDIO_PLAY` to the player view; `PlaylistRemote.tsx` upserts the track (URL and title only) into a reserved `tabletopaudio` playlist and calls the existing `play`. Stop and volume use `PLAYER_REMOTE_PLAYLIST_PLAYBACK_STOP` (new) and `..._VOLUME` (existing). IPC is fire-and-forget: a stream that fails to load shows in the player's error snackbar, not in the promise.
- **Attribution**: track titles read `<name> · Tabletop Audio`.

## Hot-link protection: off until you opt in

`sounds.tabletopaudio.com` returns 403 unless the request's `Referer` is `https://tabletopaudio.com/`. Sending that Referer works around a control the site owner put there, and the terms do not address third-party apps. So it is **disabled by default**: `playTrack` throws `STREAM_NOT_PERMITTED` before touching the player, while `listTracks` keeps working.

To enable it, get permission from gm@tabletopaudio.com, then start Kenku FM with `KENKU_TABLETOPAUDIO_REFERER_OK=1`. The rule (`headers.ts`, hooked into `spoofUserAgent` in `src/index.ts`) sets `Referer` for https requests to `sounds.tabletopaudio.com` only.

## License reminders

Tracks are CC BY-NC-ND 4.0. Play them unmodified (the player's 1 s crossfade and volume are playback-time only), keep attribution, and do not use them on a monetized stream without the arrangement described in the site's terms.

## Not done / known gaps

- `tags` and `description` are empty: the SongList carries only title and file. Filling them needs a parser for the home-page HTML cards, which should be written against a home-page fixture recorded by a human (the site's robots.txt disallows AI crawlers).
- REST/WebSocket routes and the MCP server exist (README); the source is attached to the remote API by `PlayerManager`. Exercised in a running dev build: see [demo-run.md](demo-run.md).
- Not exercised against the real CDN (needs the owner's permission, see above) or in a packaged build. Verified: unit tests, `tsc`, the parser against the full recorded 538-entry script, and the live run.
