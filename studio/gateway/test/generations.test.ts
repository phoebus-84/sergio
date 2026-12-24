// How a unit's assets were made, each time (ADR-0105): a whole gateway over a
// scratch library with the studio's own tools, the provider faked at fetch.
// A person's runs come through the gateway; the agent's by the same tools as
// its harness calls them, in a host of its own.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
      if (prompt.includes("slow")) await new Promise<void>((resolve, reject) => { letGo.push(resolve); init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)); });
      return new Response(JSON.stringify({ images: [{ url: `https://cdn.example/${++drawn}.png` }], seed: 7 }));
    }
    // Each picture its own bytes, as a model draws another each time.
    if (address.startsWith("https://cdn.example/")) return new Response(Buffer.concat([PNG, Buffer.from(address)]));
    throw new Error(`unexpected fetch ${address}`);
  });
  gateway = await open();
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
  return vi.waitFor(async () => {
    const run = (await gateway.app.inject({ method: "GET", url: `${unit(ref)}/tool-runs/${id}`, headers: operator })).json() as ToolRun;
    expect(run.state).not.toBe("running");
    expect(validateToolRuns("ToolRunAnswer", run)).toEqual([]);
    return run;
  }, { timeout: 10_000, interval: 5 });
}
async function person(ref: Ref, params: Record<string, unknown>, tool = "pva_generate_image"): Promise<ToolRun> {
  const { status, body } = await start(ref, tool, params);
  expect(status, JSON.stringify(body)).toBe(202);
  return ended(ref, body.id);
}
const waiting = (n: number) => vi.waitFor(() => expect(letGo).toHaveLength(n), { timeout: 10_000, interval: 5 });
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
      [expect.stringMatching(/^step_/), "agent", "completed", "pva_generate_image", "assets/images/s1", "image"],
      [first.id, "human", "completed", "pva_generate_image", "assets/images/s1", "image"],
    ]);
    const path = "prompts/assets/images/s1.txt";
    const fog = revisionOf("a lamp in the fog");
    expect(generations.map(({ prompt }) => prompt)).toEqual([
      { text: "a lamp in the fog", path, revision: null, textRevision: fog },
      { text: "a lamp in the fog", path, revision: fog, textRevision: fog },
      { text: "a lamp", path, revision: revisionOf("a lamp"), textRevision: revisionOf("a lamp") },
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
    expect(assets).toEqual([{ asset: "assets/images/s1", kind: "image", files: ["assets/images/s1.jpg"], twin: false, prompt: { path, revision: fog, text: "a lamp in the fog" }, plan: null }]);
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
    expect((await list(ref)).generations.filter(({ state }) => state === "running").map(({ by }) => by)).toEqual(["human", "agent"]);
    letGo.forEach((go) => go());
    await Promise.all([agent, ended(ref, body.id)]);
    expect((await list(ref)).generations.map(({ state }) => state)).toEqual(["completed", "completed", "completed"]);
  });

  it("one whose process died says that nothing is known of its end", async () => {
    const step = "step_00000000-0000-4000-8000-000000000001";
    const by = { origin: "agent" as const, writer: "pi" as const, correlationId: step };
    await placeOutputs(at(EPISODE), [{ path: "prompts/assets/images/s1.txt", content: "a lamp" }], by);
    expect((await list(EPISODE)).generations).toMatchObject([{ run: step, asset: "assets/images/s1", state: "unknown", tool: null, by: "agent", endedAt: null, prompt: { text: "a lamp", revision: revisionOf("a lamp") }, results: [] }]);
    await withNameHeld(library, runName(step), async () => {
      expect((await list(EPISODE)).generations[0]!.state).toBe("running");
    }, () => new Error("held"));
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
    await person(EPISODE, { soundId: "surf", kind: "wind", durationSeconds: 0.5 }, "pva_synthesize_sound");
    const texts = ({ generations }: Generations) => generations.map(({ prompt }) => prompt?.text ?? null);
    expect(texts(await list(EPISODE))).toEqual([null, "e", "d", "c", "b", "a"]);
    expect(texts(await list(EPISODE, "?asset=assets/images/s1"))).toEqual(["e", "c", "a"]);
    expect((await list(EPISODE, "?kind=sound")).generations).toMatchObject([{ asset: "assets/sounds/surf", reserved: null, settled: null, spendOf: null, results: [{ inPlace: true }] }]);
    const paged: (string | null)[] = [];
    let before: string | null = null;
    do {
      const page: Generations = await list(EPISODE, `?kind=image&limit=2${before ? `&before=${encodeURIComponent(before)}` : ""}`);
      expect(page.generations.length).toBeLessThanOrEqual(2);
      paged.push(...texts(page));
      before = page.earlier;
    } while (before);
    expect(paged).toEqual(["e", "d", "c", "b", "a"]);
  }, 30_000);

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
    expect((await list(ref)).generations[0]!.prompt).toEqual({ text: "a lamp in the fog", path, revision: null, textRevision: revisionOf("a lamp in the fog") });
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
    expect(generations).toMatchObject([{ asset: "assets/sounds/theme", kind: "sound", prompt: { text: "sound('bd')", path: "music/theme.strudel", revision: null, textRevision: revision } }]);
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
    expect(await list(EPISODE)).toEqual({ unit: "kitchen/basics/one", generations: [], assets: [], earlier: null, malformed: 0, unread: [] });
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

