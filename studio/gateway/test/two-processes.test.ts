// ---------------------------------------------------------------------------
// A person and the agent ask for one new name at once, from two processes
// ---------------------------------------------------------------------------
// The gateway is this process, and the agent's tool a second one, as they run.
// For each new name the tool is told to make a unit and a person asks the
// gateway for the same. One of them is ahead by a lead, sought where the two
// really meet: whoever won, the other is given more of it, by twice as much
// while the same one wins and half as much once it does not. So each wins
// some on a machine of any speed; no time proves anything here.
//
// It is a sieve, not a proof: a fault met once in some hundred names can pass a
// run of it. What holds the order itself are the stepped tests, each at every
// one of its steps: agent/tests/workspace-authoring-replaced.test.ts (an
// episode's folders before its files; what the tool does when a person's unit
// comes between two of its asks) and create-units.test.ts (the route's rename).
//
// Whoever won, the unit has every file and folder of its kind, one of the two
// says it made it, and nothing of a making is left beside it.
// ---------------------------------------------------------------------------

import { afterAll, beforeAll, expect, it } from "vitest";
import { fork, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

interface Answer { failed: boolean; code?: string; text: string; details?: { workspace: { createdFiles: string[]; existingFiles: string[]; late?: { code: string } } } }

const savedRoot = process.env.AVG_LIBRARY_ROOT;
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
const byTool = (name: string, params: object) => { const next = answer<Answer>(); tool.send({ tool: name, params }); return next; };
const byPerson = (url: string, payload: object) => gateway.app.inject({ method: "POST", url, payload, headers: { authorization: `Bearer ${person}` } });

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  top = realpathSync(mkdtempSync(join(tmpdir(), "gw-two-processes-")));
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

/** Every file and folder of a unit, by its place in it. */
const all = (dir: string, at = dir): string[] => readdirSync(at, { withFileTypes: true }).flatMap((entry) => {
  const each = join(at, entry.name);
  return entry.isDirectory() ? [`${relative(dir, each)}/`, ...all(dir, each)] : [relative(dir, each)];
}).sort();
/** Once `ms` are over: by turns of the loop, finer than a timer is. */
const after = async (ms: number) => { for (const end = performance.now() + ms; performance.now() < end;) await new Promise((resolve) => setImmediate(resolve)); };

const text = { title: "New", description: "x" };
const KINDS: [kind: string, place: (name: string) => string, mark: string, tool: [name: string, params: (slug: string) => object], url: string][] = [
  ["a channel", (name) => name, "channel.json", ["pva_create_channel", (slug) => ({ slug, ...text })], "/api/channels"],
  ["a series", (name) => `harbour/series/${name}`, "series.json", ["pva_create_series", (slug) => ({ channel: "harbour", slug, ...text })], "/api/channels/harbour/series"],
  ["an episode", (name) => `harbour/series/boats/episodes/${name}`, "episode.json", ["pva_create_episode", (slug) => ({ channel: "harbour", series: "boats", slug, ...text })], "/api/channels/harbour/series/boats/episodes"],
];
/** How many names are asked for, of each kind: a few for the lead to be found by, and the rest about it. */
const ROUNDS = 120;

it.each(KINDS)("%s: whoever is first has it, whole, and the other is told", async (kind, place, mark, [name, params], url) => {
  if (kind !== "a channel") expect((await byPerson("/api/channels", { slug: "harbour", ...text })).statusCode).toBeLessThan(500);
  if (kind === "an episode") expect((await byPerson("/api/channels/harbour/series", { slug: "boats", ...text })).statusCode).toBeLessThan(500);
  // What a unit of the kind has, by whom it is made with nobody beside: the two make the same.
  const word = kind.split(" ")[1]!;
  expect(await byTool(name, params(`${word}-by-tool`))).toMatchObject({ failed: false });
  expect((await byPerson(url, { slug: `${word}-by-person`, ...text })).statusCode).toBe(201);
  const whole = { tool: all(join(root, place(`${word}-by-tool`))), person: all(join(root, place(`${word}-by-person`))) };
  const won = { tool: 0, person: 0 };
  // The tool is ahead by `lead` milliseconds, or, below nought, the person is.
  let [lead, step, last] = [0, 1, ""];
  for (let n = 0; n < ROUNDS; n += 1) {
    const slug = `${word}-${n}`;
    const ahead = lead + (Math.random() - 0.5) * step;
    const [tooled, posted] = await Promise.all([
      after(-ahead).then(() => byTool(name, params(slug))),
      after(ahead).then(() => byPerson(url, { slug, ...text })),
    ]);
    const said = `${slug}, the tool ahead by ${ahead} ms: ${tooled.text} | ${posted.body}`;
    expect(tooled.failed, said).toBe(false);
    const { createdFiles, existingFiles, late } = tooled.details!.workspace;
    const byTheTool = createdFiles.includes(join(place(slug), mark));
    const winner = byTheTool ? "tool" : "person";
    won[winner] += 1;
    // One of the two says it made it.
    expect([posted.statusCode, posted.json().error], said).toEqual(byTheTool ? [409, "name-taken"] : [201, undefined]);
    if (byTheTool) expect([existingFiles, late], said).toEqual([[], undefined]);
    else expect([createdFiles, late?.code ?? "made-meanwhile"], said).toEqual([[], "made-meanwhile"]);
    // Whole, and with no more in it than a unit has.
    expect(all(join(root, place(slug))), said).toEqual(whole[winner]);
    expect(readdirSync(dirname(join(root, place(slug)))).filter((each) => each.startsWith(".") && each !== ".locks"), said).toEqual([]);
    step = winner === last ? step * 2 : Math.max(step / 2, 0.25);
    last = winner;
    lead += winner === "tool" ? -step : step;
  }
  expect(Math.min(won.tool, won.person), JSON.stringify(won)).toBeGreaterThan(ROUNDS / 10);
}, 180_000);
