import Fastify, { FastifyInstance } from "fastify";
import { AddressInfo } from "net";
import { vi } from "vitest";
import { WebSocket } from "ws";

import { registerTabletopAudio, TabletopAudioHost } from "./index";
import {
  TabletopAudioSource,
  TabletopAudioState,
  TabletopAudioTrack,
  TrackNotFoundError,
} from "./types";

export const TRACKS: TabletopAudioTrack[] = [
  { id: "song_1", name: "The Inner Core", tags: ["scifi"], url: "https://sounds.example/1.mp3" },
  { id: "song_538", name: "Wildwood Clan", description: "ambience + music", tags: ["fantasy", "forest"] },
  { id: "song_539", name: "Spectral Library", tags: ["fantasy", "horror"] },
];

/** A mocked TabletopAudio source (no network, no audio). */
export function mockSource(
  overrides: Partial<TabletopAudioSource> = {}
): TabletopAudioSource & { [K in "listTracks" | "playTrack" | "stop" | "setVolume"]: ReturnType<typeof vi.fn> } {
  return {
    listTracks: vi.fn(async () => TRACKS),
    playTrack: vi.fn(async (idOrName: string) => {
      const k = idOrName.toLowerCase();
      const hit = TRACKS.find(
        (t) => t.id.toLowerCase() === k || t.name.toLowerCase() === k
      );
      if (!hit) throw new TrackNotFoundError(idOrName);
      return hit;
    }),
    stop: vi.fn(async () => undefined),
    setVolume: vi.fn(async () => undefined),
    ...overrides,
  } as never;
}

export async function buildApp(
  host: Partial<TabletopAudioHost> = {}
): Promise<{ app: FastifyInstance; host: TabletopAudioHost }> {
  const app = Fastify();
  const full: TabletopAudioHost = { fastify: app, tabletopAudio: null, ...host };
  registerTabletopAudio(full);
  await app.ready();
  return { app, host: full };
}

export async function listen(app: FastifyInstance) {
  await app.listen({ port: 0, host: "127.0.0.1" });
  return (app.server.address() as AddressInfo).port;
}

/** WebSocket client that queues frames so tests can await them in order. */
export async function connect(url: string, headers?: Record<string, string>) {
  const ws = new WebSocket(url, { headers });
  const frames: any[] = [];
  const waiters: ((f: any) => void)[] = [];
  ws.on("message", (d) => {
    const f = JSON.parse(d.toString());
    const w = waiters.shift();
    if (w) w(f);
    else frames.push(f);
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
    ws.once("unexpected-response", (_req, res) =>
      reject(new Error(`HTTP ${res.statusCode}`))
    );
  });
  return {
    ws,
    next: (): Promise<any> =>
      frames.length
        ? Promise.resolve(frames.shift())
        : new Promise((resolve, reject) => {
            const t = setTimeout(() => reject(new Error("timed out waiting for frame")), 2000);
            waiters.push((f) => {
              clearTimeout(t);
              resolve(f);
            });
          }),
    send: (m: unknown) => ws.send(JSON.stringify(m)),
  };
}

export const idleState: TabletopAudioState = { playing: false, volume: 1, track: null };
