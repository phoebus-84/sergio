// ---------------------------------------------------------------------------
// A film is made only where nothing has its name
// ---------------------------------------------------------------------------
// A folder that stands in the library is a channel, empty or not, and what is
// written in it is judged as a channel's. A film asked for by its name is
// refused, `name-taken`, whoever asks, and whatever is being written in it: a
// write that was judged stands, and what it was judged by is not changed.
//
// Stepped: the film is asked for once the write is judged, before it is made,
// in this process and in one of the agent's own. Then both at once, by the
// routes, a fixed number of times.
// ---------------------------------------------------------------------------

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fork, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { askedThrough, inOneGo } from "@studio/contracts/src/doors.mjs";
import { writeFiles } from "@studio/contracts/src/file-history.mjs";
import { createFilm } from "@studio/film";
import { loadConfig } from "../src/config/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const savedRoot = process.env.AVG_LIBRARY_ROOT;
/** How many names are asked for, by each. */
const ROUNDS = 150;
const FILE = "scenes/010-a/shots/010-x/artifacts/cut-record.json";
let gateway: GatewayInstance;
let tool: ChildProcess;
let top: string;
let root: string;
let person = "";
const answer = <T>() => new Promise<T>((resolve, reject) => {
  const ended = (code: number | null) => reject(new Error(`the tool's process ended (${code})`));
  tool.once("exit", ended);
  tool.once("message", (message) => { tool.off("exit", ended); resolve(message as T); });
});
const filmByTool = (slug: string) => {
  const next = answer<{ failed: boolean; text: string }>();
  tool.send({ tool: "pva_create_film", params: { slug, title: "New" } });
  return next.then(({ failed, text }) => (failed ? text : "made"));
};
const filmBy = (by: "agent" | "human") => (slug: string) => askedThrough({ by, entry: "a test" }, () => inOneGo(root, () => createFilm(root, { slug, title: "New" }))).then(() => "made", (error: Error) => error.message);
const ask = (method: "POST" | "PUT", url: string, payload: object, by = "the-agent") => gateway.app.inject({ method, url, payload, headers: { authorization: `Bearer ${by}` } });

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  top = realpathSync(mkdtempSync(join(tmpdir(), "gw-film-name-")));
  root = join(top, "library");
  mkdirSync(root);
  const config = loadConfig();
  config.token.file = join(top, "token");
  config.operatorKey.file = join(top, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "silent";
  gateway = await createGateway(config, "the-agent");
  await gateway.app.ready();
  person = readFileSync(config.operatorKey.file, "utf-8").trim();
  tool = fork(fileURLToPath(new URL("./support/tool-process.ts", import.meta.url)), [], { execArgv: ["--import", "tsx"], env: { PATH: process.env.PATH, HOME: top, AVG_LIBRARY_ROOT: root }, stdio: ["ignore", "ignore", "inherit", "ipc"] });
  expect(await answer()).toBe("ready");
}, 120_000);
afterAll(async () => {
  tool?.kill();
  await gateway?.app.close();
  rmSync(top, { recursive: true, force: true });
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
});

const MAKERS: [who: string, make: (slug: string) => Promise<string>][] = [
  ["the agent, in this process", filmBy("agent")],
  ["the agent, in a process of its own", filmByTool],
  ["a person", filmBy("human")],
];

describe.each(MAKERS)("a film asked for by %s", (who, make) => {
  const word = who.replace(/[^a-z]+/g, "-");

  it("is refused where a folder stands, empty or not, and nothing is made", async () => {
    for (const [slug, holds] of [[`${word}-empty`, []], [`${word}-holds`, ["notes.md"]]] as const) {
      mkdirSync(join(root, slug));
      for (const name of holds) writeFileSync(join(root, slug, name), "x");
      expect(await make(slug)).toMatch(/a film needs its own name/);
      expect(readdirSync(join(root, slug))).toEqual(holds);
    }
  });

  it("is not made in a folder that something is being written in, once that is judged", async () => {
    for (const origin of ["agent", "human"] as const) {
      const slug = `${word}-${origin}-judged`;
      mkdirSync(join(root, slug));
      const films: string[] = [];
      const { outcome } = await writeFiles({ root, levelDir: join(root, slug), unit: null, origin, writer: "gateway" }, [{ path: FILE, content: Buffer.from("{}") }], {
        allow: async () => { films.push(await make(slug)); return null; },
      });
      expect([outcome, films.filter((film) => film === "made"), existsSync(join(root, slug, "film.yaml"))], origin).toEqual(["written", [], false]);
    }
  });
});

it.each<[string, (slug: string) => Promise<string>]>([
  ["the agent, through the gateway", async (slug) => ((await ask("POST", "/api/films", { slug, title: "New" })).statusCode === 201 ? "made" : "refused")],
  ["the agent, in a process of its own", filmByTool],
  ["a person, through the gateway", async (slug) => ((await ask("POST", "/api/films", { slug, title: "New" }, person)).statusCode === 201 ? "made" : "refused")],
])("a file written in an empty folder and a film of its name, asked for at once by %s, are never both there", async (who, make) => {
  const both: string[] = [];
  const after = async (ms: number) => { for (const end = performance.now() + ms; performance.now() < end;) await new Promise((resolve) => setImmediate(resolve)); };
  // The film is ahead by `lead` milliseconds, or, below nought, the file is: sought where the one no longer finds the other there.
  let [lead, step, last] = [0, 1, ""];
  for (let n = 0; n < ROUNDS; n += 1) {
    const slug = `${who.replace(/[^a-z]+/g, "-")}-${n}`;
    mkdirSync(join(root, slug));
    const ahead = lead + (Math.random() - 0.5) * step;
    const [film, { statusCode }] = await Promise.all([
      after(-ahead).then(() => make(slug)),
      after(ahead).then(() => ask("PUT", `/api/channels/${slug}/files`, { path: FILE, content: "{}" })),
    ]);
    const first = film === "made" ? "film" : "file";
    if (film === "made" && statusCode === 200) both.push(slug);
    step = Math.min(first === last ? step * 2 : Math.max(step / 2, 0.25), 4);
    last = first;
    lead += first === "film" ? -step : step;
    // While no film is made there, every lead is gone through, time and again.
    if (Math.abs(lead) > 20) lead = -20 * Math.sign(lead);
    rmSync(join(root, slug), { recursive: true });
  }
  expect(both).toEqual([]);
}, 180_000);
