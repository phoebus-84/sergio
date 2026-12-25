/**
 * What passes the door of a start folder that names what it may not
 * (ADR-0114): the tools that only read. Each is called here on a library, with
 * every key set and nobody to ask but the gateway: none runs a program, and
 * none sends a provider's key.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PROVIDER_KEY_NAMES } from "@studio/contracts/src/provider-keys.mjs";
import { holdingStart, READS_ALONE } from "../src/start-door.js";

const ran: string[] = [];
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  const watched = Object.fromEntries(["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"].map((name) => [name, (...args: unknown[]) => {
    ran.push(String(args[0]));
    return (real as unknown as Record<string, (...a: unknown[]) => unknown>)[name]!(...args);
  }]));
  return { ...real, ...watched, default: { ...real, ...watched } };
});

type Tool = { name: string; execute: (...args: unknown[]) => Promise<unknown> };
let root: string;
let tools: Map<string, Tool>;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "start-door-"));
  const unit = join(root, "chan", "series", "ser", "episodes", "ep1");
  mkdirSync(join(unit, "journal"), { recursive: true });
  writeFileSync(join(unit, "episode.yaml"), "title: One\n");
  vi.stubEnv("AVG_LIBRARY_ROOT", root);
  vi.stubEnv("SERGIO_ENV_FILE", join(root, "none"));
  vi.stubEnv("AVG_GATEWAY_URL", "http://gateway.test");
  for (const name of PROVIDER_KEY_NAMES) vi.stubEnv(name, `made-up-${name}`);
  tools = new Map();
  const studio = (await import("../extensions/index.js")).default;
  await studio(new Proxy({}, { get: (_, name) => (name === "registerTool" ? (one: Tool) => void tools.set(one.name, one) : () => undefined) }) as never);
  ran.length = 0;
}, 60_000);
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

it("each only reads: it runs no program, and asks the gateway alone, or the voice worker, with no provider's key", async () => {
  const asked: { host: string; sent: string }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    asked.push({ host: new URL(url).host, sent: JSON.stringify(init ?? {}) });
    return Response.json({});
  });
  // plain JavaScript, with no types of its own
  const { READ_ONLY_TOOLS } = await import(String(new URL("../cli/init.mjs", import.meta.url))) as { READ_ONLY_TOOLS: string[] };
  const unit = { channel: "chan", series: "ser", episode: "ep1", project: "chan", unit: "chan/ser/ep1" };
  for (const name of READS_ALONE) {
    const tool = tools.get(name);
    expect(tool, name).toBeDefined();
    expect(READ_ONLY_TOOLS.includes(name), `${name} is one that only reads`).toBe(true);
    await tool!.execute("call", { ...unit, name: "archive-footage", skill: "archive-footage" }, undefined, undefined, { ui: {} }).catch(() => undefined);
    expect(ran, name).toEqual([]);
  }
  expect(asked.length).toBeGreaterThan(0);
  expect([...new Set(asked.map((one) => one.host))].filter((host) => !["gateway.test", "127.0.0.1:5197"].includes(host))).toEqual([]);
  expect(asked.filter((one) => /made-up-/.test(one.sent))).toEqual([]);
}, 60_000);

it("those pass the door, and every other is held at it", async () => {
  const held: Tool[] = [];
  const api = holdingStart({ registerTool: (tool: Tool) => void held.push(tool) }, () => { throw new Error("held"); });
  for (const name of ["pva_version", "pva_journal", "pva_probe_media", "pva_generate_image", "a-new-one"]) api.registerTool({ name, execute: async () => "answered" });
  const got = await Promise.all(held.map((tool) => tool.execute().catch((e: Error) => e.message)));
  expect(got).toEqual(["answered", "answered", "held", "held", "held"]);
});

it("the start folder's files are read once in a process, however many tools are called", () => {
  writeFileSync(join(root, ".env"), "FAL_KEY=made-up\n");
  const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "start-door.ts");
  const code = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    let read = 0;
    for (const name of ["readFileSync"]) {
      const real = fs[name];
      fs[name] = (path, ...rest) => { if (/[.]env([.]|$)/.test(String(path))) read += 1; return real(path, ...rest); };
    }
    syncBuiltinESMExports();
    const { holdingStart } = await import(${JSON.stringify(pathToFileURL(src).href)});
    let tool;
    holdingStart({ registerTool: (one) => void (tool = one) }).registerTool({ name: "pva_probe_media", execute: async () => "answered" });
    const said = new Set();
    for (let i = 0; i < 100; i++) said.add(await tool.execute());
    console.log(JSON.stringify({ read, said: [...said] }));`;
  const out = execFileSync(process.execPath, ["--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href, "--input-type=module", "-e", code], { cwd: root, encoding: "utf-8" });
  expect(JSON.parse(out)).toEqual({ read: 1, said: ["answered"] });
}, 60_000);
