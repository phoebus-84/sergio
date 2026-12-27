// ---------------------------------------------------------------------------
// A request is answered once, though whoever sent it has gone (ADR-0124)
// ---------------------------------------------------------------------------
// Fastify takes a connection that closed under an answer for a failure of the
// route that gave it (`return reply.send(…)`, and every error), and answers
// again, with that failure, while the first answer is still in the `onSend`
// hooks. The second finds the headers written and throws where nobody
// catches it: the process ends, and with it every run it had at work.
// ---------------------------------------------------------------------------

import type { FastifyInstance } from "fastify";

/**
 * Let no second answer through once the connection is gone: nobody is there to
 * read it, and the first is on its way, with what is kept of it (requests/keys.ts).
 * A second one on a connection that is open is another thing, the error of a hook
 * that failed, and goes. Registered before every other `onSend` hook.
 */
export function registerOneAnswer(app: FastifyInstance): void {
  const answered = new WeakSet<object>();
  app.addHook("onSend", async (request, reply, payload) => {
    // Held for good, and let go with the request: a hook has no other way to end an answer.
    if (answered.has(request) && (reply.raw.destroyed || request.raw.socket.destroyed)) return new Promise<never>(() => {});
    answered.add(request);
    return payload;
  });
}
