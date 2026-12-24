// How a unit's assets were made, each time (ADR-0105): a whole gateway over a
// scratch library with the studio's own tools, the provider faked at fetch.
// A person's runs come through the gateway; the agent's by the same tools as
// its harness calls them, in a host of its own.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import type { Generation, Generations } from "@studio/contracts/bindings/ts/generations.ts";
import { journalChange, revisionOf } from "@studio/contracts/src/file-history.mjs";
import { withNameHeld } from "@studio/contracts/src/file-locks.mjs";
import { validateGenerations } from "@studio/contracts/src/generations.mjs";
import { JOURNAL_RELATIVE_PATH, buildJournalEvent, parseJournal, ulid, type JournalEvent, type JournalEventInput } from "@studio/contracts/src/journal.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { validateToolRuns } from "@studio/contracts/src/tool-runs.mjs";
import { placeOutputs } from "@studio/contracts/src/unit-outputs.mjs";
import { runName } from "@studio/agent/mcp/made-assets.mjs";
import type { ToolRun } from "../src/contracts/types.js";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { listGenerations } from "../src/generations/listing.js";
import { JournalReader } from "../src/journal/reader.js";

type Ref = { channel: string; series: string; episode: string };
const EPISODE: Ref = { channel: "kitchen", series: "basics", episode: "one" };
const SHOT: Ref = { channel: "tide", series: "010-shore", episode: "010-sky" };
const FILM: Ref = { channel: "tide", series: "_", episode: "_" };
const BOTH: [string, Ref][] = [["a series' episode", EPISODE], ["a film's shot", SHOT]];
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

let dir: string;
let library: string;
let gateway: GatewayInstance;
let operator: Record<string, string>;
let drawn = 0;
/** Prompts that hold "slow" wait here until they are let go, or stopped. */
let letGo: (() => void)[] = [];
/** The runs whose end the gateway has said. */
const over = new Set<string>();
/**
 * What a test waits for is looked at again each time the gateway says that a
 * run ended and each time a prompt comes to wait, and never by the clock: how
 * long a run takes is the machine's, and one that never ends is the test's own
 * limit to find.
 */
let looks: (() => void)[] = [];
const look = () => { looks.forEach((again) => again()); };
const when = (so: () => boolean) => new Promise<void>((resolve) => {
  const again = () => { if (so()) { looks = looks.filter((one) => one !== again); resolve(); } };
  looks.push(again);
  again();
});
/** The tools as an agent's harness has them. */
let agents: { call(tool: string, ref: Ref, params: Record<string, unknown>): Promise<{ isError: boolean; content?: unknown }> };

async function open(): Promise<GatewayInstance> {
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
  config.libraryRoots = [library];
  const made = await createGateway(config, resolveToken(config.token));
  operator = { authorization: `Bearer ${(await readFile(join(dir, "keys", "operator-key"), "utf-8")).trim()}` };
  return made;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gw-generations-"));
  library = join(dir, "library");
  await mkdir(join(dir, "keys"), { recursive: true });
  await mkdir(join(library, "kitchen"), { recursive: true });
  await writeFile(join(library, "kitchen", "channel.json"), JSON.stringify({ title: "Kitchen" }));
  createFilm(library, { slug: "tide", title: "Tide" });
  createScene(library, { film: "tide", slug: "010-shore", title: "Shore" });
  createShot(library, { film: "tide", scene: "010-shore", slug: "010-sky", title: "Sky", source: "generated" });
  vi.stubEnv("AVG_LIBRARY_ROOT", library);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  vi.stubEnv("FAL_KEY", "a-key-for-tests");
  vi.stubGlobal("fetch", async (url: string | URL, init?: { body?: string; signal?: AbortSignal }) => {
    const address = String(url);
    if (address.startsWith("https://fal.run/")) {
      const { prompt } = JSON.parse(init!.body!) as { prompt: string };
      if (prompt.includes("refused")) return new Response(JSON.stringify({ detail: "not this" }), { status: 422 });
      if (prompt.includes("slow")) await new Promise<void>((resolve, reject) => { letGo.push(resolve); look(); init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)); });
      return new Response(JSON.stringify({ images: [{ url: `https://cdn.example/${++drawn}.png` }], seed: 7 }));
    }
    // Each picture its own bytes, as a model draws another each time.
    if (address.startsWith("https://cdn.example/")) return new Response(Buffer.concat([PNG, Buffer.from(address)]));
    throw new Error(`unexpected fetch ${address}`);
  });
  gateway = await open();
  gateway.events.bus.subscribe({ send: ({ type, data }) => { if (/^tool-run\.(completed|failed)$/.test(type)) { over.add(String(data.run)); look(); } }, close: () => {}, isAlive: () => true });
  await gateway.app.inject({ method: "GET", url: "/api/tools", headers: operator });
  const { createToolHost, runHostedTool } = await import("@studio/agent/mcp/host.ts" as string) as any;
  const { default: extension } = await import("@studio/agent/extensions/index.ts" as string) as any;
  const host = createToolHost({ mode: "test", cwd: library, modelRegistry: { getApiKeyForProvider: async () => undefined }, notify: () => {}, setStatus: () => {}, message: () => {} });
  extension(host.api);
  agents = { call: (tool, ref, params) => runHostedTool(host, tool, { ...ref, ...params }) };
}, 120_000);

afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

const at = (ref: Ref, ...path: string[]) => join(episodePath(library, ref.channel, ref.series, ref.episode), ...path);
beforeEach(() => { mkdirSync(at(EPISODE), { recursive: true }); });
afterEach(() => {
  letGo.forEach((go) => go());
  letGo = [];
  rmSync(at(EPISODE), { recursive: true, force: true });
  for (const name of ["assets", "prompts", "artifacts", ".revisions", "journal", "music"]) rmSync(at(SHOT, name), { recursive: true, force: true });
  rmSync(at(FILM, "journal"), { recursive: true, force: true });
});

const unit = (ref: Ref) => `/api/channels/${ref.channel}/series/${ref.series}/episodes/${ref.episode}`;
async function list(ref: Ref, query = "", from = gateway): Promise<Generations> {
  const res = await from.app.inject({ method: "GET", url: `${unit(ref)}/generations${query}`, headers: operator });
  expect(res.statusCode, res.body).toBe(200);
  expect(validateGenerations("Generations", res.json()), res.body).toEqual([]);
  expect(res.body).not.toContain(library);
  return res.json() as Generations;
}
async function start(ref: Ref, tool: string, params: Record<string, unknown>) {
  const res = await gateway.app.inject({ method: "POST", url: `${unit(ref)}/tool-runs`, headers: operator, payload: { tool, params } });
  return { status: res.statusCode, body: res.json() as ToolRun & { error: string; details: Record<string, unknown> } };
}
async function ended(ref: Ref, id: string): Promise<ToolRun> {
  await when(() => over.has(id));
  const run = (await gateway.app.inject({ method: "GET", url: `${unit(ref)}/tool-runs/${id}`, headers: operator })).json() as ToolRun;
  expect(run.state).not.toBe("running");
  expect(validateToolRuns("ToolRunAnswer", run)).toEqual([]);
  return run;
}
async function person(ref: Ref, params: Record<string, unknown>, tool = "pva_generate_image"): Promise<ToolRun> {
  const { status, body } = await start(ref, tool, params);
  expect(status, JSON.stringify(body)).toBe(202);
  return ended(ref, body.id);
}
const waiting = (n: number) => when(() => letGo.length === n);
const usd = (micros: number) => ({ currency: "USD", micros });
const journal = (ref: Ref) => parseJournal(readFileSync(at(ref, JOURNAL_RELATIVE_PATH), "utf-8")) as JournalEvent[];

