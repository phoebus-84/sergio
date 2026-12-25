// A channel, a series and an episode are made for the agent beside another
// process that moves things in the library: looked at again, they are made; and
// one that is refused leaves nothing where it was to be (contracts doors.mjs).
//
// The other process is told of here, as it tells of itself, while the library
// is looked at: no clock is counted on.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { looks } from "@studio/contracts/src/doors.mjs";
import { answering } from "@studio/contracts/src/look-thread.mjs";
import { threads } from "@studio/contracts/src/look-threads.mjs";
import { loadConfig } from "../src/config/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const was = { ...threads };
const savedRoot = process.env.AVG_LIBRARY_ROOT;
let gateway: GatewayInstance;
let top: string;
let root: string;
/** How many moves are still to be told, one at each thing a look asks. */
let moves = 0;
const at = (...parts: string[]) => join(root, ...parts);
const post = (url: string, payload: object) => gateway.app.inject({ method: "POST", url, payload, headers: { authorization: "Bearer the-agent" } });

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  threads.begin = () => {
    const answer = answering();
    let calls = 1;
    return {
      ask: (question: never, done: (error: Error | null, value?: unknown) => void) => {
        calls += 1;
        if (moves > 0) {
          moves -= 1;
          mkdirSync(at(".locks"), { recursive: true });
          appendFileSync(at(".locks/moves"), ".");
        }
        setImmediate(() => done(null, answer(question)));
      },
      beats: () => (calls += 1), leave: () => undefined, end: () => undefined,
    } as never;
  };
  top = realpathSync(mkdtempSync(join(tmpdir(), "gw-made-beside-")));
  root = join(top, "library");
  mkdirSync(root);
  const config = loadConfig();
  config.token.file = join(top, "token");
  config.operatorKey.file = join(top, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "fatal";
  gateway = await createGateway(config, "the-agent");
  await gateway.app.ready();
}, 60_000);
beforeEach(() => { moves = 0; });
afterAll(async () => {
  await gateway?.app.close();
  Object.assign(threads, was);
  rmSync(top, { recursive: true, force: true });
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
});

const KINDS: [kind: string, dir: (name: string) => string, ask: (name: string) => [url: string, payload: object]][] = [
  ["a channel", (name) => name, (slug) => ["/api/channels", { slug, title: "New" }]],
  ["a series", (name) => `harbour/series/${name}`, (slug) => ["/api/channels/harbour/series", { slug, title: "New" }]],
  ["an episode", (name) => `harbour/series/boats/episodes/${name}`, (slug) => ["/api/channels/harbour/series/boats/episodes", { slug, title: "New" }]],
  ["an episode begun by the runtime", (name) => `harbour/series/boats/episodes/${name}`, (name) => [`/api/channels/harbour/series/boats/episodes/${name}/init`, {}]],
];

describe.each(KINDS)("%s", (kind, dir, ask) => {
  const word = kind.replaceAll(" ", "-");
  const beside = (name: string) => { try { return readdirSync(join(at(dir(name)), "..")).filter((each) => each.includes(name)); } catch { return []; } };
  beforeAll(async () => {
    moves = 0;
    if (!existsSync(at("harbour"))) expect((await post("/api/channels", { slug: "harbour", title: "Harbour" })).statusCode).toBe(201);
    if (!existsSync(at("harbour/series/boats"))) expect((await post("/api/channels/harbour/series", { slug: "boats", title: "Boats" })).statusCode).toBe(201);
  });

  it("is made though something is moved while the library is looked at, time and again", async () => {
    for (let n = 1; n <= 6; n += 1) {
      moves = 4 * n;
      const made = await post(...ask(`${word}-${n}`));
      expect(made.statusCode, made.body).toBeLessThan(300);
      expect(moves).toBe(0);
      expect(existsSync(at(dir(`${word}-${n}`)))).toBe(true);
      expect(beside(`${word}-${n}`)).toEqual([`${word}-${n}`]);
    }
  });

  it("is refused where the moves never end, and leaves nothing where it was to be", async () => {
    const most = looks.most;
    looks.most = 3;
    moves = Infinity;
    try {
      const refused = await post(...ask(`${word}-never`));
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json()).toMatchObject({ error: "FILE_BUSY" });
      expect(beside(`${word}-never`)).toEqual([]);
    } finally {
      looks.most = most;
    }
  });
}, 60_000);

it("the first series of a channel, and the first episode of a series, are refused with no folder left for them", async () => {
  mkdirSync(at("bare/.workspace"), { recursive: true });
  mkdirSync(at("harbour/series/empty/.workspace"), { recursive: true });
  const most = looks.most;
  looks.most = 2;
  moves = Infinity;
  try {
    for (const url of ["/api/channels/bare/series", "/api/channels/harbour/series/empty/episodes"]) {
      const refused = await post(url, { slug: "first", title: "First" });
      expect(refused.statusCode, refused.body).toBe(409);
    }
  } finally {
    looks.most = most;
  }
  expect([readdirSync(at("bare")), readdirSync(at("harbour/series/empty"))]).toEqual([[".workspace"], [".workspace"]]);
});
