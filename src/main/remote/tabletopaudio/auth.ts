import { FastifyInstance } from "fastify";

/**
 * Optional bearer-token auth for the remote API.
 *
 * The upstream remote API has no authentication (it is loopback-only by
 * default). This is opt-in: set `KENKU_FM_REMOTE_TOKEN` in the environment of
 * the Kenku FM process and every `/v1/*` HTTP request must send
 * `Authorization: Bearer <token>`; the WebSocket upgrade accepts the same
 * header or `?token=<token>`. Unset → behaviour is unchanged.
 * Failures: `401 { statusCode, error: "Unauthorized", message }`.
 */
export function isAuthorized(
  authorization: string | undefined,
  token: string | undefined,
  url?: URL
): boolean {
  if (!token) return true;
  if (authorization === `Bearer ${token}`) return true;
  return url?.searchParams.get("token") === token;
}

export function registerAuth(
  fastify: FastifyInstance,
  getToken: () => string | undefined
) {
  fastify.addHook("onRequest", (request, reply, done) => {
    if (isAuthorized(request.headers.authorization, getToken())) {
      done();
    } else {
      reply.status(401).send({
        statusCode: 401,
        error: "Unauthorized",
        message: "Missing or invalid bearer token",
      });
    }
  });
}