describe("a unit's generations", () => {
  it.each(BOTH)("of %s: a person's and the agent's alike, newest first, each with its prompt's version, its cost and its result", async (_what, ref) => {
    const first = await person(ref, { sceneId: "s1", prompt: "a lamp" });
    expect((await agents.call("pva_generate_image", ref, { sceneId: "s1", prompt: "a lamp in the fog" })).isError).toBe(false);
    const third = await person(ref, { sceneId: "s1", prompt: "a lamp in the fog" });
    const { generations, assets, earlier, unread } = await list(ref);
    expect([earlier, unread]).toEqual([null, []]);
    expect(generations.map(({ run, by, state, tool, asset, kind }) => [run, by, state, tool, asset, kind])).toEqual([
      [third.id, "human", "completed", "pva_generate_image", "assets/images/s1", "image"],
      [expect.stringMatching(/^run_/), "agent", "completed", "pva_generate_image", "assets/images/s1", "image"],
      [first.id, "human", "completed", "pva_generate_image", "assets/images/s1", "image"],
    ]);
    const path = "prompts/assets/images/s1.txt";
    const fog = revisionOf("a lamp in the fog");
    expect(generations.map(({ prompt }) => prompt)).toEqual([
      { text: "a lamp in the fog", textLeftOut: false, textBytes: 17, path, revision: null, textRevision: fog, keptId: null, available: true },
      { text: "a lamp in the fog", textLeftOut: false, textBytes: 17, path, revision: fog, textRevision: fog, keptId: null, available: true },
      { text: "a lamp", textLeftOut: false, textBytes: 6, path, revision: revisionOf("a lamp"), textRevision: revisionOf("a lamp"), keptId: expect.stringContaining(revisionOf("a lamp")), available: true },
    ]);
    // What it cost: on the episode's ledger, and the shot's on its film's.
    for (const one of generations) {
      expect(one).toMatchObject({ reserved: usd(25_000), spendOf: "asset", seed: 7, error: null, references: [], params: { sceneId: "s1" }, binding: { role: "still-from-prompt", provider: "fal" } });
      expect(one.settled).toEqual(one.reserved);
      expect(one.params).not.toHaveProperty("channel");
      expect(Date.parse(one.at)).toBeLessThanOrEqual(Date.parse(one.endedAt!));
    }
    // One result is in place, and the others can be fetched by what they are kept as.
    expect(generations.map(({ results }) => results.map((one) => [one.path, one.inPlace, one.available, one.keptId === null]))).toEqual([
      [["assets/images/s1.jpg", true, true, true]], [["assets/images/s1.jpg", false, true, false]], [["assets/images/s1.jpg", false, true, false]],
    ]);
    for (const { results: [result] } of generations.slice(1)) {
      for (const file of [result!, result!.record!]) {
        const bytes = await gateway.app.inject({ method: "GET", url: `${unit(ref)}/revisions?path=${encodeURIComponent(file.path)}&id=${encodeURIComponent(file.keptId!)}`, headers: operator });
        expect(revisionOf(bytes.rawPayload)).toBe(file.revision);
      }
    }
    expect(assets).toEqual([{ asset: "assets/images/s1", kind: "image", files: ["assets/images/s1.jpg"], revision: generations[0]!.results[0]!.revision, twin: false, prompt: { path, revision: fog, text: "a lamp in the fog" }, plan: null }]);
  });

  it.each(BOTH)("of %s are the same after the gateway starts again", async (_what, ref) => {
    await person(ref, { sceneId: "s1", prompt: "a lamp" });
    await agents.call("pva_generate_image", ref, { sceneId: "s2", prompt: "a pier" });
    const before = await list(ref);
    const again = await open();
    try {
      expect(await list(ref, "", again)).toEqual(before);
    } finally {
      await again.stop();
    }
  });

  it.each(BOTH)("one that failed says why, with its prompt's version, and one stopped says so: %s", async (_what, ref) => {
    await person(ref, { sceneId: "s1", prompt: "refused" });
    await agents.call("pva_generate_image", ref, { sceneId: "s1", prompt: "refused again" });
    const { body } = await start(ref, "pva_generate_image", { sceneId: "s1", prompt: "slow, then stopped" });
    await waiting(1);
    await gateway.app.inject({ method: "DELETE", url: `${unit(ref)}/tool-runs/${body.id}`, headers: operator });
    await ended(ref, body.id);
    const { generations } = await list(ref);
    expect(generations.map(({ state, by, prompt, results }) => [state, by, prompt!.text, prompt!.revision !== null, results.length])).toEqual([
      ["cancelled", "human", "slow, then stopped", true, 0], ["failed", "agent", "refused again", true, 0], ["failed", "human", "refused", true, 0],
    ]);
    expect(generations[1]!.error).toMatch(/422|not this/);
    // Refused by the provider: what was put aside was given back.
    expect([generations[2]!.reserved, generations[2]!.settled]).toEqual([usd(25_000), usd(0)]);
  });

  it.each(BOTH)("one that runs is at the head, with what was put aside for it, and is listed once: %s", async (_what, ref) => {
    await person(ref, { sceneId: "s1", prompt: "a lamp" });
    const { body } = await start(ref, "pva_generate_image", { sceneId: "s1", prompt: "slow lamp" });
    await waiting(1);
    const { generations } = await list(ref);
    expect(generations.map(({ run, state }) => [run === body.id, state])).toEqual([[true, "running"], [false, "completed"]]);
    expect(generations[0]).toMatchObject({ endedAt: null, reserved: usd(25_000), settled: null, results: [], prompt: { text: "slow lamp", revision: revisionOf("slow lamp") } });
    // The agent's too, told by the name its run holds.
    const agent = agents.call("pva_generate_image", ref, { sceneId: "s2", prompt: "slow pier" });
    await waiting(2);
    expect((await list(ref)).generations.filter(({ state }) => state === "running").map(({ by }) => by)).toEqual(["agent", "human"]);
    letGo.forEach((go) => go());
    await Promise.all([agent, ended(ref, body.id)]);
    expect((await list(ref)).generations.map(({ state }) => state)).toEqual(["completed", "completed", "completed"]);
  });

  it("one whose process stopped reads as gone once its name's lease is over, and as it ended when it goes on", async () => {
    const run = `run_${ulid()}`;
    const line = (type: JournalEventInput["type"], data: Record<string, unknown>) => older(EPISODE, [{ type, actor: "pi", correlationId: run, data: { tool: "pva_generate_image", origin: "agent", params: { sceneId: "s1", prompt: "a lamp" }, ...data } }]);
    await line("tool-run-started", { assets: [{ asset: "assets/images/s1", kind: "image" }] });
    const state = async () => (await list(EPISODE)).generations.map((one) => one.state);
    await withNameHeld(library, runName(run), async () => {
      expect(await state()).toEqual(["running"]);
      // A process held by its own work does not renew: its lease runs out, and nothing says that it lives.
      const locks = readdirSync(join(library, ".locks")).filter((name) => name.endsWith(".name")).map((name) => join(library, ".locks", name));
      for (const file of locks) writeFileSync(file, readFileSync(file, "utf-8").replace(/"expiresAt":"[^"]+"/, `"expiresAt":"${new Date(Date.now() - 1).toISOString()}"`));
      expect(await state()).toEqual(["unknown"]);
    }, () => new Error("held"));
    await line("tool-run", { outcome: "completed", correlationId: run, startedAt: new Date().toISOString() });
    expect(await state()).toEqual(["completed"]);
  });

  it("of a run of several assets are one for each, with its own prompt and cost", async () => {
    const { id } = await person(EPISODE, { images: [{ sceneId: "s1", prompt: "a lamp" }, { sceneId: "s2", prompt: "a pier" }] }, "pva_generate_images");
    const { generations } = await list(EPISODE);
    expect(generations.map(({ run, asset, prompt, params, reserved, spendOf, results }) => [run, asset, prompt!.text, params, reserved, spendOf, results.length])).toEqual([
      [id, "assets/images/s1", "a lamp", { sceneId: "s1", prompt: "a lamp" }, usd(25_000), "asset", 1],
      [id, "assets/images/s2", "a pier", { sceneId: "s2", prompt: "a pier" }, usd(25_000), "asset", 1],
    ]);
    // A page cut in the middle of the run goes on in the middle of it.
    const one = await list(EPISODE, "?limit=1");
    expect(one.earlier).not.toBeNull();
    const two = await list(EPISODE, `?limit=1&before=${encodeURIComponent(one.earlier!)}`);
    expect([...one.generations, ...two.generations]).toEqual(generations);
    expect(two.earlier).toBeNull();
  });

  it("are asked by asset, by kind and by page, and none is lost or said twice", async () => {
    for (const [sceneId, prompt] of [["s1", "a"], ["s2", "b"], ["s1", "c"], ["s2", "d"], ["s1", "e"]]) await agents.call("pva_generate_image", EPISODE, { sceneId, prompt });
    await person(EPISODE, { cueId: "surf", emotion: "excitement", durationSeconds: 0.5 }, "pva_synthesize_nonverbal_audio");
    const texts = ({ generations }: Generations) => generations.map(({ prompt }) => prompt?.text ?? null);
    expect(texts(await list(EPISODE))).toEqual([null, "e", "d", "c", "b", "a"]);
    expect(texts(await list(EPISODE, "?asset=assets/images/s1"))).toEqual(["e", "c", "a"]);
    expect((await list(EPISODE, "?kind=sound")).generations).toMatchObject([{ asset: "assets/audio/surf", reserved: null, settled: null, spendOf: null, results: [{ inPlace: true }] }]);
    const paged: (string | null)[] = [];
    let before: string | null = null;
    do {
      const page: Generations = await list(EPISODE, `?kind=image&limit=2${before ? `&before=${encodeURIComponent(before)}` : ""}`);
      expect(page.generations.length).toBeLessThanOrEqual(2);
      paged.push(...texts(page));
      before = page.earlier;
    } while (before);
    expect(paged).toEqual(["e", "d", "c", "b", "a"]);
  });

  it("say what space freed took away, and what a delete took out of place", async () => {
    await person(EPISODE, { sceneId: "s1", prompt: "a lamp" });
    await person(EPISODE, { sceneId: "s1", prompt: "a pier" });
    const store = at(EPISODE, ".revisions/assets/images/s1.jpg");
    for (const name of readdirSync(store)) if (!name.endsWith(".meta.json")) rmSync(join(store, name));
    await gateway.app.inject({ method: "DELETE", url: `${unit(EPISODE)}/files?path=assets/images/s1.jpg`, headers: operator });
    const { generations, assets } = await list(EPISODE);
    expect(generations.map(({ results: [one] }) => [one!.available, one!.inPlace, one!.keptId === null])).toEqual([[true, false, false], [false, false, true]]);
    expect(assets).toMatchObject([{ files: [], twin: false }]);
  });

  it("list nothing that is no generation: a person's upload, an edit, a cut's frame, a turn", async () => {
    await gateway.app.inject({ method: "PUT", url: `${unit(EPISODE)}/files`, headers: operator, payload: { path: "assets/images/s1.txt", content: "x" } });
    const line = (tool: string, id: string) => journalChange(library, EPISODE, { type: "tool-run", data: { tool, origin: "human", outcome: "completed", correlationId: id, params: {} } }, { correlationId: id });
    await line("pva_render_cut", `run_${ulid()}`);
    await line("pva_voices", `run_${ulid()}`);
    expect(await list(EPISODE)).toMatchObject({ generations: [], assets: [], earlier: null });
  });

  it("refuse in the one shape what they do not take", async () => {
    await person(EPISODE, { sceneId: "s1", prompt: "a lamp" });
    const ask = (url: string) => gateway.app.inject({ method: "GET", url, headers: operator });
    for (const [url, status, error] of [
      [`${unit(EPISODE)}/generations?limit=101`, 400, "BAD_REQUEST"], [`${unit(EPISODE)}/generations?tool=x`, 400, "BAD_REQUEST"],
      [`${unit(EPISODE)}/generations?before=evt_01K0000000000000000000000A%23120%2B0`, 400, "BAD_REQUEST"],
      [`${unit({ ...EPISODE, episode: "none" })}/generations`, 404, "UNIT_NOT_FOUND"],
    ] as const) {
      const res = await ask(url);
      expect([res.statusCode, res.json().error], url).toEqual([status, error]);
      expect(validateGenerations("GenerationsRefusal", res.json())).toEqual([]);
    }
    expect((await gateway.app.inject({ method: "GET", url: `${unit(EPISODE)}/generations` })).statusCode).toBe(401);
  });
});

describe("a prompt is a text of the unit, with versions", () => {
  const path = "prompts/assets/images/s1.txt";
  const versions = async (ref: Ref) => ((await gateway.app.inject({ method: "GET", url: `${unit(ref)}/revisions?path=${path}`, headers: operator })).json() as { revisions: { revision: string }[] }).revisions.map(({ revision }) => revision);

  it.each(BOTH)("a person prepares one without generating, by the file routes, and the run that sends it makes no other: %s", async (_what, ref) => {
    const put = (content: string) => gateway.app.inject({ method: "PUT", url: `${unit(ref)}/files`, headers: operator, payload: { path, content } });
    expect((await put("a lamp")).statusCode).toBe(200);
    expect((await put("a lamp in the fog")).statusCode).toBe(200);
    // Nothing is generated yet, and the asset is there to be asked for.
    expect(await list(ref, "?asset=assets/images/s1")).toMatchObject({ generations: [], assets: [{ asset: "assets/images/s1", files: [], prompt: { path, text: "a lamp in the fog", revision: revisionOf("a lamp in the fog") } }] });
    await person(ref, { sceneId: "s1", prompt: "a lamp in the fog" });
    expect(await versions(ref)).toEqual([revisionOf("a lamp")]);
    expect((await list(ref)).generations[0]!.prompt).toMatchObject({ text: "a lamp in the fog", path, revision: null, textRevision: revisionOf("a lamp in the fog") });
  });

  it("the agent prepares one by a plain write in its turn, and the turn's end keeps the version before (ADR-0090)", async () => {
    const { reconcileTurn, takeBaseline } = await import("@studio/contracts/src/turn-files.mjs");
    await person(EPISODE, { sceneId: "s1", prompt: "a lamp" });
    const turn = "turn_00000000-0000-4000-8000-000000000001";
    await takeBaseline(library, EPISODE, turn);
    writeFileSync(at(EPISODE, path), "a lamp, closer");
    await reconcileTurn(library, EPISODE, turn);
    const line = journal(EPISODE).at(-1)!;
    expect(line).toMatchObject({ type: "file-changed", correlationId: turn, data: { path, change: "written", origin: "agent", previous: expect.stringContaining(revisionOf("a lamp")) } });
    const { generations, assets } = await list(EPISODE);
    expect(generations).toHaveLength(1);
    expect(assets[0]!.prompt!.text).toBe("a lamp, closer");
  });

  it("is a file of the unit under prompts/, and no script: the listing of files says it there and nowhere else", async () => {
    await person(EPISODE, { sceneId: "s1", prompt: "a lamp" });
    const files = (query: string) => gateway.app.inject({ method: "GET", url: `${unit(EPISODE)}/files?${query}`, headers: operator }).then((res) => res.body);
    expect(await files("recursive=true")).toContain(path);
    for (const folder of ["artifacts", "source"]) {
      mkdirSync(at(EPISODE, folder), { recursive: true });
      expect(await files(`path=${folder}&recursive=true`)).not.toContain(".txt");
    }
    expect(existsSync(at(EPISODE, "script.md"))).toBe(false);
  });

  it("says when the plan holds another text for the asset, and writes none", async () => {
    const write = (name: string, value: unknown) => { mkdirSync(dirname(at(EPISODE, name)), { recursive: true }); writeFileSync(at(EPISODE, name), JSON.stringify(value)); };
    write("artifacts/art-direction.json", { scenes: [{ id: "s1", prompt: "a lamp" }, { id: "s2", prompt: "a pier" }] });
    write("artifacts/narration/takes.json", { takes: [{ id: "s1", text: "Dr. Ada", spokenText: "Doctor Ada" }], units: [] });
    const plan = readFileSync(at(EPISODE, "artifacts/art-direction.json"), "utf-8");
    await person(EPISODE, { sceneId: "s1", prompt: "a lamp in the fog" });
    await person(EPISODE, { sceneId: "s2", prompt: "a pier" });
    const { assets } = await list(EPISODE);
    expect(assets.map(({ asset, plan }) => [asset, plan])).toEqual([
      ["assets/images/s1", { path: "artifacts/art-direction.json", text: "a lamp", differs: true }],
      ["assets/images/s2", { path: "artifacts/art-direction.json", text: "a pier", differs: false }],
    ]);
    expect((await list(EPISODE, "?asset=artifacts/narration/s1")).assets).toMatchObject([{ kind: "voice", prompt: null, plan: { path: "artifacts/narration/takes.json", text: "Doctor Ada", differs: null } }]);
    expect(readFileSync(at(EPISODE, "artifacts/art-direction.json"), "utf-8")).toBe(plan);
  });
});

describe("a generation whose tool names its files otherwise", () => {
  const by = (correlationId: string) => ({ origin: "agent" as const, writer: "pi" as const, correlationId });
  const line = (tool: string, correlationId: string, more: Record<string, unknown>) =>
    older(EPISODE, [{ type: "tool-run", actor: "pi", correlationId, data: { tool, origin: "agent", outcome: "completed", correlationId, params: {}, ...more } }]);

  it("a workflow's: one for each file it numbered, with the words and the seed it was given; and one refused before its folder was known has no asset", async () => {
    const [made, refused] = ["step_00000000-0000-4000-8000-000000000001", "step_00000000-0000-4000-8000-000000000002"];
    const receipt = JSON.stringify({ inputs: { prompt: "a lamp" }, seeds: { seed: 5 }, files: { image: { path: "assets/images/lamp.png", sha256: "ab".repeat(32) } } });
    await placeOutputs(at(EPISODE), [1, 2].flatMap((n) => [{ path: `assets/images/a-${n}.png`, content: `${n}` }, { path: `assets/images/a-${n}.png.comfyui.json`, content: `${receipt}${" ".repeat(n)}` }]), by(made));
    await line("pva_comfyui_run", made, { params: { workflow: "w", name: "a", inputs: { prompt: "a lamp" } }, assets: [{ asset: "assets/images/a" }] });
    await line("pva_comfyui_run", refused, { outcome: "failed", error: "there is no workflow", params: { workflow: "x", name: "b", inputs: { prompt: "a pier" } } });
    expect((await list(EPISODE)).generations).toMatchObject([
      { run: refused, asset: null, state: "failed", prompt: { text: "a pier" }, results: [] },
      ...[1, 2].map((n) => ({ run: made, asset: `assets/images/a-${n}`, kind: "image", prompt: { text: "a lamp" }, seed: 5, references: [{ path: "assets/images/lamp.png", sha256: "ab".repeat(32) }], results: [{ path: `assets/images/a-${n}.png`, inPlace: true, record: { path: `assets/images/a-${n}.png.comfyui.json` } }] })),
    ]);
    expect((await list(EPISODE, "?asset=assets/images/a-2")).generations).toHaveLength(1);
  });

  it("a piece of music's: its prompt is its code, as it was when it was rendered", async () => {
    const put = (content: string) => gateway.app.inject({ method: "PUT", url: `${unit(EPISODE)}/files`, headers: operator, payload: { path: "music/theme.strudel", content } });
    await put("sound('bd')");
    const step = "step_00000000-0000-4000-8000-000000000001";
    const revision = revisionOf("sound('bd')");
    await placeOutputs(at(EPISODE), [{ path: "assets/sounds/theme.wav", content: "one" }], by(step));
    await line("pva_music_render", step, { params: { path: "music/theme.strudel" }, assets: [{ asset: "assets/sounds/theme", prompt: { path: "music/theme.strudel", revision, written: false } }] });
    await put("sound('hh')");
    const { generations, assets } = await list(EPISODE);
    expect(generations).toMatchObject([{ asset: "assets/sounds/theme", kind: "music", prompt: { text: "sound('bd')", path: "music/theme.strudel", revision: null, textRevision: revision } }]);
    expect(assets).toMatchObject([{ prompt: { path: "music/theme.strudel", text: "sound('hh')" } }]);
  });
});

describe("two files of one name", () => {
  it("are said, and left as they are", async () => {
    await person(EPISODE, { sceneId: "s1", prompt: "a lamp" });
    writeFileSync(at(EPISODE, "assets/images/s1.png"), PNG);
    const { generations, assets } = await list(EPISODE);
    expect(assets).toMatchObject([{ twin: true, files: ["assets/images/s1.jpg", "assets/images/s1.png"] }]);
    expect(generations[0]!.results[0]!.inPlace).toBe(true);
  });
});

/** A unit's journal as an older engine wrote it: lines made here, past the tools. */
async function older(ref: Ref, events: Omit<JournalEventInput, "episode">[]): Promise<void> {
  await mkdir(dirname(at(ref, JOURNAL_RELATIVE_PATH)), { recursive: true });
  await appendFile(at(ref, JOURNAL_RELATIVE_PATH), events.map((event) => `${JSON.stringify(buildJournalEvent({ ...event, episode: ref } as JournalEventInput))}\n`).join(""));
}

describe("a unit made by v0.9.0", () => {
  it.each(BOTH)("is listed as far as its journal and its records say, and what they do not say is null: %s", async (_what, ref) => {
    const by = (origin: "human" | "agent", correlationId: string) => ({ origin, writer: "pi" as const, correlationId });
    const draw = async (origin: "human" | "agent", step: string, prompt: string, bytes: string) => {
      const record = { apiVersion: "studio.video/v1alpha1", kind: "ImageProvenance", tool: "pva_generate_image", prompt, seed: 3, references: [{ path: "assets/images/lamp.png", sha256: "ab".repeat(32) }], again: { prompt, seed: 3 }, output: { path: "assets/images/s1.jpg", sha256: "0".repeat(64) } };
      await placeOutputs(at(ref), [{ path: "assets/images/s1.jpg", content: bytes }, { path: "assets/images/s1.provenance.json", content: JSON.stringify(record) }], by(origin, step));
    };
    // The agent's: its files and its spends, and no line of the run.
    const step = "step_00000000-0000-4000-8000-000000000001";
    const reserveId = "rsv_01K0000000000000000000000A";
    const ledger = ref === SHOT ? FILM : ref;
    const spend = { capability: "image.generate", provider: "fal", purpose: "image s1", estimate: usd(25_000) };
    await older(ledger, [{ type: "spend-reserved", actor: "pi", correlationId: step, data: { reserveId, ...spend } }, { type: "spend-settled", actor: "pi", correlationId: step, data: { reserveId, cost: usd(20_000), basis: "provider" } }]);
    await draw("agent", step, "a lamp", "one");
    // A person's: its line, with no asset named.
    const run = `run_${ulid()}`;
    await draw("human", run, "a lamp in the fog", "two");
    const line = (id: string, outcome: "completed" | "failed", prompt: string) => older(ref, [{ type: "tool-run", actor: "human", correlationId: id, data: { tool: "pva_generate_image", origin: "human", outcome, correlationId: id, params: { sceneId: "s1", prompt }, ...(outcome === "failed" ? { error: "refused" } : {}) } }]);
    await line(run, "completed", "a lamp in the fog");
    const failed = `run_${ulid()}`;
    await line(failed, "failed", "no lamp");

    const { generations, assets } = await list(ref);
    const nothing = { path: null, revision: null, textRevision: null };
    expect(generations).toMatchObject([
      { run: failed, by: "human", state: "failed", error: "refused", asset: "assets/images/s1", prompt: { text: "no lamp", ...nothing }, results: [], reserved: null, settled: null, spendOf: null },
      { run, by: "human", state: "completed", tool: "pva_generate_image", prompt: { text: "a lamp in the fog", ...nothing }, seed: 3, results: [{ revision: revisionOf("two"), inPlace: true }] },
      { run: step, by: "agent", state: "completed", tool: "pva_generate_image", endedAt: null, prompt: { text: "a lamp", ...nothing }, params: { prompt: "a lamp", seed: 3 }, references: [{ path: "assets/images/lamp.png", sha256: "ab".repeat(32) }], reserved: usd(25_000), settled: usd(20_000), results: [{ revision: revisionOf("one"), inPlace: false, available: true }] },
    ]);
    expect(assets).toMatchObject([{ asset: "assets/images/s1", prompt: null, plan: null }]);
  });

  it("with no journal has none", async () => {
    expect(await list(EPISODE)).toEqual({ unit: "kitchen/basics/one", generations: [], assets: [], earlier: null, malformed: 0, unread: [], unfinished: [] });
  });
});

describe("each asset of a run", () => {
  it("has its own end, its own reason and its own cost: one drawn, one the provider refused", async () => {
    const run = await person(EPISODE, { images: [{ sceneId: "s1", prompt: "a lamp" }, { sceneId: "s2", prompt: "refused" }] }, "pva_generate_images");
    expect(run.state).toBe("completed");
    const { generations } = await list(EPISODE);
    expect(generations.map(({ asset, state, error, settled, results }) => [asset, state, error === null, settled, results.length])).toEqual([
      ["assets/images/s1", "completed", true, usd(25_000), 1], ["assets/images/s2", "failed", false, usd(0), 0],
    ]);
    expect(generations[1]!.error).toMatch(/422|not this/);
  });
});

describe("the spend a record names", () => {
  it("is the asset's, whatever the spend says it was for (ADR-0102)", async () => {
    const run = `run_${ulid()}`;
    const spend = (reserveId: string, micros: number) => [
      { type: "spend-reserved" as const, actor: "pi" as const, correlationId: run, data: { reserveId, capability: "image.generate", provider: "fal", purpose: "a picture", estimate: usd(micros) } },
      { type: "spend-settled" as const, actor: "pi" as const, correlationId: run, data: { reserveId, cost: usd(micros), basis: "provider" } },
    ];
    const ids = [`rsv_${ulid()}`, `rsv_${ulid()}`];
    await older(EPISODE, [...spend(ids[0]!, 100), ...spend(ids[1]!, 300)]);
    // The second picture was paid first.
    await placeOutputs(at(EPISODE), ["s1", "s2"].flatMap((name, i) => [
      { path: `assets/images/${name}.jpg`, content: name }, { path: `assets/images/${name}.provenance.json`, content: JSON.stringify({ prompt: name, reserveId: ids[1 - i] }) },
    ]), { origin: "agent", writer: "pi", correlationId: run });
    const params = { images: [{ sceneId: "s1", prompt: "s1" }, { sceneId: "s2", prompt: "s2" }, { sceneId: "s3", prompt: "s3" }] };
    await older(EPISODE, [{ type: "tool-run", actor: "pi", correlationId: run, data: { tool: "pva_generate_images", origin: "agent", outcome: "completed", correlationId: run, params } }]);
    expect((await list(EPISODE)).generations.map(({ asset, settled, spendOf }) => [asset, settled, spendOf])).toEqual([
      ["assets/images/s1", usd(300), "asset"], ["assets/images/s2", usd(100), "asset"],
      // It has no record, and no spend says it was for it: the whole run's.
      ["assets/images/s3", usd(400), "run"],
    ]);
  });

  it("is named by the record of a picture made now, and is the one the listing says", async () => {
    await person(EPISODE, { images: [{ sceneId: "s1", prompt: "a" }, { sceneId: "s2", prompt: "b" }] }, "pva_generate_images");
    const { reserveId } = JSON.parse(readFileSync(at(EPISODE, "assets/images/s2.provenance.json"), "utf-8")) as { reserveId: string };
    expect(journal(EPISODE).filter((line) => line.data.reserveId === reserveId).map(({ type }) => type)).toEqual(["spend-reserved", "spend-settled"]);
    expect((await list(EPISODE)).generations.map(({ spendOf, settled }) => [spendOf, settled])).toEqual([["asset", usd(25_000)], ["asset", usd(25_000)]]);
  });
});

describe("what the listing opens", () => {
  it.each([
    ["the prompt", "prompts/assets/images/s1.txt"], ["the art direction", "artifacts/art-direction.json"], ["the takes", "artifacts/narration/takes.json"],
    ["the narration's manifest", "artifacts/narration/narration-manifest.json"], ["its mastering report", "artifacts/narration/mastering-report.json"],
    ["a record", "assets/images/s1.provenance.json"], ["a result", "assets/images/s1.jpg"],
  ])("is in the unit: %s that is a link out of it is not read", async (_what, path) => {
    await person(EPISODE, { sceneId: "s1", prompt: "a lamp" });
    const out = await mkdtemp(join(tmpdir(), "gw-generations-out-"));
    try {
      const secret = "a text of somebody else";
      const docs = { scenes: [{ id: "s1", prompt: secret }], takes: [{ id: "s1", text: secret }], prompt: secret, seed: 99, captions: [{ segmentId: "s1", text: secret }], entries: [{ segmentId: "s1", wav: { path: "a.wav", durationSeconds: 1 } }] };
      writeFileSync(join(out, "file"), path.endsWith(".json") ? JSON.stringify(docs) : secret);
      rmSync(at(EPISODE, path), { force: true });
      mkdirSync(dirname(at(EPISODE, path)), { recursive: true });
      symlinkSync(join(out, "file"), at(EPISODE, path));
      for (const asset of ["assets/images/s1", "artifacts/narration/s1"]) {
        const answer = JSON.stringify(await list(EPISODE, `?asset=${asset}`));
        expect(answer).not.toContain(secret);
        expect(answer).not.toContain(revisionOf(secret));
      }
    } finally {
      await rm(out, { recursive: true });
    }
  });
});

describe.skipIf(process.platform === "win32")("a pipe where the listing looks", () => {
  it.each(["prompts/assets/images/s1.txt", "artifacts/art-direction.json", "artifacts/narration/takes.json", "assets/images/s1.provenance.json", "assets/images/s1.jpg"])("is not opened: %s", async (path) => {
    await person(EPISODE, { sceneId: "s1", prompt: "a lamp" });
    rmSync(at(EPISODE, path), { force: true });
    mkdirSync(dirname(at(EPISODE, path)), { recursive: true });
    execFileSync("mkfifo", [at(EPISODE, path)]);
    try {
      for (const asset of ["assets/images/s1", "artifacts/narration/s1"]) expect((await list(EPISODE, `?asset=${asset}`)).unit).toBeDefined();
    } finally {
      rmSync(at(EPISODE, path));
    }
  });
});

describe("a run is listed from its first trace", () => {
  it("the agent's, sent the text the prompt holds already, while it works; and, its process gone, as unknown with what was put aside", async () => {
    const put = await gateway.app.inject({ method: "PUT", url: `${unit(EPISODE)}/files`, headers: operator, payload: { path: "prompts/assets/images/s1.txt", content: "slow lamp" } });
    expect(put.statusCode).toBe(200);
    const working = agents.call("pva_generate_image", EPISODE, { sceneId: "s1", prompt: "slow lamp" });
    await waiting(1);
    const [now] = (await list(EPISODE)).generations;
    expect(now).toMatchObject({ by: "agent", state: "running", asset: "assets/images/s1", reserved: usd(25_000), settled: null, prompt: { text: "slow lamp", revision: null, textRevision: revisionOf("slow lamp") } });
    // Its process gone: its journal as it is now, in a unit nobody works in.
    const dead: Ref = { ...EPISODE, episode: "dead" };
    mkdirSync(at(dead, "journal"), { recursive: true });
    writeFileSync(at(dead, JOURNAL_RELATIVE_PATH), readFileSync(at(EPISODE, JOURNAL_RELATIVE_PATH), "utf-8").replaceAll(now!.run, `run_${ulid()}`));
    expect((await list(dead)).generations).toMatchObject([{ state: "unknown", endedAt: null, reserved: usd(25_000), settled: null, prompt: { text: "slow lamp" } }]);
    rmSync(at(dead), { recursive: true });
    letGo.forEach((go) => go());
    await working;
  });

  it("the one a page has not shown is on the next, though it ended between the two and another landed", async () => {
    const { body } = await start(EPISODE, "pva_generate_image", { sceneId: "s1", prompt: "slow lamp" });
    await waiting(1);
    for (const sceneId of ["s2", "s3"]) await person(EPISODE, { sceneId, prompt: sceneId });
    const one = await list(EPISODE, "?limit=2");
    expect(one.generations.map(({ asset }) => asset)).toEqual(["assets/images/s3", "assets/images/s2"]);
    letGo.forEach((go) => go());
    await ended(EPISODE, body.id);
    await person(EPISODE, { sceneId: "s4", prompt: "s4" });
    const two = await list(EPISODE, `?limit=2&before=${encodeURIComponent(one.earlier!)}`);
    expect(two.generations.map(({ run, state }) => [run, state])).toEqual([[body.id, "completed"]]);
    expect(two.earlier).toBeNull();
  });
});

describe("a kind is the tool's to say", () => {
  // A tool that runs in a process of its own (ADR-0093) loads the engine there, and the first to do so on a machine
  // compiles it too, which is nearly all of its time. It is paid here, by a run that is held to what it made.
  beforeAll(async () => {
    mkdirSync(at(EPISODE), { recursive: true });
    const run = await person(EPISODE, { soundId: "surf", kind: "wind", durationSeconds: 0.5 }, "pva_synthesize_sound");
    expect([run.state, run.error]).toEqual(["completed", null]);
    expect((await list(EPISODE)).generations).toMatchObject([{ run: run.id, asset: "assets/sounds/surf", kind: "sound", prompt: null, reserved: null, settled: null, results: [{ inPlace: true }] }]);
    rmSync(at(EPISODE), { recursive: true, force: true });
  });

  it("a piece of music is music, wherever it is put, and its code's version is said of a person's run too", async () => {
    mkdirSync(at(EPISODE, "music"), { recursive: true });
    writeFileSync(at(EPISODE, "music/theme.strudel"), "sound(");
    const run = await person(EPISODE, { path: "music/theme.strudel" }, "pva_music_render");
    expect(run.state).toBe("failed");
    const { generations } = await list(EPISODE, "?kind=music");
    expect(generations).toMatchObject([{ run: run.id, kind: "music", state: "failed", prompt: { path: "music/theme.strudel", text: "sound(", textRevision: revisionOf("sound(") } }]);
  });

  it("a motion that failed is a model's, and a workflow nobody found is of no known kind", async () => {
    await agents.call("pva_generate_motion", EPISODE, { rigPath: "assets/models/none.glb", name: "walk", prompt: "walks" });
    await agents.call("pva_comfyui_run", EPISODE, { workflow: "none", name: "a", inputs: { prompt: "a lamp" } });
    expect((await list(EPISODE)).generations.map(({ asset, kind, state }) => [asset, kind, state])).toEqual([[null, "unknown", "failed"], ["assets/motion/walk", "model3d", "failed"]]);
  });
});

describe("a text too long to be said", () => {
  it("is in its file, and neither in the journal nor in the answer, which say how long it is and where it is read", async () => {
    const long = "a lamp in the fog. ".repeat(110_000);
    expect((await agents.call("pva_generate_image", EPISODE, { sceneId: "s1", prompt: long })).isError).toBe(false);
    expect(Math.max(...readFileSync(at(EPISODE, JOURNAL_RELATIVE_PATH), "utf-8").split("\n").map((line) => line.length))).toBeLessThan(100_000);
    const page = await list(EPISODE);
    expect(JSON.stringify(page).length).toBeLessThan(200_000);
    expect(page.generations[0]).toMatchObject({ prompt: { text: null, textLeftOut: true, textBytes: long.length, textRevision: revisionOf(long), keptId: null, available: true }, paramsLeftOut: [{ at: "$.prompt", bytes: long.length, path: "prompts/assets/images/s1.txt", keptId: null, available: true }] });
    await person(EPISODE, { sceneId: "s1", prompt: "short" });
    const { keptId, path } = (await list(EPISODE)).generations[1]!.prompt!;
    const kept = await gateway.app.inject({ method: "GET", url: `${unit(EPISODE)}/revisions?path=${encodeURIComponent(path!)}&id=${encodeURIComponent(keptId!)}`, headers: operator });
    expect(kept.body).toBe(long);
  });

  it("of any parameter is given back as the prompt is, though the run failed and another came after", async () => {
    const instruct = (word: string) => `${word} `.repeat(5_000);
    const speak = (word: string) => person(EPISODE, { sceneId: "s1", text: "hello", provider: "elevenlabs", instruct: instruct(word) }, "pva_synthesize_speech");
    expect((await speak("slowly")).state).toBe("failed");
    await speak("quickly");
    const { generations } = await list(EPISODE);
    expect(generations.map(({ paramsLeftOut: [one] }) => [one!.at, one!.path, one!.keptId === null, one!.available])).toEqual([
      ["$.instruct", "prompts/artifacts/narration/s1.instruct.txt", true, true], ["$.instruct", "prompts/artifacts/narration/s1.instruct.txt", false, true],
    ]);
    const { path, keptId } = generations[1]!.paramsLeftOut[0]!;
    const kept = await gateway.app.inject({ method: "GET", url: `${unit(EPISODE)}/revisions?path=${encodeURIComponent(path!)}&id=${encodeURIComponent(keptId!)}`, headers: operator });
    expect(kept.body).toBe(instruct("slowly"));
  });

  it("a run that waits for a cost to be approved says so by the field, not by its words", async () => {
    const run = `run_${ulid()}`;
    await older(EPISODE, [{ type: "tool-run", actor: "human", correlationId: run, data: { tool: "pva_synthesize_speech", origin: "human", outcome: "failed", error: "any words", waitsFor: "cost-approval", correlationId: run, params: { sceneId: "s1", text: "hello" } } }]);
    expect((await list(EPISODE)).generations).toMatchObject([{ state: "failed", waitsFor: "cost-approval" }]);
  });

  it("many long ones make shorter pages, and none is lost", async () => {
    const texts = Array.from({ length: 60 }, (_, i) => `${i} ${"a lamp in the fog ".repeat(850)}`);
    await older(EPISODE, texts.map((prompt) => ({ type: "tool-run" as const, actor: "human" as const, correlationId: `run_${ulid()}`, data: { tool: "pva_generate_image", origin: "human", outcome: "failed", error: "no", correlationId: "x", params: { sceneId: "s1", prompt } } })));
    const seen: string[] = [];
    let before: string | null = null;
    do {
      const page: Generations = await list(EPISODE, `?limit=100${before ? `&before=${encodeURIComponent(before)}` : ""}`);
      expect(JSON.stringify(page).length).toBeLessThan(1_000_000);
      seen.push(...page.generations.map(({ prompt }) => prompt!.text!.split(" ")[0]!));
      before = page.earlier;
    } while (before);
    expect(seen).toEqual(texts.map((_, i) => String(i)).reverse());
  });
});

describe("runs of one tool at once", () => {
  it("work beside each other for different assets, up to four, and never two for one; the budget holds for them together", async () => {
    // Room for three pictures, and a fourth is refused by the budget and not by the gateway.
    writeFileSync(at(EPISODE, "settings.yaml"), "budget:\n  currency: USD\n  limitMicros: 80000\n");
    const slow = (sceneId: string) => start(EPISODE, "pva_generate_image", { sceneId, prompt: `slow ${sceneId}` });
    const [one, two, three] = [await slow("s1"), await slow("s2"), await slow("s3")];
    expect([one, two, three].map(({ status }) => status)).toEqual([202, 202, 202]);
    await waiting(3);
    const same = await slow("S1");
    expect(same).toMatchObject({ status: 409, body: { error: "TOOL_RUNNING", retryable: true, details: { run: one.body.id } } });
    const four = await slow("s4");
    expect(four.status).toBe(202);
    expect(await ended(EPISODE, four.body.id)).toMatchObject({ state: "failed", error: expect.stringMatching(/budget/), reserved: null, settled: null });
    // A fourth at work, so a fifth is refused by the number, with the four.
    writeFileSync(at(EPISODE, "settings.yaml"), "budget:\n  currency: USD\n  limitMicros: 900000\n");
    const fifth = await slow("s5");
    await waiting(4);
    const many = await slow("s6");
    expect(many).toMatchObject({ status: 409, body: { error: "TOO_MANY_RUNS", retryable: true } });
    expect(new Set(many.body.details.runs as string[])).toEqual(new Set([one, two, three, fifth].map(({ body }) => body.id)));
    expect(validateToolRuns("ToolRunRefusal", many.body)).toEqual([]);
    letGo.forEach((go) => go());
    for (const { body } of [one, two, three, fifth]) expect(await ended(EPISODE, body.id)).toMatchObject({ state: "completed", reserved: usd(25_000), settled: usd(25_000) });
  }, 30_000);
});

describe("one asset has one run at a time", () => {
  it("whatever the tool: a second is refused with the first's id", async () => {
    const { body } = await start(EPISODE, "pva_generate_image", { sceneId: "s1", prompt: "slow lamp" });
    await waiting(1);
    const batch = await start(EPISODE, "pva_generate_images", { images: [{ sceneId: "s9", prompt: "a" }, { sceneId: "S1", prompt: "b" }] });
    expect(batch).toMatchObject({ status: 409, body: { error: "TOOL_RUNNING", details: { run: body.id } } });
    const workflow = await start(EPISODE, "pva_comfyui_run", { workflow: "w", name: "s1", inputs: {} });
    expect(workflow).toMatchObject({ status: 409, body: { error: "TOOL_RUNNING", details: { run: body.id } } });
    expect((await person(EPISODE, { images: [{ sceneId: "s2", prompt: "a" }] }, "pva_generate_images")).state).toBe("completed");
  });
});

describe("GET /api/tools", () => {
  it("says which units each tool works on", async () => {
    const { tools } = (await gateway.app.inject({ method: "GET", url: "/api/tools", headers: operator })).json() as { tools: { name: string; units: string[] }[] };
    const units = Object.fromEntries(tools.map((tool) => [tool.name, tool.units]));
    expect(units).toMatchObject({ pva_generate_image: ["episode", "film"], pva_compose_video: ["episode"], pva_render_cut: ["film"] });
  });
});

describe("what a page costs", () => {
  const large: Ref = { ...EPISODE, episode: "large" };
  const vast: Ref = { ...EPISODE, episode: "vast" };
  const small: Ref = { ...EPISODE, episode: "small" };
  const reader = new JournalReader();
  const options = { root: library, reader, hashOf: async () => "0".repeat(64), live: () => null };

  const make = async (ref: Ref, n: number) => {
    const lines: string[] = [];
    for (let i = 0; i < n; i += 1) {
      const id = `run_${ulid()}`;
      const reserveId = `rsv_${ulid()}`;
      const asset = `assets/images/s${i % 40}`;
      const prompt = `picture ${i} ${"of a lamp in the fog ".repeat(10)}`;
      const line = (type: JournalEventInput["type"], data: Record<string, unknown>) => lines.push(`${JSON.stringify(buildJournalEvent({ type, actor: "human", episode: ref, correlationId: id, data }))}\n`);
      const file = (path: string, revision: string) => line("file-changed", { change: "written", path, kind: "file", revision, previous: null, fromNothing: true, origin: "human" });
      const params = { sceneId: `s${i % 40}`, prompt };
      line("tool-run-started", { tool: "pva_generate_image", origin: "human", params, assets: [{ asset, kind: "image" }] });
      file(`prompts/${asset}.txt`, revisionOf(prompt));
      line("spend-reserved", { reserveId, capability: "image.generate", provider: "fal", purpose: `image s${i % 40}`, estimate: usd(25_000) });
      line("spend-settled", { reserveId, cost: usd(25_000), basis: "estimate" });
      file(`${asset}.jpg`, revisionOf(`${i}`));
      file(`${asset}.provenance.json`, revisionOf(`r${i}`));
      line("tool-run", { tool: "pva_generate_image", origin: "human", outcome: "completed", correlationId: id, params, startedAt: new Date().toISOString(), files: 2, assets: [{ asset, kind: "image" }] });
    }
    await mkdir(at(ref, "journal"), { recursive: true });
    await writeFile(at(ref, JOURNAL_RELATIVE_PATH), lines.join(""));
  };
  /** A page, how long it took, and the longest nothing else was let through meanwhile. */
  const took = async (ref: Ref, query: { limit: number; asset?: string; kind?: string; before?: string }) => {
    let held = 0;
    let last = performance.now();
    let on = true;
    const tick = () => { const now = performance.now(); held = Math.max(held, now - last); last = now; if (on) setImmediate(tick); };
    setImmediate(tick);
    const from = performance.now();
    const page = await listGenerations({ ...options, root: library }, ref, query);
    const ms = performance.now() - from;
    on = false;
    return { ms, held, page };
  };
  /** The best of a page, and of the page of 50 runs asked in turn with it: what slows the machine slows both. */
  const beside = async (ref: Ref, query: Parameters<typeof took>[1], times = 9) => {
    const all = [];
    const quiet = [];
    for (let i = 0; i < times; i += 1) {
      quiet.push(await took(small, { limit: 20 }));
      all.push(await took(ref, query));
    }
    const least = (of: { ms: number }[]) => Math.min(...of.map(({ ms }) => ms));
    return { ms: least(all), quiet: least(quiet), held: all.map(({ held }) => held).sort((a, b) => a - b)[Math.floor(times / 2)]!, page: all[0]!.page };
  };

  beforeAll(async () => {
    await make(small, 50);
    await make(large, 1_000);
    await make(vast, 10_000);
    // Each journal is read once, as every reader of it does.
    for (const ref of [small, large, vast]) await took(ref, { limit: 1 });
  }, 120_000);
  afterAll(() => { for (const ref of [small, large, vast]) rmSync(at(ref), { recursive: true, force: true }); });

  it("is its own length and not the journal's, whatever is asked of it: of 1,000 and of 10,000 runs against 50", async () => {
    const said: string[] = [];
    for (const [name, ref] of [["1,000", large], ["10,000", vast]] as const) {
      for (const [what, query, most] of [["any", {}, 3], ["one asset", { asset: "assets/images/s7" }, 5], ["a kind with none", { kind: "voice" }, 5], ["an asset with none", { asset: "assets/images/none" }, 5]] as const) {
        const one = await beside(ref, { limit: 20, ...query });
        said.push(`${name} runs, ${what}: ${one.ms.toFixed(1)} ms, ${(one.ms / one.quiet).toFixed(2)} times; held ${one.held.toFixed(1)} ms`);
        expect(one.ms / one.quiet, `${name} ${what}`).toBeLessThan(most);
        expect(one.held / one.quiet, `${name} ${what}: held`).toBeLessThan(1);
        // Whether there may be more is said.
        if (what.startsWith("a") && what.endsWith("none")) expect(one.page.generations).toEqual([]);
      }
    }
    console.log(`a page of 20, against one of 50 runs:\n${said.join("\n")}`);
  }, 60_000);

  it("reads none of what it does not answer: no record, and as many lines as it may look at", async () => {
    const before = reader.bytesRead;
    const { page } = await took(vast, { limit: 20, kind: "voice" });
    const size = readFileSync(at(vast, JOURNAL_RELATIVE_PATH)).length;
    expect(page).toMatchObject({ generations: [], assets: [], earlier: expect.any(String) });
    expect(reader.bytesRead - before).toBeLessThan(size / 10);
  });

  it("goes on to the end by its cursor, and finds the one there is", async () => {
    await appendFile(at(large, JOURNAL_RELATIVE_PATH), "");
    const first = readFileSync(at(large, JOURNAL_RELATIVE_PATH), "utf-8").split("\n", 1)[0]!;
    const run = (JSON.parse(first) as JournalEvent).correlationId;
    const found: Generation[] = [];
    let before: string | undefined;
    let pages = 0;
    do {
      const { page }: { page: Generations } = await took(large, { limit: 100, asset: "assets/images/s0", ...(before ? { before } : {}) });
      found.push(...page.generations);
      before = page.earlier ?? undefined;
      pages += 1;
    } while (before);
    expect(found).toHaveLength(25);
    expect(found.at(-1)!.run).toBe(run);
    expect(pages).toBeLessThan(6);
  });
});
