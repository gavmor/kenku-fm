import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { KenkuClient } from "./client.js";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

/** Run an API call and map its outcome to an MCP tool result (errors -> isError). */
async function run(call: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return { content: [{ type: "text", text: JSON.stringify(await call()) }] };
  } catch (err) {
    return {
      isError: true,
      content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
    };
  }
}

export function createServer(client: KenkuClient): McpServer {
  const server = new McpServer({ name: "kenku-fm", version: "0.1.0" });

  server.registerTool(
    "list_tracks",
    {
      title: "List tracks",
      description:
        "List TabletopAudio tracks available in Kenku FM. Optionally filter with a text query " +
        "(case-insensitive match over id, name, description and tags). Returns { tracks, total }.",
      inputSchema: {
        query: z.string().optional().describe("Search text, e.g. 'eerie forest'. Omit to list all tracks."),
        limit: z.number().int().positive().optional().describe("Maximum number of tracks to return."),
      },
      annotations: { readOnlyHint: true },
    },
    ({ query, limit }) => run(() => client.listTracks(query, limit))
  );

  server.registerTool(
    "play_track",
    {
      title: "Play track",
      description:
        "Start playing a TabletopAudio track in Kenku FM. Provide either `id` (as returned by list_tracks) " +
        "or `name` (matched by the app). Returns the new playback state.",
      inputSchema: {
        id: z.string().optional().describe("Track id from list_tracks, e.g. 'song_538'."),
        name: z.string().optional().describe("Track name, e.g. 'Wildwood Clan'. Used when id is not given."),
      },
    },
    ({ id, name }) => run(() => client.play({ id, name }))
  );

  server.registerTool(
    "stop",
    {
      title: "Stop playback",
      description: "Stop the currently playing TabletopAudio track. Returns the new playback state.",
      inputSchema: {},
    },
    () => run(() => client.stop())
  );

  server.registerTool(
    "set_volume",
    {
      title: "Set volume",
      description: "Set TabletopAudio playback volume on a 0 (silent) to 1 (full) scale. Returns { volume }.",
      inputSchema: {
        volume: z.number().min(0).max(1).describe("Volume from 0 to 1, e.g. 0.4."),
      },
    },
    ({ volume }) => run(() => client.setVolume(volume))
  );

  server.registerTool(
    "get_status",
    {
      title: "Get status",
      description: "Get what Kenku FM is doing now: { playing, volume (0-1), track (id, name, ... or null) }.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () => run(() => client.getState())
  );

  return server;
}
