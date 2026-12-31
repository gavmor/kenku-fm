import { Static, Type } from "@sinclair/typebox";
import { FastifyPluginCallback } from "fastify";

import { HarnessManager } from "../../../harness/HarnessManager";
import { HarnessConfig, HarnessEvent, LlmProviderId } from "../../../../types/harness";

const HarnessConfigPatch = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
  textChannelId: Type.Optional(Type.String()),
  wakeWord: Type.Optional(Type.String()),
  silenceMs: Type.Optional(Type.Integer({ minimum: 100, maximum: 10000 })),
  maxUtteranceMs: Type.Optional(Type.Integer({ minimum: 1000, maximum: 120000 })),
  duckVolume: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
  stt: Type.Optional(
    Type.Object({
      url: Type.Optional(Type.String()),
      model: Type.Optional(Type.String()),
      apiKeyRef: Type.Optional(Type.String()),
    })
  ),
  llm: Type.Optional(
    Type.Object({
      provider: Type.Optional(
        Type.Union([
          Type.Literal("openai-compatible"),
          Type.Literal("gemini-live"),
          Type.Literal("ollama-local"),
          Type.Literal("pi"),
        ])
      ),
      model: Type.Optional(Type.String()),
      baseUrl: Type.Optional(Type.String()),
      apiKeyRef: Type.Optional(Type.String()),
    })
  ),
});

type HarnessConfigPatchType = Static<typeof HarnessConfigPatch>;

/**
 * REST + SSE routes for the voice harness (RFC 0001 §6):
 *   GET  /v1/harness         -> { config, state }
 *   PUT  /v1/harness         -> { config, state }
 *   GET  /v1/harness/events  -> text/event-stream of HarnessEvent JSON payloads
 */
export const harnessRoutes: (
  getHarness: () => HarnessManager | null | undefined
) => FastifyPluginCallback = (getHarness) => (fastify, _, done) => {
  const unavailableReply = {
    statusCode: 503,
    error: "Service Unavailable",
    message: "Voice harness is not attached",
  };

  fastify.get("/", async (_request, reply) => {
    const harness = getHarness();
    if (!harness) {
      reply.status(503).send(unavailableReply);
      return;
    }
    reply.status(200).send({
      config: harness.getConfig(),
      state: harness.getState(),
    });
  });

  fastify.put<{ Body: HarnessConfigPatchType }>(
    "/",
    { schema: { body: HarnessConfigPatch } },
    async (request, reply) => {
      const harness = getHarness();
      if (!harness) {
        reply.status(503).send(unavailableReply);
        return;
      }
      const body = request.body;
      const current = harness.getConfig();
      const patch: Partial<HarnessConfig> = {
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.textChannelId !== undefined
          ? { textChannelId: body.textChannelId }
          : {}),
        ...(body.wakeWord !== undefined ? { wakeWord: body.wakeWord } : {}),
        ...(body.silenceMs !== undefined ? { silenceMs: body.silenceMs } : {}),
        ...(body.maxUtteranceMs !== undefined
          ? { maxUtteranceMs: body.maxUtteranceMs }
          : {}),
        ...(body.duckVolume !== undefined ? { duckVolume: body.duckVolume } : {}),
        ...(body.stt
          ? {
              stt: {
                url: body.stt.url ?? current.stt.url,
                model: body.stt.model ?? current.stt.model,
                apiKeyRef: body.stt.apiKeyRef ?? current.stt.apiKeyRef,
              },
            }
          : {}),
        ...(body.llm
          ? {
              llm: {
                provider: (body.llm.provider ?? current.llm.provider) as LlmProviderId,
                model: body.llm.model ?? current.llm.model,
                baseUrl: body.llm.baseUrl ?? current.llm.baseUrl,
                apiKeyRef: body.llm.apiKeyRef ?? current.llm.apiKeyRef,
              },
            }
          : {}),
      };

      const updated = await harness.updateConfig(patch);
      reply.status(200).send(updated);
    }
  );

  fastify.get("/events", (request, reply) => {
    const harness = getHarness();
    if (!harness) {
      reply.status(503).send(unavailableReply);
      return;
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });

    const writeEvent = (event: HarnessEvent) => {
      if (!reply.raw.writableEnded) {
        reply.raw.write(`event: ${event.t}\ndata: ${JSON.stringify(event)}\n\n`);
      }
    };

    // Immediately emit current state on connect
    writeEvent({ t: "state", state: harness.getState() });

    const unsubscribe = harness.subscribe(writeEvent);
    const keepalive = setInterval(() => {
      if (!reply.raw.writableEnded) {
        reply.raw.write(": keepalive\n\n");
      }
    }, 15000);

    request.raw.on("close", () => {
      clearInterval(keepalive);
      unsubscribe();
    });
  });

  done();
};
