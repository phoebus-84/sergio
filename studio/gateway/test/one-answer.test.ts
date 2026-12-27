// A connection that drops is answered once: twice ended the gateway's process (ADR-0124).
import { afterEach, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { connect, type Socket } from "node:net";
import { registerErrorHandler } from "../src/errors/middleware.js";
import { registerOneAnswer } from "../src/requests/one-answer.js";

let app: FastifyInstance | undefined;
afterEach(async () => { await app?.close(); app = undefined; });

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { open, opened };
};
/** Once what a closed connection set going has been gone through. */
const settled = async () => { for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve)); };

for (const [how, answer] of [
  ["an error", () => { throw new Error("fault"); }],
  ["an answer the route returns", (reply: { status: (code: number) => { send: (body: unknown) => unknown } }) => reply.status(202).send({ taken: true })],
] as const) {
  for (const when of ["before its answer", "while its answer is on its way"]) {
    it(`${how}, the connection dropped ${when}: one answer`, async () => {
      app = Fastify();
      const [atRoute, route, atSend, send, gone] = [gate(), gate(), gate(), gate(), gate()];
      registerOneAnswer(app);
      let answers = 0;
      app.addHook("onSend", async (_request, _reply, payload) => {
        answers += 1;
        atSend.open();
        await send.opened;
        return payload;
      });
      registerErrorHandler(app);
      app.post("/work", async (request, reply) => {
        request.raw.socket.once("close", gone.open);
        atRoute.open();
        await route.opened;
        return answer(reply as never) as never;
      });
      const { hostname, port } = new URL(await app.listen({ port: 0, host: "127.0.0.1" }));
      const socket: Socket = connect(Number(port), hostname);
      socket.on("error", () => {});
      socket.write("POST /work HTTP/1.1\r\nHost: here\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}");
      await atRoute.opened;
      if (when === "before its answer") {
        socket.destroy();
        await gone.opened;
        route.open();
        await atSend.opened;
      } else {
        route.open();
        await atSend.opened;
        socket.destroy();
        await gone.opened;
      }
      await settled();
      expect(answers).toBe(1);
      send.open();
      await settled();
      expect(answers).toBe(1);
    });
  }
}

it("the error of a hook that failed is still answered, where somebody is there", async () => {
  app = Fastify();
  registerOneAnswer(app);
  let failed = false;
  app.addHook("onSend", async (_request, _reply, payload) => {
    if (!failed) { failed = true; throw new Error("a hook"); }
    return payload;
  });
  registerErrorHandler(app);
  app.post("/work", async () => ({ done: true }));
  const response = await fetch(`${await app.listen({ port: 0, host: "127.0.0.1" })}/work`, { method: "POST" });
  expect([response.status, ((await response.json()) as { error: string }).error]).toEqual([500, "INTERNAL"]);
});
