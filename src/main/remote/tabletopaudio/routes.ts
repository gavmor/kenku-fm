import { Static, Type } from "@sinclair/typebox";
import { FastifyPluginCallback, FastifyReply } from "fastify";

import type { ReplyError } from "..";
import { TabletopAudioService, toApiError } from "./service";

/**
 * TabletopAudio HTTP routes (all under `/v1/tabletopaudio`).
 *
 * Errors use the module-wide shape `{ statusCode, error, message }`:
 *   400 invalid input · 404 unknown track · 502 source/network failure ·
 *   503 TabletopAudio source not attached.
 *
 * Shared types:
 *   Track = { id: string, name: string, description?: string, tags?: string[], url?: string }
 *   State = { playing: boolean, volume: number 0-1, track: Track | null }
 *
 * GET  /tracks?q=<text>&limit=<n>
 *        → 200 { tracks: Track[], total: number }
 *          `q` is a case-insensitive search over id, name, description, tags.
 *          `total` is the number of matches before `limit` is applied.
 * POST /play        body { id: string } | { name: string }
 *        → 200 State (playing the requested track) · 400 neither id nor name · 404 unknown track
 * POST /stop        (no body)
 *        → 200 State (playing: false, track: null)
 * GET  /volume      → 200 { volume: number }   (0..1)
 * PUT  /volume      body { volume: number }    (0..1, same scale as /v1/playlist/playback/volume;
 * POST /volume                                  out-of-range values are rejected with 400, not clamped)
 *        → 200 { volume: number }
 * GET  /state       → 200 State  (now playing)
 *
 * Live updates: see ./ws.ts (`/v1/tabletopaudio/ws`).
 */

const Track = Type.Object({
  id: Type.String(),
  name: Type.String(),
  description: Type.Optional(Type.String()),
  tags: Type.Optional(Type.Array(Type.String())),
  url: Type.Optional(Type.String()),
});

const State = Type.Object({
  playing: Type.Boolean(),
  volume: Type.Number(),
  track: Type.Union([Track, Type.Null()]),
});

const TracksQuery = Type.Object({
  q: Type.Optional(Type.String()),
  limit: Type.Optional(Type.Integer({ minimum: 1 })),
});
type TracksQueryType = Static<typeof TracksQuery>;

const TracksReply = Type.Object({
  tracks: Type.Array(Track),
  total: Type.Integer(),
});

const PlayRequest = Type.Object({
  id: Type.Optional(Type.String({ minLength: 1 })),
  name: Type.Optional(Type.String({ minLength: 1 })),
});
type PlayRequestType = Static<typeof PlayRequest>;

const PlayUrlRequest = Type.Object({
  url: Type.String({ minLength: 1 }),
  title: Type.Optional(Type.String()),
});
type PlayUrlRequestType = Static<typeof PlayUrlRequest>;

const VolumeBody = Type.Object({
  volume: Type.Number({ minimum: 0, maximum: 1 }),
});
type VolumeBodyType = Static<typeof VolumeBody>;

function fail(reply: FastifyReply, err: unknown) {
  const apiError = toApiError(err);
  reply.status(apiError.statusCode).send(apiError.toReply());
}

export const playUrlRoute: (
  service: TabletopAudioService
) => FastifyPluginCallback = (service) => (fastify, _, done) => {
  fastify.put<{
    Body: PlayUrlRequestType;
    Reply: Static<typeof State> | ReplyError;
  }>(
    "/",
    { schema: { body: PlayUrlRequest, response: { 200: State } } },
    async (request, reply) => {
      try {
        reply.status(200).send(await service.playUrl(request.body));
      } catch (err) {
        fail(reply, err);
      }
    }
  );
  done();
};

export const tabletopAudioRoutes: (
  service: TabletopAudioService
) => FastifyPluginCallback = (service) => (fastify, _, done) => {
  fastify.get<{
    Querystring: TracksQueryType;
    Reply: Static<typeof TracksReply> | ReplyError;
  }>(
    "/tracks",
    {
      schema: { querystring: TracksQuery, response: { 200: TracksReply } },
    },
    async (request, reply) => {
      try {
        const all = await service.listTracks(request.query.q);
        const tracks = request.query.limit
          ? all.slice(0, request.query.limit)
          : all;
        reply.status(200).send({ tracks, total: all.length });
      } catch (err) {
        fail(reply, err);
      }
    }
  );

  fastify.post<{
    Body: PlayRequestType;
    Reply: Static<typeof State> | ReplyError;
  }>(
    "/play",
    { schema: { body: PlayRequest, response: { 200: State } } },
    async (request, reply) => {
      try {
        reply.status(200).send(await service.play(request.body));
      } catch (err) {
        fail(reply, err);
      }
    }
  );

  fastify.post<{
    Body: PlayUrlRequestType;
    Reply: Static<typeof State> | ReplyError;
  }>(
    "/play-url",
    { schema: { body: PlayUrlRequest, response: { 200: State } } },
    async (request, reply) => {
      try {
        reply.status(200).send(await service.playUrl(request.body));
      } catch (err) {
        fail(reply, err);
      }
    }
  );

  fastify.post<{ Reply: Static<typeof State> | ReplyError }>(
    "/stop",
    { schema: { response: { 200: State } } },
    async (_request, reply) => {
      try {
        reply.status(200).send(await service.stop());
      } catch (err) {
        fail(reply, err);
      }
    }
  );

  fastify.get<{ Reply: { volume: number } | ReplyError }>(
    "/volume",
    {
      schema: { response: { 200: Type.Object({ volume: Type.Number() }) } },
    },
    async (_request, reply) => {
      try {
        reply.status(200).send({ volume: await service.getVolume() });
      } catch (err) {
        fail(reply, err);
      }
    }
  );

  fastify.route<{
    Body: VolumeBodyType;
    Reply: VolumeBodyType | ReplyError;
  }>({
    method: ["PUT", "POST"],
    url: "/volume",
    schema: { body: VolumeBody, response: { 200: VolumeBody } },
    handler: async (request, reply) => {
      try {
        const volume = await service.setVolume(request.body.volume);
        reply.status(200).send({ volume });
      } catch (err) {
        fail(reply, err);
      }
    },
  });

  fastify.get<{ Reply: Static<typeof State> | ReplyError }>(
    "/state",
    { schema: { response: { 200: State } } },
    async (_request, reply) => {
      try {
        reply.status(200).send(await service.getState());
      } catch (err) {
        fail(reply, err);
      }
    }
  );

  done();
};
