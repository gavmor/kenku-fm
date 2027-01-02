import { FastifyInstance } from "fastify";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

import type { PlaylistPlaybackReply } from "../../../types/player";
import { TabletopAudioService, toApiError } from "../tabletopaudio/service";

export const MCP_PATH = "/mcp";

export type LivePlaybackGetter = () => Promise<PlaylistPlaybackReply | null>;

function ok(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function fail(err: unknown) {
  const apiError = toApiError(err);
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: `${apiError.statusCode} ${apiError.error}: ${apiError.message}`,
      },
    ],
  };
}

/**
 * Create an MCP server exposing Kenku FM's TabletopAudio and playback tools.
 * Every tool is a thin wrapper over the shared `TabletopAudioService` used by
 * the REST and WebSocket endpoints — no playback or catalog logic is duplicated.
 */
export function createKenkuMcpServer(
  service: TabletopAudioService,
  getLivePlayback?: LivePlaybackGetter
): McpServer {
  const server = new McpServer({
    name: "kenku-fm",
    version: "1.5.5",
  });

  server.registerTool(
    "tabletop_search",
    {
      description:
        "Search the TabletopAudio ambience catalog by text query (matches id, name, description, tags).",
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe("Optional search query; omit to list tracks from the catalog"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Maximum number of tracks to return (default 10, max 50)"),
      },
    },
    async ({ query, limit }) => {
      try {
        const all = await service.listTracks(query);
        const cap = limit ?? 10;
        return ok({ tracks: all.slice(0, cap), total: all.length });
      } catch (err) {
        return fail(err);
      }
    }
  );

  server.registerTool(
    "play_track",
    {
      description:
        "Play a TabletopAudio track by id (e.g. 'tta:538', 'song_538', '538') or name through Kenku FM's player.",
      inputSchema: {
        id: z.string().min(1).optional().describe("Track id (e.g. tta:538 or song_538)"),
        name: z.string().min(1).optional().describe("Track name (fuzzy match supported)"),
      },
    },
    async ({ id, name }) => {
      try {
        return ok(await service.play({ id, name }));
      } catch (err) {
        return fail(err);
      }
    }
  );

  server.registerTool(
    "play_url",
    {
      description:
        "Stream an https:// audio URL through Kenku FM's built-in playlist player (Howler -> Discord AudioPlayer).",
      inputSchema: {
        url: z.string().min(1).describe("Audio stream URL (https:// required by default)"),
        title: z.string().optional().describe("Optional display title for the player"),
      },
    },
    async ({ url, title }) => {
      try {
        return ok(await service.playUrl({ url, title }));
      } catch (err) {
        return fail(err);
      }
    }
  );

  server.registerTool(
    "stop",
    {
      description: "Stop current TabletopAudio / playlist playback.",
      inputSchema: {},
    },
    async () => {
      try {
        return ok(await service.stop());
      } catch (err) {
        return fail(err);
      }
    }
  );

  server.registerTool(
    "set_volume",
    {
      description: "Set Kenku FM playlist playback volume (0.0 to 1.0).",
      inputSchema: {
        volume: z.number().min(0).max(1).describe("Volume level between 0 and 1"),
      },
    },
    async ({ volume }) => {
      try {
        const applied = await service.setVolume(volume);
        return ok({ volume: applied });
      } catch (err) {
        return fail(err);
      }
    }
  );

  server.registerTool(
    "now_playing",
    {
      description:
        "Get current playback status, including active track, volume, and live player view telemetry when available.",
      inputSchema: {},
    },
    async () => {
      try {
        const state = await service.getState();
        let player: PlaylistPlaybackReply | null = null;
        if (getLivePlayback) {
          try {
            player = await getLivePlayback();
          } catch {
            // Player view unavailable or timed out; still return service state
          }
        }
        return ok(player ? { ...state, player } : state);
      } catch (err) {
        return fail(err);
      }
    }
  );

  return server;
}

/**
 * Mount a stateless Streamable HTTP MCP endpoint at `/mcp` on the existing
 * Fastify remote server. Inherits the server's optional bearer-token auth.
 */
export function registerMcp(
  fastify: FastifyInstance,
  service: TabletopAudioService,
  getLivePlayback?: LivePlaybackGetter
) {
  fastify.post(MCP_PATH, async (request, reply) => {
    const server = createKenkuMcpServer(service, getLivePlayback);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    reply.hijack();
    reply.raw.on("close", () => {
      transport.close().catch((): void => undefined);
      server.close().catch((): void => undefined);
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(request.raw, reply.raw, request.body);
    } catch (err) {
      if (!reply.raw.headersSent) {
        reply.raw.statusCode = 500;
        reply.raw.setHeader("content-type", "application/json");
        reply.raw.end(
          JSON.stringify({
            jsonrpc: "2.0",
            error: {
              code: -32603,
              message: err instanceof Error ? err.message : "Internal MCP error",
            },
            id: null,
          })
        );
      }
    }
  });

  const methodNotAllowed = async (_request: unknown, reply: any) => {
    reply.status(405).send({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed (stateless Streamable HTTP MCP endpoint)",
      },
      id: null,
    });
  };

  fastify.get(MCP_PATH, methodNotAllowed);
  fastify.delete(MCP_PATH, methodNotAllowed);
}
