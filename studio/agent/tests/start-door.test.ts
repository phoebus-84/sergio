/**
 * What passes the door of a start folder that is not only keys (ADR-0114), and
 * that nothing leaves the process there: every tool the studio registers and
 * every event it listens to is called on a library, with every key set, and
 * whoever is asked or run is written down. A tool or a caller added later is
 * called here too.
 */
import { AsyncLocalStorage, createHook } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PROVIDER_KEY_NAMES } from "@studio/contracts/src/provider-keys.mjs";
import { holdingStart, READS_ALONE } from "../src/start-door.js";

const left = vi.hoisted(() => [] as string[]);
/** How many turns of the process a read of the file of keys takes: a busy machine's, when a test says so. */
const reading = vi.hoisted(() => ({ turns: 0 }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const readFile = async (...args: Parameters<typeof real.readFile>) => {
    if (args[0] === process.env.SERGIO_ENV_FILE) for (let i = 0; i < reading.turns; i++) await new Promise((done) => setImmediate(done));
    return real.readFile(...args);
  };
  return { ...real, readFile, default: { ...real, readFile } };
});
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  const watched = Object.fromEntries(["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"].map((name) => [name, (...args: unknown[]) => {
    left.push(`ran ${String(args[0])}`);
    return (real as unknown as Record<string, (...a: unknown[]) => unknown>)[name]!(...args);
  }]));
  return { ...real, ...watched, default: { ...real, ...watched } };
});
vi.mock("ws", async (original) => {
  class WebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = 3;
    constructor(url: string) { left.push(`socket ${url}`); }
    on() { return this; }
    send() { /* nobody hears */ }
    close() { /* it never opened */ }
  }
  return { ...(await original<object>()), WebSocket, default: WebSocket };
});