describe("GET /api/tools", () => {
  it("says which units each tool works on", async () => {
    const { tools } = (await gateway.app.inject({ method: "GET", url: "/api/tools", headers: operator })).json() as { tools: { name: string; units: string[] }[] };
    const units = Object.fromEntries(tools.map((tool) => [tool.name, tool.units]));
    expect(units).toMatchObject({ pva_generate_image: ["episode", "film"], pva_compose_video: ["episode"], pva_render_cut: ["film"] });
  });
});

describe("what a page costs", () => {
  it("is its own length and not the journal's: of 1,000 generations against 50", async () => {
    const make = async (ref: Ref, n: number) => {
      const lines: Omit<JournalEventInput, "episode">[] = [];
      for (let i = 0; i < n; i += 1) {
        const id = `run_${ulid()}`;
        const reserveId = `rsv_${ulid()}`;
        const path = `assets/images/s${i % 40}.jpg`;
        const prompt = `picture ${i} ${"of a lamp in the fog ".repeat(10)}`;
        const line = (type: JournalEventInput["type"], data: Record<string, unknown>) => lines.push({ type, actor: "human", correlationId: id, data });
        line("file-changed", { change: "written", path: `prompts/${path.replace(".jpg", ".txt")}`, kind: "file", revision: revisionOf(prompt), previous: null, fromNothing: true, origin: "human" });
        line("spend-reserved", { reserveId, capability: "image.generate", provider: "fal", purpose: `image s${i % 40}`, estimate: usd(25_000) });
        line("spend-settled", { reserveId, cost: usd(25_000), basis: "estimate" });
        line("file-changed", { change: "written", path, kind: "file", revision: revisionOf(`${i}`), previous: null, fromNothing: true, origin: "human" });
        line("file-changed", { change: "written", path: path.replace(".jpg", ".provenance.json"), kind: "file", revision: revisionOf(`r${i}`), previous: null, fromNothing: true, origin: "human" });
        line("tool-run", { tool: "pva_generate_image", origin: "human", outcome: "completed", correlationId: id, params: { sceneId: `s${i % 40}`, prompt }, files: 2, assets: [{ asset: path.replace(".jpg", "") }] });
      }
      await older(ref, lines);
    };
    const large: Ref = { ...EPISODE, episode: "large" };
    const small: Ref = { ...EPISODE, episode: "small" };
    await make(large, 1_000);
    await make(small, 50);
    const reader = new JournalReader();
    const options = { root: library, reader, hashOf: async () => "0".repeat(64), live: () => [] };
    const took = async (ref: Ref, query: { limit: number; asset?: string }) => {
      const from = performance.now();
      const page = await listGenerations(options, ref, query);
      return { ms: performance.now() - from, page };
    };
    // Each journal is read once, as every reader of it does; then the two are asked by turns.
    for (const ref of [large, small]) await took(ref, { limit: 20 });
    const best = { large: Infinity, small: Infinity, asset: Infinity };
    const bytes = reader.bytesRead;
    for (let i = 0; i < 15; i += 1) {
      best.small = Math.min(best.small, (await took(small, { limit: 20 })).ms);
      const page = await took(large, { limit: 20 });
      expect(page.page.generations).toHaveLength(20);
      best.large = Math.min(best.large, page.ms);
    }
    const perPage = (reader.bytesRead - bytes) / 30;
    for (let i = 0; i < 3; i += 1) best.asset = Math.min(best.asset, (await took(large, { limit: 20, asset: "assets/images/s7" })).ms);
    const size = readFileSync(at(large, JOURNAL_RELATIVE_PATH)).length;
    console.log(`a page of 20: ${best.large.toFixed(1)} ms of 1,000 generations, ${best.small.toFixed(1)} ms of 50 (ratio ${(best.large / best.small).toFixed(2)}); of one asset, 25 in 1,000: ${best.asset.toFixed(1)} ms (ratio ${(best.asset / best.small).toFixed(2)}); ${Math.round(perPage / 1024)} KB read a page of ${Math.round(size / 1024)}`);
    expect(best.large / best.small).toBeLessThan(4);
    // No more is read than the page's runs and the lines walked past.
    expect(perPage).toBeLessThan(size / 10);
    for (const ref of [large, small]) rmSync(at(ref), { recursive: true, force: true });
  }, 60_000);
});
