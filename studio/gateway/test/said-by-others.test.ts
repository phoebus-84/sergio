// What an answer says in the words of another (the agent's program, the
// runtime) names no place of the machine, where the answer is no refusal:
// the health, a message the agent did not take, a unit whose stages could not
// be read. The agent and the runtime's service are stand-ins, which start nothing.

import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene } from "@studio/film";
import type { AgentSessionManager } from "../src/rpc/agent-sessions.js";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const place = vi.hoisted(() => ({ library: "", home: "" }));
vi.mock("../src/runtime/service.js", async (original) => ({
  ...(await original<object>()),
  makeExecutionService: () => ({
    // Refused for the film, thrown for its scene: the two ways it cannot be read.
    status: async (ref: { series: string }) => {
      const message = `EISDIR: illegal operation on a directory, read '${place.library}/tide/journal/events.jsonl'`;
      if (ref.series !== "_") throw new Error(message);
      return { ok: false, error: { code: "UNREADABLE", message } };
    },
  }),
}));

let dir: string;
let gateway: GatewayInstance;
let headers: Record<string, string>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "gw-said-by-others-"));
  place.library = join(dir, "library");
  place.home = join(dir, "home");
  for (const folder of ["home", "keys", "library/kitchen/series/basics/episodes/ep-one"]) mkdirSync(join(dir, folder), { recursive: true });
  createFilm(place.library, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(place.library, { film: "tide", slug: "010-shore", title: "The shore" });
  vi.stubEnv("HOME", place.home);
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
  config.libraryRoots = [place.library];
  config.logging.level = "fatal";
  const agent = {
    backend: "pi", label: "Pi", unavailable: null, activeSessions: 0,
    start: () => undefined, stop: async () => undefined, peek: () => null, get: () => null, listSessions: () => [],
    session: async () => { throw new Error(`spawn ${place.home}/bin/pi ENOENT`); },
    health: () => ({ status: "down", detail: `The last session did not start: spawn ${place.home}/bin/pi ENOENT` }),
  } as unknown as AgentSessionManager;
  gateway = await createGateway(config, resolveToken(config.token), undefined, { agent: () => agent });
  headers = { authorization: `Bearer ${gateway.token}` };
}, 60_000);
afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it("the health says the agent's program from the home folder", async () => {
  expect((await gateway.app.inject({ url: "/health" })).json().pi.detail).toBe("The last session did not start: spawn ~/bin/pi ENOENT");
});

it("a message the agent did not take says why from the home folder, in the answer and in the unit's record", async () => {
  const unit = "/api/channels/kitchen/series/basics/episodes/ep-one/agent";
  const sent = await gateway.app.inject({ method: "POST", url: `${unit}/messages`, headers, payload: { text: "hello" } });
  expect(sent.statusCode, sent.body).toBe(502);
  expect(sent.json().failure.error).toBe("Pi did not take the message: spawn ~/bin/pi ENOENT");
  expect((await gateway.app.inject({ url: `${unit}/session`, headers })).body).not.toContain(place.home);
});

it("a unit whose stages cannot be read says why from the library's top", async () => {
  const { unread } = (await gateway.app.inject({ url: "/api/films/tide/reviews/waiting", headers })).json();
  const reason = "EISDIR: illegal operation on a directory, read 'tide/journal/events.jsonl'";
  expect(unread).toEqual([{ unit: "tide/_/_", reason }, { unit: "tide/010-shore/_", reason }]);
});