type Tool = { name: string; execute: (...args: unknown[]) => Promise<unknown> };
type Heard = [event: string, act: (event: unknown, ctx: unknown) => unknown];
/** What the process keeps of its start folder: set here as a folder's files would have. */
const start = (globalThis as unknown as Record<symbol, { foreign: { name: string; file: string } | null }>)[Symbol.for("@av/start-environment")]!;
let root: string;
let tools: Map<string, Tool>;
let heard: Heard[];
const ui = { notify: () => undefined, setStatus: () => undefined, setWidget: () => undefined };
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "start-door-"));
  const unit = join(root, "chan", "series", "ser", "episodes", "ep1");
  mkdirSync(join(unit, "journal"), { recursive: true });
  mkdirSync(join(root, ".render"));
  writeFileSync(join(unit, "episode.yaml"), "title: One\n");
  // a machine of the operator's, asked over ssh by whatever asks the machines
  writeFileSync(join(root, ".render", "machines.json"), JSON.stringify({ machines: { box: { host: "box.invalid", roles: ["remotion"] } } }));
  vi.stubEnv("AVG_LIBRARY_ROOT", root);
  vi.stubEnv("SERGIO_ENV_FILE", join(root, "none"));
  vi.stubEnv("AVG_GATEWAY_URL", "http://gateway.test");
  vi.stubEnv("AVG_TTS_WORKER_URL", "http://worker.test");
  vi.stubEnv("AVG_GATEWAY_TOKEN", "made-up-gateway");
  for (const name of PROVIDER_KEY_NAMES) vi.stubEnv(name, `made-up-${name}`);
  vi.stubGlobal("fetch", async (url: string | URL | Request) => {
    left.push(`asked ${new URL(url instanceof Request ? url.url : url).host}`);
    // the answer is not of the caller's work: one that is not read keeps a stream open
    return work.exit(() => Response.json({}));
  });
  tools = new Map();
  heard = [];
  const studio = (await import("../extensions/index.js")).default;
  await studio(new Proxy({}, { get: (_, name) => (
    name === "registerTool" ? (one: Tool) => void tools.set(one.name, one)
    : name === "on" ? (event: string, act: Heard[1]) => void heard.push([event, act])
    : () => undefined) }) as never);
  left.length = 0;
}, 60_000);
afterEach(() => {
  start.foreign = null;
  reading.turns = 0;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

const UNIT = { channel: "chan", series: "ser", episode: "ep1", project: "chan", unit: "chan/ser/ep1", name: "archive-footage", skill: "archive-footage" };
const call = (tool: Tool) => tool.execute("call", { ...UNIT }, undefined, undefined, { ui, cwd: root }).then((r) => JSON.stringify(r), (e: Error) => e.message);

/** The promises made in a piece of work, by whatever it began too, that are still waited for: neither settled, nor run, as the one an `await` makes is. */
const work = new AsyncLocalStorage<Set<number>>();
const works = new Set<Set<number>>();
const done = (id: number) => { for (const open of works) open.delete(id); };
const promises = createHook({ init: (id, type) => { if (type === "PROMISE") work.getStore()?.add(id); }, promiseResolve: done, after: done });
/** Does `act`, and is done when all that it began is, waited for by it or not: an async function that goes on has a promise that is not settled. */
async function whole(act: () => Promise<void>): Promise<void> {
  const open = new Set<number>();
  works.add(open);
  promises.enable();
  try {
    await work.run(open, act);
    while (open.size > 0) await new Promise((next) => setImmediate(next));
  } finally {
    works.delete(open);
    if (works.size === 0) promises.disable();
  }
}
/** What the start of a session asks by itself, and what is asked at each of its rounds after, to the end of each. */
async function session() {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  await whole(async () => {
    for (const [event, act] of heard) if (event === "session_start") await act({}, { ui, cwd: root, hasUI: false });
    await vi.advanceTimersByTimeAsync(120_000);
  });
}

it("the tools that read ask nobody, run nothing and need no program: health alone asks, and says so when it may not", async () => {
  // plain JavaScript, with no types of its own
  const { READ_ONLY_TOOLS } = await import(String(new URL("../cli/init.mjs", import.meta.url))) as { READ_ONLY_TOOLS: string[] };
  for (const name of READS_ALONE) {
    expect(tools.get(name), name).toBeDefined();
    expect(READ_ONLY_TOOLS.includes(name), `${name} is one that only reads`).toBe(true);
    left.length = 0;
    await call(tools.get(name)!);
    expect([...new Set(left)], name).toEqual(name === "pva_health" ? ["asked gateway.test", "asked worker.test"] : []);
  }
}, 60_000);

it("in a folder that is not only keys nothing leaves the process: no tool, and nothing a session asks by itself", async () => {
  // it does ask, in a folder of keys, however long it takes to read them: and by the end of it nothing of it is left to ask
  reading.turns = 1_000;
  await session();
  expect(left.filter((one) => one === "asked gateway.test").length).toBeGreaterThan(4);
  expect(left).toEqual(expect.arrayContaining(["asked gateway.test", expect.stringMatching(/^socket /)]));
  vi.useRealTimers();
  start.foreign = { name: "HTTP_PROXY", file: join(root, ".env") };
  left.length = 0;
  // the extension's own state is made again, as at a start
  heard = [];
  await (await import("../extensions/index.js")).default(new Proxy({}, { get: (_, name) => (
    name === "registerTool" ? (one: Tool) => void tools.set(one.name, one)
    : name === "on" ? (event: string, act: Heard[1]) => void heard.push([event, act])
    : () => undefined) }) as never);
  await session();
  vi.useRealTimers();
  expect(left, "a session's start").toEqual([]);
  for (const tool of tools.values()) {
    const said = await call(tool);
    expect(left, tool.name).toEqual([]);
    if (!READS_ALONE.has(tool.name) || tool.name === "pva_health") expect(said, tool.name).toContain("names HTTP_PROXY");
    else expect(said, tool.name).not.toContain("HTTP_PROXY");
  }
}, 60_000);

it("those pass the door, and every other is held at it", async () => {
  const held: Tool[] = [];
  const api = holdingStart({ registerTool: (tool: Tool) => void held.push(tool) }, () => { throw new Error("held"); });
  for (const name of ["pva_version", "pva_diagnostics", "pva_channels", "pva_probe_media", "pva_generate_image", "a-new-one"]) api.registerTool({ name, execute: async () => "answered" });
  const got = await Promise.all(held.map((tool) => tool.execute().catch((e: Error) => e.message)));
  expect(got).toEqual(["answered", "answered", "held", "held", "held", "held"]);
});

/** Runs `code` by a Node of its own, in the scratch folder, with a count of the reads of its .env. */
function counted(code: string): unknown {
  const text = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    let read = 0;
    const count = (path) => { if (/[.]env$/.test(String(path))) read += 1; };
    for (const name of ["readFileSync", "openSync"]) {
      const real = fs[name];
      fs[name] = (path, ...rest) => { count(path); return real(path, ...rest); };
    }
    const later = fs.promises.readFile;
    fs.promises.readFile = (path, ...rest) => { count(path); return later(path, ...rest); };
    syncBuiltinESMExports();
    ${code}`;
  const out = execFileSync(process.execPath, ["--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href, "--input-type=module", "-e", text], { cwd: root, encoding: "utf-8", env: { PATH: process.env.PATH, HOME: root } });
  return JSON.parse(out);
}
const source = (name: string) => JSON.stringify(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "..", "src", name)).href);

it("the start folder's files are read once in a process, however many tools are called; and once more for each configuration asked", () => {
  writeFileSync(join(root, ".env"), "FAL_KEY=made-up\n");
  expect(counted(`
    const { holdingStart } = await import(${source("start-door.ts")});
    let tool;
    holdingStart({ registerTool: (one) => void (tool = one) }).registerTool({ name: "pva_probe_media", execute: async () => "answered" });
    const said = new Set();
    for (let i = 0; i < 100; i++) said.add(await tool.execute());
    const door = read;
    const { resolveConfig } = await import(${source("config.ts")});
    for (let i = 0; i < 10; i++) await resolveConfig();
    console.log(JSON.stringify({ door, configurations: read - door, said: [...said] }));`)).toEqual({ door: 1, configurations: 10, said: ["answered"] });
}, 60_000);
