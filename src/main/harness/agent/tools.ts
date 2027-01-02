import type { AgentTool } from "@mariozechner/pi-agent-core";

import type { PlaylistPlaybackReply } from "../../../types/player";
import { TabletopAudioService } from "../../remote/tabletopaudio/service";
import type { PiAiModule } from "./piLoader";

export interface AgentToolDeps {
  piAi: PiAiModule;
  service: TabletopAudioService;
  getLivePlayback?: () => Promise<PlaylistPlaybackReply | null>;
  /** Agent-only Discord text reply callback (never exposed over MCP, RFC 0001 §6). */
  sendReply: (text: string) => Promise<void>;
}

function jsonResult<T>(payload: T, terminate?: boolean) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    details: payload,
    ...(terminate ? { terminate: true } : {}),
  };
}

/**
 * Build the voice agent's tool allowlist:
 * - The exact 6 playback/catalog tools shared with REST & MCP (`tabletop_search`,
 *   `play_track`, `play_url`, `stop`, `set_volume`, `now_playing`), calling the
 *   exact same `TabletopAudioService` functions.
 * - The agent-only `reply(text)` tool (RFC 0001 §6) with `terminate: true`
 *   (echodelphi pattern) so the turn ends cleanly after posting to Discord.
 */
export function buildAgentTools(deps: AgentToolDeps): AgentTool<any>[] {
  const { piAi, service, getLivePlayback, sendReply } = deps;
  const { Type } = piAi;

  return [
    {
      name: "tabletop_search",
      label: "Search TabletopAudio",
      description:
        "Search the TabletopAudio ambience catalog by keyword (matches title, tags, description, id).",
      parameters: Type.Object({
        query: Type.Optional(
          Type.String({ description: "Search keywords (e.g. 'eerie', 'tavern')" })
        ),
        limit: Type.Optional(
          Type.Integer({
            minimum: 1,
            maximum: 50,
            description: "Maximum results (default 10)",
          })
        ),
      }),
      execute: async (
        _id,
        params: { query?: string; limit?: number }
      ) => {
        const all = await service.listTracks(params.query);
        const cap = params.limit ?? 10;
        return jsonResult({ tracks: all.slice(0, cap), total: all.length });
      },
    },
    {
      name: "play_track",
      label: "Play TabletopAudio Track",
      description:
        "Play a TabletopAudio track by id (e.g. 'tta:539') or name through Kenku FM.",
      parameters: Type.Object({
        id: Type.Optional(Type.String({ minLength: 1 })),
        name: Type.Optional(Type.String({ minLength: 1 })),
      }),
      execute: async (_id, params: { id?: string; name?: string }) => {
        const state = await service.play({ id: params.id, name: params.name });
        return jsonResult(state);
      },
    },
    {
      name: "play_url",
      label: "Play Audio URL",
      description:
        "Stream an https:// audio URL through Kenku FM's built-in player.",
      parameters: Type.Object({
        url: Type.String({ minLength: 1 }),
        title: Type.Optional(Type.String()),
      }),
      execute: async (_id, params: { url: string; title?: string }) => {
        const state = await service.playUrl({
          url: params.url,
          title: params.title,
        });
        return jsonResult(state);
      },
    },
    {
      name: "stop",
      label: "Stop Playback",
      description: "Stop current music/ambience playback.",
      parameters: Type.Object({}),
      execute: async () => {
        const state = await service.stop();
        return jsonResult(state);
      },
    },
    {
      name: "set_volume",
      label: "Set Volume",
      description: "Set playback volume from 0.0 (silent) to 1.0 (full).",
      parameters: Type.Object({
        volume: Type.Number({ minimum: 0, maximum: 1 }),
      }),
      execute: async (_id, params: { volume: number }) => {
        const volume = await service.setVolume(params.volume);
        return jsonResult({ volume });
      },
    },
    {
      name: "now_playing",
      label: "Now Playing",
      description: "Check what track is currently playing and the current volume.",
      parameters: Type.Object({}),
      execute: async () => {
        const state = await service.getState();
        const player = getLivePlayback
          ? await getLivePlayback().catch((): null => null)
          : null;
        return jsonResult(player ? { ...state, player } : state);
      },
    },
    {
      name: "reply",
      label: "Reply in Discord",
      description:
        "Post a brief confirmation or error message to the configured Discord text channel, then end the turn.",
      parameters: Type.Object({
        text: Type.String({
          minLength: 1,
          description: "Short plain-text message to post to the text channel",
        }),
      }),
      execute: async (_id, params: { text: string }) => {
        await sendReply(params.text);
        return jsonResult({ sent: true, text: params.text }, true);
      },
    },
  ];
}
