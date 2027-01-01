// A result chosen, a run undone as one step, several results of one run, and a
// line of narration that stays the unit's take (ADR-0106): a whole gateway over
// a scratch library with the studio's own tools, every provider faked at fetch,
// on a series' episode and on a film's shot alike.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createFilm, createScene, createShot } from "@studio/film";
import type { GenerationChosen, Generations, StepFinished, StepUndone } from "@studio/contracts/bindings/ts/generations.ts";
import { journalChange, revisionOf } from "@studio/contracts/src/file-history.mjs";
import { withNameHeld } from "@studio/contracts/src/file-locks.mjs";
import { runName } from "@studio/contracts/src/generation-assets.mjs";
import { validateGenerations, type GenerationsDefinition } from "@studio/contracts/src/generations.mjs";
import type { UnfinishedStep, UnitJournal } from "@studio/contracts/bindings/ts/journal-answers.ts";
import { isJournalEvent, validateJournalAnswer } from "@studio/contracts/src/journal-answers.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal, ulid } from "@studio/contracts/src/journal.mjs";
import { reserveSpend } from "@studio/contracts/src/budget.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { validateNarrationTakes } from "@studio/contracts/src/narration-takes.mjs";
import { validateSeriesAnswer } from "@studio/contracts/src/series-answers.mjs";
import { REPLAYED_HEADER, REQUEST_KEY_HEADER, newRequestKey } from "@studio/contracts/src/request-key.mjs";
import { validateToolRuns } from "@studio/contracts/src/tool-runs.mjs";
import type { ToolRun } from "../src/contracts/types.js";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

type Ref = { channel: string; series: string; episode: string };
const EPISODE: Ref = { channel: "kitchen", series: "basics", episode: "one" };
const SHOT: Ref = { channel: "tide", series: "010-shore", episode: "010-sky" };
const BOTH: [string, Ref][] = [["a series' episode", EPISODE], ["a film's shot", SHOT]];
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const ASSET = "assets/images/s1";
const PICTURE = `${ASSET}.jpg`;
const RECORD = `${ASSET}.provenance.json`;
const PROMPT = `prompts/${ASSET}.txt`;
const LINE = "artifacts/narration/n1";
const TAKES = "artifacts/narration/takes.json";
const VOICES = "http://voices.test";
const KILLED_STEP = fileURLToPath(new URL("../../contracts/scripts/lib/killed-step.mjs", import.meta.url));

let dir: string;
let library: string;
let gateway: GatewayInstance;
let operator: Record<string, string>;
let token: Record<string, string>;
let agents: { call(tool: string, ref: Ref, params: Record<string, unknown>): Promise<{ isError: boolean; content: { text: string }[] }> };
let drawn = 0;
let spoken = 0;
let letGo: (() => void)[] = [];
/** What a test waits for is looked at again when the gateway says that a run ended, and when a prompt comes to wait: never by the clock. */
const over = new Set<string>();
let looks: (() => void)[] = [];
const look = () => { looks.forEach((again) => again()); };
const when = (so: () => boolean) => new Promise<void>((resolve) => {
  const again = () => { if (so()) { looks = looks.filter((one) => one !== again); resolve(); } };
  looks.push(again);
  again();
});

/** A line of speech, each its own sound. */
function wav(n: number): Buffer {
  const head = Buffer.alloc(44);
  const data = Buffer.alloc(32_000, n);
  head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(16_000, 24); head.writeUInt32LE(32_000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gw-choose-"));
  library = join(dir, "library");
  await mkdir(join(dir, "keys"), { recursive: true });
  await mkdir(join(library, "kitchen"), { recursive: true });
  await writeFile(join(library, "kitchen", "channel.json"), JSON.stringify({ title: "Kitchen" }));
  createFilm(library, { slug: "tide", title: "Tide" });
  createScene(library, { film: "tide", slug: "010-shore", title: "Shore" });
  createShot(library, { film: "tide", scene: "010-shore", slug: "010-sky", title: "Sky", source: "generated" });
  for (const [name, value] of Object.entries({ AVG_LIBRARY_ROOT: library, AVG_OPERATOR_KEY_FILE: undefined, FAL_KEY: "a-key-for-tests", AVG_TTS_WORKER_URL: VOICES })) vi.stubEnv(name, value);
  vi.stubGlobal("fetch", async (url: string | URL, init?: { body?: string; signal?: AbortSignal }) => {
    const address = String(url);
    if (address.startsWith("https://fal.run/")) {
      const { prompt, seed } = JSON.parse(init!.body!) as { prompt: string; seed?: number };
      if (prompt.includes("slow")) await new Promise<void>((resolve, reject) => { letGo.push(resolve); look(); init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)); });
      if (prompt.includes("refused") || seed === 102) return Response.json({ detail: "not this" }, { status: 422 });
      return Response.json({ images: [{ url: `https://cdn.example/${++drawn}.png` }], seed: seed ?? drawn });
    }
    if (address.startsWith("https://cdn.example/")) return new Response(Buffer.concat([PNG, Buffer.from(address)]));
    if (address.startsWith(VOICES)) {
      const said = join(dir, `said-${++spoken}.wav`);
      writeFileSync(said, wav(spoken));
      return Response.json({ ok: true, result: { job_id: `job-${spoken}`, wav_path: said, duration_sec: 1, actual_speaker: "ryan", model_path: "/models/a-voice", completed_at: "2026-12-24T10:00:00Z" } });
    }
    throw new Error(`unexpected fetch ${address}`);
  });
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
  config.libraryRoots = [library];
  gateway = await createGateway(config, resolveToken(config.token));
  operator = { authorization: `Bearer ${(await readFile(join(dir, "keys", "operator-key"), "utf-8")).trim()}` };
  token = { authorization: `Bearer ${gateway.token}` };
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
  for (const name of ["assets", "prompts", "artifacts", ".revisions", "journal", "settings.yaml"]) rmSync(at(SHOT, name), { recursive: true, force: true });
  rmSync(join(library, "tide", "journal"), { recursive: true, force: true });
});

const unit = (ref: Ref) => `/api/channels/${ref.channel}/series/${ref.series}/episodes/${ref.episode}`;
async function list(ref: Ref, asset = ASSET): Promise<Generations> {
  const res = await gateway.app.inject({ method: "GET", url: `${unit(ref)}/generations?asset=${asset}`, headers: operator });
  expect(res.statusCode, res.body).toBe(200);
  expect(validateGenerations("Generations", res.json()), res.body).toEqual([]);
  expect(res.body).not.toContain(library);
  return res.json() as Generations;
}
async function post<T>(ref: Ref, what: "choose" | "undo" | "finish" | "drop", payload: object, headers = operator) {
  const res = await gateway.app.inject({ method: "POST", url: `${unit(ref)}/generations/${what}`, headers, payload });
  const definition: GenerationsDefinition = res.statusCode >= 400 ? "GenerationsRefusal" : ({ choose: "GenerationChosen", undo: "StepUndone", finish: "StepFinished", drop: "StepDropped" } as const)[what];
  expect(validateGenerations(definition, res.json()), res.body).toEqual([]);
  expect(res.body).not.toContain(library);
  return { status: res.statusCode, body: res.json() as T & { error?: string; details?: Record<string, unknown> } };
}
const choose = (ref: Ref, payload: object, headers = operator) => post<GenerationChosen>(ref, "choose", payload, headers);
const undo = (ref: Ref, step: string, headers = operator) => post<StepUndone>(ref, "undo", { step }, headers);
async function start(ref: Ref, tool: string, params: Record<string, unknown>): Promise<ToolRun> {
  const res = await gateway.app.inject({ method: "POST", url: `${unit(ref)}/tool-runs`, headers: operator, payload: { tool, params } });
  expect(res.statusCode, res.body).toBe(202);
  return res.json() as ToolRun;
}
async function ended(ref: Ref, id: string): Promise<ToolRun> {
  await when(() => over.has(id));
  return (await gateway.app.inject({ method: "GET", url: `${unit(ref)}/tool-runs/${id}`, headers: operator })).json() as ToolRun;
}
async function person(ref: Ref, params: Record<string, unknown>, tool = "pva_generate_image"): Promise<ToolRun> {
  const run = await ended(ref, (await start(ref, tool, params)).id);
  expect(run.state, run.error ?? "").toBe("completed");
  return run;
}
const read = (ref: Ref, path: string) => (existsSync(at(ref, path)) ? revisionOf(readFileSync(at(ref, path))) : null);
const state = (ref: Ref, paths = [PICTURE, RECORD, PROMPT]) => paths.map((path) => read(ref, path));
const lines = (ref: Ref) => parseJournal(readFileSync(at(ref, JOURNAL_RELATIVE_PATH), "utf-8"), { strict: true });
const step = (ref: Ref, id: string) => lines(ref).filter((line) => line.correlationId === id);
const usd = (micros: number) => ({ currency: "USD", micros });

describe.each(BOTH)("of %s", (_what, ref) => {
  it("a result is chosen by its run, with its record, as one step that is undone and made again", async () => {
    const first = await person(ref, { sceneId: "s1", prompt: "a lamp" });
    const was = state(ref);
    const second = await person(ref, { sceneId: "s1", prompt: "a pier" });
    const is = state(ref);
    const { generations, assets: [asset] } = await list(ref);
    expect(asset!.revision).toBe(is[0]);
    expect(generations.map(({ run, results: [one] }) => [run, one!.result, one!.inPlace, one!.choosable])).toEqual([[second.id, 1, true, false], [first.id, 1, false, true]]);

    // Read before somebody else's change: refused, and nothing is touched.
    const stale = await choose(ref, { asset: ASSET, run: first.id, expectedRevision: was[0] });
    expect([stale.status, stale.body.error, stale.body.details]).toEqual([409, "CONFLICT", { path: PICTURE, currentRevision: is[0], changedBy: { step: second.id, origin: "human", at: expect.any(String) } }]);
    expect((await choose(ref, { asset: ASSET, run: first.id, expectedRevision: null })).status).toBe(409);
    expect(state(ref)).toEqual(is);

    const { status, body } = await choose(ref, { asset: ASSET, run: first.id, expectedRevision: is[0] });
    expect([status, body.files.map(({ path }) => path), body.takes, body.takesLeft]).toEqual([200, [PICTURE, RECORD], [], null]);
    // The prompt stays the words being worked on.
    expect(state(ref)).toEqual([was[0], was[1], is[2]]);
    const lines = step(ref, body.step!);
    expect(lines.map(({ type, actor }) => [type, actor])).toEqual([["file-changed", "human"], ["file-changed", "human"], ["result-chosen", "human"]]);
    for (const line of lines) expect(isJournalEvent(line)).toBe(true);
    // Choosing made nothing: the listing has the two runs, and which is in place has turned.
    const after = await list(ref);
    expect(after.generations.map(({ run, results: [one] }) => [run, one!.inPlace, one!.record!.inPlace, one!.choosable])).toEqual([[second.id, false, false, true], [first.id, true, true, false]]);
    expect((await choose(ref, { asset: ASSET, run: first.id, expectedRevision: was[0] })).body).toMatchObject({ step: null, files: [] });

    const undone = await undo(ref, body.step!);
    expect([undone.status, state(ref)]).toEqual([200, is]);
    expect((await undo(ref, undone.body.step)).status).toBe(200);
    expect(state(ref)).toEqual([was[0], was[1], is[2]]);
  });

  it("the agent chooses by its tool, and its step is undone as a person's is", async () => {
    const first = await person(ref, { sceneId: "s1", prompt: "a lamp" });
    await person(ref, { sceneId: "s1", prompt: "a pier" });
    const is = state(ref);
    const answer = await agents.call("pva_choose_generation", ref, { asset: ASSET, run: first.id });
    expect(answer.isError, answer.content[0]!.text).toBe(false);
    const chosen = /(choice_[0-9A-Z]{26})/.exec(answer.content[0]!.text)![1]!;
    expect(step(ref, chosen).map(({ type, actor, data }) => [type, actor, data.origin])).toEqual([["file-changed", "pi", "agent"], ["file-changed", "pi", "agent"], ["result-chosen", "pi", "agent"]]);
    expect((await undo(ref, chosen)).status).toBe(200);
    expect(state(ref)).toEqual(is);
    expect((await agents.call("pva_choose_generation", ref, { asset: ASSET, run: first.id, result: 2 })).isError).toBe(true);
    expect((await agents.call("pva_choose_generation", ref, { asset: ASSET, run: first.id, expectedRevision: "0123456789abcdef" })).isError).toBe(true);
    expect(state(ref)).toEqual(is);
  });

  it("what the agent chooses changes the asset and its record, and nothing that says who decides or what the unit is; a person's choice is the step whole", async () => {
    const own = ref === SHOT ? "shot.yaml" : "episode.yaml";
    const said = ref === SHOT ? readFileSync(at(ref, own), "utf-8") : "title: One\n";
    const PAPERS = [own, "pipeline.yaml"];
    const put = async (who: Record<string, string>, step: string, files: Record<string, string>) => {
      for (const [path, content] of Object.entries(files)) {
        const res = await gateway.app.inject({ method: "PUT", url: `${unit(ref)}/files`, headers: { ...who, "x-correlation-id": step }, payload: { path, content } });
        expect(res.statusCode, res.body).toBe(200);
      }
    };
    const [MINE, THEIRS] = ["run_01KCAW2Q0000000000000001G1", "run_01KCAW2Q0000000000000002G1"];
    try {
      await put(token, MINE, { [PICTURE]: "one", [own]: `${said}# one\n`, "pipeline.yaml": "# one\n" });
      writeFileSync(at(ref, JOURNAL_RELATIVE_PATH), `${JSON.stringify({ type: "stage-claimed", stage: "words", data: {} })}\n`, { flag: "a" });
      await put(operator, THEIRS, { [PICTURE]: "two", [own]: `${said}# two\n`, "pipeline.yaml": ref === SHOT ? "pipeline: film-shot-directed\n" : "pipeline: animated-explainer\n" });
      writeFileSync(at(ref, `${ASSET}.png`), "another");
      const papers = state(ref, PAPERS);
      const answer = await agents.call("pva_choose_generation", ref, { asset: ASSET, run: MINE });
      expect(answer.isError, answer.content[0]!.text).toBe(false);
      expect(state(ref, [PICTURE, `${ASSET}.png`])).toEqual([revisionOf("one"), null]);
      expect(state(ref, PAPERS)).toEqual(papers);
      // A person's puts back all that the step wrote.
      await put(operator, "run_01KCAW2Q0000000000000003G1", { [PICTURE]: "three" });
      expect((await choose(ref, { asset: ASSET, run: MINE, expectedRevision: revisionOf("three") })).status).toBe(200);
      expect(state(ref, [PICTURE, ...PAPERS])).toEqual(["one", `${said}# one\n`, "# one\n"].map((text) => revisionOf(text)));
    } finally {
      for (const name of PAPERS) rmSync(at(ref, name), { force: true });
      if (ref === SHOT) writeFileSync(at(ref, own), said);
    }
  });

  it("a result whose own file is a text of data is chosen back at the revision that is in place, by a person and by the agent", async () => {
    for (const [i, extension] of ["yaml", "jsonl"].entries()) {
      const [asset, file] = ["assets/data/t", `assets/data/t.${extension}`];
      const runs = [10, 20].map((n) => `run_01KCAW2Q00000000000000${n + i}G1`);
      for (const [n, run] of runs.entries()) {
        const res = await gateway.app.inject({ method: "PUT", url: `${unit(ref)}/files`, headers: { ...token, "x-correlation-id": run }, payload: { path: file, content: `n: ${n}\n` } });
        expect(res.statusCode, res.body).toBe(200);
      }
      expect((await choose(ref, { asset, run: runs[0], expectedRevision: revisionOf("n: 1\n") })).status).toBe(200);
      expect(read(ref, file)).toBe(revisionOf("n: 0\n"));
      const answer = await agents.call("pva_choose_generation", ref, { asset, run: runs[1], expectedRevision: revisionOf("n: 0\n") });
      expect(answer.isError, answer.content[0]!.text).toBe(false);
      expect(read(ref, file)).toBe(revisionOf("n: 1\n"));
      rmSync(at(ref, file));
    }
  });

  it("a run is undone as one step, whoever ran it: the picture, its record and its prompt", async () => {
    await person(ref, { sceneId: "s1", prompt: "a lamp" });
    const was = state(ref);
    expect((await agents.call("pva_generate_image", ref, { sceneId: "s1", prompt: "a pier" })).isError).toBe(false);
    const is = state(ref);
    const { run } = (await list(ref)).generations[0]!;
    const undone = await undo(ref, run);
    expect(undone.body.files.map(({ path }) => path).sort()).toEqual([PICTURE, RECORD, PROMPT].sort());
    expect(state(ref)).toEqual(was);
    const again = await undo(ref, run);
    expect([again.status, again.body.error]).toEqual([409, "NOTHING_TO_UNDO"]);
    expect((await undo(ref, undone.body.step)).status).toBe(200);
    expect(state(ref)).toEqual(is);
    // The words were written since: none of the three goes back.
    await gateway.app.inject({ method: "PUT", url: `${unit(ref)}/files`, headers: operator, payload: { path: PROMPT, content: "a pier at night" } });
    const refused = await undo(ref, run);
    expect([refused.status, refused.body.error, refused.body.details]).toEqual([409, "CONFLICT", { path: PROMPT, currentRevision: revisionOf("a pier at night"), changedBy: { step: expect.any(String), origin: "human", at: expect.any(String) } }]);
    expect(state(ref)).toEqual([is[0], is[1], revisionOf("a pier at night")]);
  });

  it("several results of one run are each paid, kept and chosen; the first is in place, and one refused leaves the others", async () => {
    // Its four seeds are 100 to 103, and the provider refuses the third.
    const run = await person(ref, { sceneId: "s1", prompt: "a lamp", seed: 100, count: 4 });
    const { generations: [one], assets: [asset] } = await list(ref);
    expect(one).toMatchObject({ run: run.id, state: "completed", reserved: usd(100_000), settled: usd(75_000), notMade: [{ state: "failed", error: expect.stringMatching(/422|not this/), reserved: usd(25_000), settled: usd(0) }] });
    expect(one!.results.map(({ result, path, inPlace, available, choosable, reserved, settled }) => [result, path, inPlace, available, choosable, reserved, settled])).toEqual([
      [1, PICTURE, true, true, false, usd(25_000), usd(25_000)], [2, PICTURE, false, true, true, usd(25_000), usd(25_000)], [3, PICTURE, false, true, true, usd(25_000), usd(25_000)],
    ]);
    expect(one!.results.map(({ seed }) => seed).sort()).toEqual([100, 101, 103]);
    expect(new Set(one!.results.map(({ revision }) => revision)).size).toBe(3);
    expect(new Set(one!.results.map(({ record }) => record!.revision)).size).toBe(3);

    const third = one!.results[2]!;
    expect((await choose(ref, { asset: ASSET, run: run.id, result: 3, expectedRevision: asset!.revision })).status).toBe(200);
    expect(state(ref, [PICTURE, RECORD])).toEqual([third.revision, third.record!.revision]);
    expect(JSON.parse(readFileSync(at(ref, RECORD), "utf-8")).seed).toBe(third.seed);
    expect((await list(ref)).generations[0]!.results.map(({ inPlace, choosable }) => [inPlace, choosable])).toEqual([[false, true], [false, true], [true, false]]);
    expect(await choose(ref, { asset: ASSET, run: run.id, result: 4, expectedRevision: third.revision })).toMatchObject({ status: 404, body: { error: "RESULT_NOT_FOUND" } });
  });

  it("four results asked with a key are one run, and its repeat starts nothing and draws none", async () => {
    const [key, before] = [newRequestKey(), drawn];
    const ask = () => gateway.app.inject({ method: "POST", url: `${unit(ref)}/tool-runs`, headers: { ...operator, [REQUEST_KEY_HEADER]: key }, payload: { tool: "pva_generate_image", params: { sceneId: "s1", prompt: "a lamp", count: 4 } } });
    const first = await ask();
    expect(first.statusCode, first.body).toBe(202);
    const run = await ended(ref, (first.json() as ToolRun).id);
    expect([run.state, drawn - before]).toEqual(["completed", 4]);
    const again = await ask();
    expect([again.statusCode, again.body, again.headers[REPLAYED_HEADER.toLowerCase()], drawn - before]).toEqual([202, first.body, "true", 4]);
    const { generations, unfinished } = await list(ref);
    expect([generations.map(({ run: id, results }) => [id, results.length]), unfinished]).toEqual([[[run.id, 4]], []]);
    expect(lines(ref).filter(({ type }) => type === "spend-reserved")).toHaveLength(ref === SHOT ? 0 : 4);
  });

  it("a choice, an undo, a finish and a drop asked a second time do no second thing", async () => {
    const first = await person(ref, { sceneId: "s1", prompt: "a lamp" });
    const second = await person(ref, { sceneId: "s1", prompt: "a pier" });
    const ask = { asset: ASSET, run: first.id, expectedRevision: read(ref, PICTURE) };
    const kill = () => expect(spawnSync(process.execPath, [KILLED_STEP, library, JSON.stringify(ref), JSON.stringify({ step: second.id }), "2"]).signal).toBe("SIGKILL");
    const twice = async (what: () => Promise<{ status: number; body: { error?: string; step?: string | null } }>) => {
      const one = await what();
      expect(one.status, JSON.stringify(one.body)).toBe(200);
      const [is, count] = [state(ref), lines(ref).length];
      const two = await what();
      expect([state(ref), lines(ref).length]).toEqual([is, count]);
      return [two.status, two.body.error ?? two.body.step];
    };
    let chosen = "";
    expect(await twice(async () => { const made = await choose(ref, ask); chosen ||= made.body.step!; return made; })).toEqual([200, null]);
    expect(await twice(() => undo(ref, chosen))).toEqual([409, "NOTHING_TO_UNDO"]);
    kill();
    const [left] = (await list(ref)).unfinished;
    expect(await twice(() => post(ref, "finish", { step: left!.step }))).toEqual([404, "STEP_NOT_FOUND"]);
    expect((await undo(ref, left!.step)).status).toBe(200);
    kill();
    const [stuck] = (await list(ref)).unfinished;
    writeFileSync(at(ref, PICTURE), "by hand");
    expect(await twice(() => post(ref, "drop", { step: stuck!.step }))).toEqual([404, "STEP_NOT_FOUND"]);
  });

  it("a run stopped as it put its files in place reads as made once it is finished, with its end and by whom, and not as lost", async () => {
    const STEP = "run_killed";
    const begin = (params: Record<string, unknown>) => journalChange(library, ref, { type: "tool-run-started", data: { tool: "pva_generate_image", origin: "agent", params: { sceneId: "s1", prompt: "a lamp", ...params }, assets: [{ asset: ASSET, kind: "image" }] } }, { correlationId: STEP, writer: "pi" });
    const put = [{ path: PICTURE, put: { content: "a lamp" } }, { path: RECORD, put: { content: JSON.stringify({ kind: "ImageProvenance", prompt: "a lamp" }) } }];
    const kill = () => expect(spawnSync(process.execPath, [KILLED_STEP, library, JSON.stringify(ref), JSON.stringify({ dir: at(ref), put }), "2"]).signal).toBe("SIGKILL");
    const one = async () => {
      const answer = await list(ref);
      expect(validateGenerations("Generations", answer)).toEqual([]);
      return answer.generations.find(({ run }) => run === STEP)!;
    };
    // Its files take the place of an earlier run's.
    await person(ref, { sceneId: "s1", prompt: "a pier" });
    await begin({ count: 3 });
    await reserveSpend(ref === SHOT ? join(library, ref.channel) : at(ref), { episode: ref, correlationId: STEP, capability: "image.generate", provider: "fal", estimate: { currency: "USD", micros: 25_000 } });
    kill();
    // Also while its lines say an earlier put of both: what is left to finish is not made.
    const journal = at(ref, JOURNAL_RELATIVE_PATH);
    const before = readFileSync(journal, "utf-8");
    for (const path of [PICTURE, RECORD]) await journalChange(library, ref, { type: "file-changed", data: { change: "written", path, kind: "file", revision: revisionOf(path), previous: null, origin: "agent" } }, { correlationId: STEP, writer: "pi" });
    expect(await one()).toMatchObject({ state: "unknown", endedAt: null });
    writeFileSync(journal, before);
    expect(await one()).toMatchObject({ state: "unknown", endedAt: null });
    expect((await one()).afterStop).toBeUndefined();
    const [left] = (await list(ref)).unfinished;
    expect((await post(ref, "finish", left!.finish!.body)).status).toBe(200);
    const end = lines(ref).at(-1)!;
    expect([end.type, end.data]).toEqual(["step-finished", { origin: "human", step: STEP }]);
    // One of the three it was asked for, and what it cost not learned: neither is made up.
    expect(await one()).toMatchObject({ by: "agent", state: "completed", endedAt: end.at, error: null, afterStop: { by: "human", asked: 3 }, results: [{ path: PICTURE, inPlace: true }], notMade: [], reserved: { micros: 25_000 }, settled: null });

    // Taken away by hand since: it was made, and its result says that it is not there.
    const picture = readFileSync(at(ref, PICTURE));
    rmSync(at(ref, PICTURE));
    expect(await one()).toMatchObject({ state: "completed", results: [{ path: PICTURE, inPlace: false }] });
    writeFileSync(at(ref, PICTURE), picture);

    // The same journal as an engine before this left it: made all the same, at its files' last line.
    writeFileSync(journal, readFileSync(journal, "utf-8").split("\n").filter((line) => !line.includes('"step-finished"')).join("\n"));
    const files = lines(ref).filter(({ type, correlationId }) => type === "file-changed" && correlationId === STEP);
    expect(await one()).toMatchObject({ state: "completed", endedAt: files.at(-1)!.at, afterStop: { by: null, asked: 3 } });
    // One of whose files nothing says is whole, its record: not known.
    writeFileSync(journal, readFileSync(journal, "utf-8").split("\n").filter((line) => !(line.includes('"file-changed"') && line.includes(RECORD))).join("\n"));
    expect(await one()).toMatchObject({ state: "unknown", endedAt: null });
  });

  it("the budget holds for each of several, and none made is a run that failed", async () => {
    writeFileSync(at(ref, "settings.yaml"), "budget:\n  currency: USD\n  limitMicros: 60000\n");
    await person(ref, { sceneId: "s1", prompt: "a lamp", count: 4 });
    const { generations: [some] } = await list(ref);
    expect([some!.results.length, some!.notMade.map(({ error, reserved }) => [/budget/.test(error), reserved])]).toEqual([2, [[true, null], [true, null]]]);
    const failed = await ended(ref, (await start(ref, "pva_generate_image", { sceneId: "s2", prompt: "refused", count: 2 })).id);
    expect(failed.state).toBe("failed");
    const { generations: [none], assets: [asset] } = await list(ref, "assets/images/s2");
    expect([none!.state, none!.results, none!.notMade.length, asset!.revision]).toEqual(["failed", [], 2, null]);
  });

  it("nothing is chosen while a run makes the asset, a person's or the agent's, nor by the gateway's token", async () => {
    const first = await person(ref, { sceneId: "s1", prompt: "a lamp" });
    await person(ref, { sceneId: "s1", prompt: "a pier" });
    const is = state(ref);
    const ask = { asset: ASSET, run: first.id, expectedRevision: is[0] };
    expect(await choose(ref, ask, token)).toMatchObject({ status: 403, body: { error: "OPERATOR_REQUIRED" } });
    expect(await undo(ref, first.id, token)).toMatchObject({ status: 403, body: { error: "OPERATOR_REQUIRED" } });

    const mine = await start(ref, "pva_generate_image", { sceneId: "s1", prompt: "slow" });
    await when(() => letGo.length === 1);
    expect(await choose(ref, ask)).toMatchObject({ status: 409, body: { error: "TOOL_RUNNING", retryable: true, details: { run: mine.id } } });
    // The agent's process sees a person's run too.
    const told = await agents.call("pva_choose_generation", ref, { asset: ASSET, run: first.id });
    expect([told.isError, told.content[0]!.text]).toEqual([true, expect.stringContaining(mine.id)]);
    expect(await undo(ref, mine.id)).toMatchObject({ status: 409, body: { error: "TOOL_RUNNING" } });
    letGo.forEach((go) => go());
    await ended(ref, mine.id);

    const theirs = agents.call("pva_generate_image", ref, { sceneId: "s1", prompt: "slow again" });
    await when(() => letGo.length === 2);
    expect((await choose(ref, { ...ask, expectedRevision: read(ref, PICTURE) })).body.error).toBe("TOOL_RUNNING");
    letGo.forEach((go) => go());
    await theirs;
    expect((await choose(ref, { ...ask, expectedRevision: read(ref, PICTURE) })).status).toBe(200);
  });

  it("a person's run whose gateway was killed reads as running for its name's lease: it can be made again meanwhile, and not chosen", async () => {
    const first = await person(ref, { sceneId: "s1", prompt: "a lamp" });
    await person(ref, { sceneId: "s1", prompt: "a pier" });
    const gone = `run_${ulid()}`;
    // As the gateway before this one left it: begun, with its name held, and in no memory.
    await journalChange(library, ref, { type: "tool-run-started", data: { tool: "pva_generate_image", origin: "human", params: { sceneId: "s1", prompt: "lost" }, assets: [{ asset: ASSET, kind: "image" }] } }, { correlationId: gone });
    const stateOf = async () => (await list(ref)).generations.find(({ run }) => run === gone)!.state;
    await withNameHeld(library, runName(gone), async () => {
      expect(await stateOf()).toBe("running");
      expect((await gateway.app.inject({ method: "GET", url: `${unit(ref)}/tool-runs/${gone}`, headers: operator })).json()).toMatchObject({ error: "RUN_NOT_FOUND" });
      expect(await choose(ref, { asset: ASSET, run: first.id, expectedRevision: read(ref, PICTURE) })).toMatchObject({ status: 409, body: { error: "TOOL_RUNNING", retryable: true, details: { run: gone } } });
      await person(ref, { sceneId: "s1", prompt: "again" });
    }, () => new Error("held"));
    expect(await stateOf()).toBe("unknown");
    expect((await choose(ref, { asset: ASSET, run: first.id, expectedRevision: read(ref, PICTURE) })).status).toBe(200);
  });

  it("what was freed cannot be chosen, and is said to be no longer kept", async () => {
    const first = await person(ref, { sceneId: "s1", prompt: "a lamp" });
    const kept = read(ref, RECORD)!;
    await person(ref, { sceneId: "s1", prompt: "a pier" });
    const is = state(ref);
    const store = at(ref, ".revisions", RECORD);
    for (const name of readdirSync(store)) if (name.endsWith(kept)) rmSync(join(store, name));
    expect((await list(ref)).generations[1]!.results.map(({ available, record, choosable }) => [available, record!.available, choosable])).toEqual([[true, false, false]]);
    expect(await choose(ref, { asset: ASSET, run: first.id, expectedRevision: is[0] })).toMatchObject({ status: 410, body: { error: "REVISION_NOT_KEPT", details: { path: RECORD } } });
    expect(state(ref)).toEqual(is);
  });

  it("the same choice asked twice at once is one step: both are told it is in place", async () => {
    const first = await person(ref, { sceneId: "s1", prompt: "a lamp" });
    const { revision } = (await list(ref)).generations[0]!.results[0]!;
    await person(ref, { sceneId: "s1", prompt: "a pier" });
    const ask = { asset: ASSET, run: first.id, expectedRevision: read(ref, PICTURE) };
    const both = await Promise.all([choose(ref, ask), choose(ref, ask)]);
    expect(both.map(({ status }) => status), JSON.stringify(both)).toEqual([200, 200]);
    const [made, ...others] = both.map(({ body }) => body).sort((a, b) => Number(a.step === null) - Number(b.step === null));
    expect([made!.step, others]).toEqual([expect.stringMatching(/^choice_/), [{ asset: ASSET, run: first.id, result: 1, step: null, files: [], takes: [], takesLeft: null }]]);
    expect(lines(ref).filter(({ type }) => type === "result-chosen")).toHaveLength(1);
    expect(read(ref, PICTURE)).toBe(revision);
  });

  it("a step left undone that can be finished no more, or whose record cannot be read, says so and is dropped by its own request", async () => {
    await person(ref, { sceneId: "s1", prompt: "a lamp" });
    const second = await person(ref, { sceneId: "s1", prompt: "a pier" });
    const kill = () => expect(spawnSync(process.execPath, [KILLED_STEP, library, JSON.stringify(ref), JSON.stringify({ step: second.id }), "2"]).signal).toBe("SIGKILL");
    const left = async () => {
      const { unfinished } = await list(ref);
      const journal = (await gateway.app.inject({ method: "GET", url: `${unit(ref)}/journal`, headers: token })).json() as UnitJournal;
      expect([validateJournalAnswer("UnitJournal", journal), journal.unfinished, unfinished.length]).toEqual([[], unfinished, 1]);
      return unfinished[0]!;
    };
    kill();
    const whole = await left();
    expect(whole.drop).toBeNull();
    expect(await post(ref, "drop", whole.finish!.body)).toMatchObject({ status: 409, body: { error: "STEP_UNFINISHED", message: expect.stringContaining("can be finished") } });
    // What it owes is gone from what is kept.
    for (const owed of [PICTURE, RECORD, PROMPT]) rmSync(at(ref, ".revisions", owed), { recursive: true, force: true });
    const stuck = await left();
    expect([stuck.finish, stuck.files.map(({ state }) => state).sort(), stuck.message]).toEqual([null, ["done", "lost", "lost"], expect.stringContaining("no longer kept")]);
    expect(await post(ref, "finish", stuck.drop!.body)).toMatchObject({ status: 410, body: { error: "REVISION_NOT_KEPT", message: stuck.message } });
    const is = state(ref);
    const { method, path, body } = stuck.drop!;
    expect((await gateway.app.inject({ method, url: path, headers: token, payload: body })).statusCode).toBe(403);
    const dropped = await gateway.app.inject({ method, url: path, headers: operator, payload: body });
    expect(validateGenerations("StepDropped", dropped.json()), dropped.body).toEqual([]);
    expect([dropped.statusCode, dropped.json(), state(ref)]).toEqual([200, { step: stuck.step, files: stuck.files }, is]);
    expect(await post(ref, "drop", body)).toMatchObject({ status: 404, body: { error: "STEP_NOT_FOUND" } });

    // A record that is whole in no way is told by its name alone.
    const name = "0123456789abcdef0123456789abcdef";
    mkdirSync(at(ref, "journal/steps"), { recursive: true });
    writeFileSync(at(ref, "journal/steps", `${name}.json`), JSON.stringify({ step: "a", files: [{ path: "../../../x", from: null, to: null }] }));
    const unread = await left();
    expect(unread).toMatchObject({ step: name, what: "unreadable", by: null, at: null, files: [], finish: null, message: expect.stringContaining(name) });
    expect(unread.message).not.toContain("..");
    expect(await post(ref, "drop", unread.drop!.body)).toMatchObject({ status: 200, body: { step: name, files: [] } });
    expect((await list(ref)).unfinished).toEqual([]);
  });

  it("nothing is offered to be chosen where the journal's folder leads out of the unit, and it is where it stays in", async () => {
    const first = await person(ref, { sceneId: "s1", prompt: "a lamp" });
    await person(ref, { sceneId: "s1", prompt: "a pier" });
    const choosable = async () => (await list(ref)).generations.at(-1)?.results.map((result) => result.choosable);
    const ask = { asset: ASSET, run: first.id, expectedRevision: read(ref, PICTURE) };
    const [journal, inside, outside] = [at(ref, "journal"), at(ref, "history"), join(dir, `away-${ref.channel}`)];
    await rename(journal, inside);
    try {
      await symlink("history", journal);
      expect(await choosable()).toEqual([true]);
      const chosen = await choose(ref, ask);
      expect(chosen.status, JSON.stringify(chosen.body)).toBe(200);
      expect((await undo(ref, chosen.body.step!)).status).toBe(200);
      const is = state(ref);
      await rm(journal);
      await rename(inside, outside);
      await symlink(outside, journal);
      expect((await choosable()) ?? []).not.toContain(true);
      for (const refused of [await choose(ref, ask), await undo(ref, first.id), await post(ref, "drop", { step: first.id })]) expect([refused.status, refused.body.error]).toEqual([403, "FORBIDDEN"]);
      expect(state(ref)).toEqual(is);
    } finally {
      await rm(journal, { force: true });
      await rename(existsSync(outside) ? outside : inside, journal);
    }
  });

  it("nothing is chosen, undone, finished or dropped through a folder that leads out of the unit, and nothing is made there", async () => {
    const first = await person(ref, { sceneId: "s1", prompt: "a lamp" });
    const second = await person(ref, { sceneId: "s1", prompt: "a pier" });
    const current = read(ref, PICTURE);
    expect(spawnSync(process.execPath, [KILLED_STEP, library, JSON.stringify(ref), JSON.stringify({ step: second.id }), "2"]).signal).toBe("SIGKILL");
    const outside = join(dir, `images-${ref.channel}`);
    await rename(at(ref, "assets/images"), outside);
    await symlink(outside, at(ref, "assets/images"), "dir");
    const was = readdirSync(outside).map((name) => [name, revisionOf(readFileSync(join(outside, name)))]);
    // What it was over is elsewhere now: it is finished no more.
    const [left] = (await list(ref)).unfinished;
    expect([left!.finish, left!.files.filter(({ path }) => path.startsWith("assets/")).map(({ state }) => state)]).toEqual([null, ["changed", "changed"]]);
    for (const refused of [await choose(ref, { asset: ASSET, run: first.id, expectedRevision: current }), await undo(ref, first.id), await post(ref, "finish", { step: left!.step })]) expect([refused.status, refused.body.error]).toEqual([403, "FORBIDDEN"]);
    expect((await post(ref, "drop", { step: left!.step })).status).toBe(200);
    expect(readdirSync(outside).map((name) => [name, revisionOf(readFileSync(join(outside, name)))])).toEqual(was);
    rmSync(at(ref, "assets/images"));
    rmSync(outside, { recursive: true });
  });

  it("a step a process was killed in is said by the listing and the journal, with what finishes it, and is then undone", async () => {
    await person(ref, { sceneId: "s1", prompt: "a lamp" });
    const was = state(ref);
    const second = await person(ref, { sceneId: "s1", prompt: "a pier" });
    const is = state(ref);
    const killed = spawnSync(process.execPath, [KILLED_STEP, library, JSON.stringify(ref), JSON.stringify({ step: second.id }), "2"], { encoding: "utf-8" });
    expect([killed.signal, killed.stdout], killed.stderr).toEqual(["SIGKILL", ""]);
    // One of the three is back, and the others are not.
    expect(state(ref).filter((one, i) => one !== is[i])).toHaveLength(1);

    const { unfinished: [left, ...others] } = await list(ref) as Generations & { unfinished: UnfinishedStep[] };
    expect(others).toEqual([]);
    expect([left!.what, left!.by, left!.files.map((file) => file.state)]).toEqual(["undo", "human", ["done", "owed", "owed"]]);
    const journal = await gateway.app.inject({ method: "GET", url: `${unit(ref)}/journal`, headers: token });
    expect(validateJournalAnswer("UnitJournal", journal.json()), journal.body).toEqual([]);
    expect((journal.json() as UnitJournal).unfinished).toEqual([left]);
    // And the list of the film's journals, or of the series', names the unit it is in.
    const film = ref === SHOT;
    const merged = await gateway.app.inject({ method: "GET", url: film ? "/api/films/tide/journal" : "/api/channels/kitchen/series/basics/journal", headers: token });
    expect(film ? validateJournalAnswer("FilmJournal", merged.json()) : validateSeriesAnswer("SeriesJournal", merged.json()), merged.body).toEqual([]);
    expect(merged.json()).toMatchObject({ unfinished: [{ unit: `${ref.channel}/${ref.series}/${ref.episode}`, steps: [left] }] });
    // Asked again, what is refused names the step to finish.
    const again = await undo(ref, second.id);
    expect(again).toMatchObject({ status: 409, body: { error: "STEP_UNFINISHED", details: { step: left!.step } } });
    expect((await choose(ref, { asset: ASSET, run: second.id, expectedRevision: read(ref, PICTURE) })).body.error).toBe("STEP_UNFINISHED");

    const { method, path, body } = left!.finish!;
    expect((await gateway.app.inject({ method, url: path, headers: token, payload: body })).statusCode).toBe(403);
    const finished = await gateway.app.inject({ method, url: path, headers: operator, payload: body });
    expect(validateGenerations("StepFinished", finished.json()), finished.body).toEqual([]);
    expect([finished.statusCode, (finished.json() as StepFinished).step, state(ref)]).toEqual([200, left!.step, was]);
    expect((await list(ref)).unfinished).toEqual([]);
    expect((await post(ref, "finish", body)).body.error).toBe("STEP_NOT_FOUND");
    expect((await undo(ref, left!.step)).status).toBe(200);
    expect(state(ref)).toEqual(is);
  });

  it("a line of narration spoken again, chosen or undone is the unit's take, each time, in the same step", async () => {
    const takes = () => {
      const doc = JSON.parse(readFileSync(at(ref, TAKES), "utf-8"));
      expect(validateNarrationTakes(doc)).toEqual([]);
      return doc as { takes: { id: string; text: string; audio: { path: string; hash: string }; timing?: unknown; voice: { provider: string } }[]; units: { sequence: { take: string }[] }[] };
    };
    const isTheLine = () => {
      const { takes: [one, other], units } = takes();
      const bytes = readFileSync(at(ref, `${LINE}.wav`));
      expect(one!.audio.hash).toBe(`sha256:${createHash("sha256").update(bytes).digest("hex")}`);
      expect(readFileSync(at(ref, one!.audio.path)).equals(bytes)).toBe(true);
      expect([one!.id, other!.id, units[0]!.sequence.map(({ take }) => take)]).toEqual(["title", "other", ["title", "other"]]);
      expect(readdirSync(at(ref, "assets/takes")).filter((name) => name.startsWith("title."))).toEqual([one!.audio.path.split("/").at(-1)]);
      return one!;
    };
    const speak = (text: string) => person(ref, { sceneId: "n1", text, voice: "ryan" }, "pva_synthesize_speech");
    const first = await speak("The lamp.");
    // The first is made a take by a person, as the agent does.
    await person(ref, { take: "title", audio: `${LINE}.wav`, text: "The lamp.", language: "en", provider: "qwen-local", unit: "recital" }, "pva_register_take");
    writeFileSync(at(ref, "artifacts/other.wav"), wav(200));
    await person(ref, { take: "other", audio: "artifacts/other.wav", text: "Another.", language: "en", provider: "qwen-local", unit: "recital", pauseBefore: 1 }, "pva_register_take");
    const untouched = takes().takes[1];
    isTheLine();

    const second = await speak("The pier.");
    expect(isTheLine()).toMatchObject({ text: "The pier.", language: "en", voice: { provider: "qwen-local" } });
    expect(step(ref, second.id).filter(({ type }) => type === "file-changed").map(({ data }) => data.path)).toEqual(expect.arrayContaining([`${LINE}.wav`, TAKES]));
    expect(takes().takes[1]).toEqual(untouched);

    const chosen = await choose(ref, { asset: LINE, run: first.id, expectedRevision: read(ref, `${LINE}.wav`) });
    expect([chosen.status, chosen.body.takes, chosen.body.takesLeft]).toEqual([200, ["title"], null]);
    expect(isTheLine().text).toBe("The lamp.");
    await undo(ref, chosen.body.step!);
    expect(isTheLine().text).toBe("The pier.");
    // Aligned since: the undo names the take, and the way back is to choose the line before.
    const doc = takes();
    doc.takes[0]!.timing = { path: "artifacts/timing/title.json", hash: `sha256:${"0".repeat(64)}` };
    const aligned = readFileSync(at(ref, TAKES));
    writeFileSync(at(ref, TAKES), JSON.stringify(doc));
    const refused = await undo(ref, second.id);
    expect(refused).toMatchObject({ status: 409, body: { error: "CONFLICT", details: { path: TAKES, takes: ["title"] }, message: expect.stringMatching(/changed since: title, aligned .*choose its earlier result/) } });
    expect(isTheLine()).toMatchObject({ text: "The pier.", timing: {} });
    const back = await choose(ref, { asset: LINE, run: first.id, expectedRevision: read(ref, `${LINE}.wav`) });
    expect([back.body.takes, isTheLine().text, isTheLine().timing]).toEqual([["title"], "The lamp.", undefined]);
    await undo(ref, back.body.step!);
    writeFileSync(at(ref, TAKES), aligned);
    await undo(ref, second.id);
    expect(isTheLine().text).toBe("The lamp.");
    expect(takes().takes[1]).toEqual(untouched);
  });

  it("two lines with one sound are told apart: a take follows its own, one that does not say it stays, and an undo names what changed", async () => {
    type Takes = { takes: { id: string; text: string; registeredFrom?: string }[] };
    const takes = () => (JSON.parse(readFileSync(at(ref, TAKES), "utf-8")) as Takes).takes;
    const texts = () => takes().map(({ id, text }) => [id, text]);
    const speak = (text: string) => person(ref, { sceneId: "n1", text, voice: "ryan" }, "pva_synthesize_speech");
    const register = (take: string, line: string) => person(ref, { take, audio: `artifacts/narration/${line}.wav`, text: "The lamp.", language: "en", provider: "qwen-local" }, "pva_register_take");
    const first = await speak("The lamp.");
    writeFileSync(at(ref, "artifacts/narration/n2.wav"), readFileSync(at(ref, `${LINE}.wav`)));
    await register("t1", "n1");
    await register("t2", "n2");
    await register("t3", "n1");
    // One registered before takes said it.
    writeFileSync(at(ref, TAKES), JSON.stringify({ ...JSON.parse(readFileSync(at(ref, TAKES), "utf-8")) as Takes, takes: takes().map(({ registeredFrom, ...take }) => (take.id === "t3" ? take : { ...take, registeredFrom })) }));
    const second = await speak("The pier.");
    expect(texts()).toEqual([["t1", "The pier."], ["t2", "The lamp."], ["t3", "The lamp."]]);
    const chosen = await choose(ref, { asset: LINE, run: first.id, expectedRevision: read(ref, `${LINE}.wav`) });
    expect([chosen.body.takes, chosen.body.takesLeft]).toEqual([["t1"], null]);
    // Spoken again from there, by the agent: it is told which was left, and why.
    const told = await agents.call("pva_synthesize_speech", ref, { sceneId: "n1", text: "The boat.", voice: "ryan" });
    expect(told.content[0]!.text).toMatch(/t1 in .* is now this: .*left as they were \(t3: .*n1\.wav and .*n2\.wav had the same sound\)/);
    await undo(ref, chosen.body.step!);

    const third = await speak("The quay.");
    await register("t4", "n2");
    const refused = await undo(ref, third.id);
    expect(refused).toMatchObject({ status: 409, body: { details: { path: TAKES, takes: ["t4"] }, message: expect.stringMatching(/changed since: t4 \(/) } });
    expect(second.state).toBe("completed");
  });

  it("a person registers a take from a sound of the unit alone, and only the take's files are written (ADR-0104)", async () => {
    const outside = join(dir, `sounds-${ref.channel}`);
    mkdirSync(outside);
    writeFileSync(join(outside, "theirs.wav"), wav(9));
    for (const folder of ["artifacts/narration", ".requests"]) mkdirSync(at(ref, folder), { recursive: true });
    writeFileSync(at(ref, `${LINE}.wav`), wav(7));
    writeFileSync(at(ref, ".requests/key.wav"), wav(8));
    await symlink(outside, at(ref, "artifacts/away"), "dir");
    const ask = (take: string, audio: string) => ({ take, audio, text: "A line.", language: "en", provider: "qwen-local" });
    for (const [take, audio] of [["t1", "artifacts/away/theirs.wav"], ["t1", "../theirs.wav"], ["t1", join(outside, "theirs.wav")], ["t1", ".requests/key.wav"], ["../t1", `${LINE}.wav`]] as const) {
      const asked = await gateway.app.inject({ method: "POST", url: `${unit(ref)}/tool-runs`, headers: operator, payload: { tool: "pva_register_take", params: ask(take, audio) } });
      if (asked.statusCode === 202) expect((await ended(ref, (asked.json() as ToolRun).id)).state, `${take} ${audio}`).toBe("failed");
      else expect(asked.statusCode, asked.body).toBe(400);
    }
    expect([existsSync(at(ref, TAKES)), existsSync(at(ref, "assets/takes")), readdirSync(outside)]).toEqual([false, false, ["theirs.wav"]]);
    const run = await person(ref, ask("t1", `${LINE}.wav`), "pva_register_take");
    const changed = step(ref, run.id).filter(({ type }) => type === "file-changed").map(({ data }) => data.path);
    expect(changed).toEqual([expect.stringMatching(/^assets\/takes\/t1\.[0-9a-f]{8}\.wav$/), TAKES]);
    rmSync(outside, { recursive: true });
    await rm(at(ref, ".requests"), { recursive: true, force: true });
  });

  it("a kept version is played from the middle, by the address of a file in place", async () => {
    await person(ref, { sceneId: "s1", prompt: "a lamp" });
    const bytes = readFileSync(at(ref, PICTURE));
    await person(ref, { sceneId: "s1", prompt: "a pier" });
    const [now, before] = (await list(ref)).generations.map(({ results: [one] }) => one!);
    expect(now!.address).toMatch(/^\/library\/.*\/s1\.jpg$/);
    expect(before!.address).toBe(before!.address!.replace(/[^/]+$/, before!.keptId!));
    const ask = (url: string, headers: Record<string, string> = {}) => gateway.app.inject({ method: "GET", url, headers });
    const signed = await gateway.app.inject({ method: "POST", url: "/api/library/signatures", headers: operator, payload: { paths: [before!.address, now!.address] } });
    const [kept, inPlace] = (signed.json() as { signed: { url: string }[] }).signed.map(({ url }) => url);
    for (const url of [kept!, inPlace!]) {
      const part = await ask(url, { range: "bytes=10-19" });
      expect([part.statusCode, part.headers["content-type"], part.rawPayload.length]).toEqual([206, "image/jpeg", 10]);
    }
    const middle = await ask(kept!, { range: "bytes=10-19" });
    expect([middle.headers["content-range"], middle.rawPayload]).toEqual([`bytes 10-19/${bytes.length}`, bytes.subarray(10, 20)]);
    expect((await ask(before!.address!)).statusCode).toBe(401);
    // Its record, and what the engine keeps beside it, are not among what is served.
    for (const path of [`${before!.address}.meta.json`, before!.address!.replace(/\/[^/]+$/, "")]) expect((await ask(path, operator)).statusCode, path).toBe(404);

    // The route that answers a version by its id takes ranges too.
    const url = `${unit(ref)}/revisions?path=${PICTURE}&id=${before!.keptId}`;
    const part = await ask(url, { ...operator, range: "bytes=-5" });
    expect([part.statusCode, part.headers["content-range"], part.rawPayload]).toEqual([206, `bytes ${bytes.length - 5}-${bytes.length - 1}/${bytes.length}`, bytes.subarray(-5)]);
    expect([(await ask(url, { ...operator, range: `bytes=${bytes.length}-` })).statusCode, (await ask(url, operator)).rawPayload]).toEqual([416, bytes]);
  });
});

it("a choice whose own result would say who decides is refused whole: nothing is changed, and nothing is said", async () => {
  const SCENE = { channel: "tide", series: "010-shore", episode: "_" };
  const scene = join(library, "tide/scenes/010-shore");
  const [shot, asset] = [join(scene, "shots/010-sky"), "shots/010-sky/pipeline"];
  const url = "/api/channels/tide/series/010-shore/files";
  const put = async (who: Record<string, string>, step: string, path: string, content: string) => expect((await gateway.app.inject({ method: "PUT", url, headers: { ...who, "x-correlation-id": step }, payload: { path, content } })).statusCode).toBe(200);
  const RUN = "run_01KCAW2Q0000000000000050G1";
  try {
    await put(token, RUN, `${asset}.yaml`, "pipeline: film-shot-auto\n");
    await put(token, RUN, `${asset}.bin`, "one");
    mkdirSync(join(shot, "journal"), { recursive: true });
    writeFileSync(join(shot, "journal/events.jsonl"), `${JSON.stringify({ type: "stage-claimed", stage: "media", data: {} })}\n`);
    await put(operator, "run_01KCAW2Q0000000000000051G1", `${asset}.yaml`, "pipeline: film-shot-directed\n");
    await put(operator, "run_01KCAW2Q0000000000000051G1", `${asset}.bin`, "two");
    const all = () => readdirSync(scene, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort().map((file) => [file, revisionOf(readFileSync(file))]);
    const was = all();
    const answer = await agents.call("pva_choose_generation", SCENE, { asset, run: RUN });
    expect([answer.isError, answer.content[0]!.text]).toEqual([true, expect.stringMatching(/would change who decides/)]);
    expect(all()).toEqual(was);
  } finally {
    for (const gone of ["pipeline.yaml", "pipeline.bin", "journal"]) rmSync(join(shot, gone), { recursive: true, force: true });
    rmSync(join(scene, "journal"), { recursive: true, force: true });
  }
});

it("an asset that is named as a file of a unit below, or as a pipeline's, takes none of them away when it is chosen", async () => {
  const [SCENE, FILM] = [{ channel: "tide", series: "010-shore", episode: "_" }, { channel: "tide", series: "_", episode: "_" }];
  const film = (path: string) => join(library, "tide", path);
  const scene = "scenes/010-shore";
  const was = new Map([`${scene}/shots/010-sky/shot.yaml`, `${scene}/scene.yaml`].map((file) => [file, readFileSync(film(file), "utf-8")]));
  const mine = "pipeline:\n  id: mine\n  version: \"1.0.0\"\n  stages:\n    - { id: words, name: Words, type: editorial, outputs: [{ contract: words.md, version: \"1.0.0\" }], gates: { autopilot: true, review: human, retry_on_failure: 0 }, depends_on: [] }\n";
  mkdirSync(film(`${scene}/shots/010-sky/journal`), { recursive: true });
  writeFileSync(film(`${scene}/shots/010-sky/journal/events.jsonl`), `${JSON.stringify({ type: "stage-claimed", stage: "media", data: {} })}\n`);
  for (const at of ["shots/_sky", "drafts/sky"]) cpSync(film(`${scene}/shots/010-sky`), film(`${scene}/${at}`), { recursive: true });
  mkdirSync(film("pipelines"), { recursive: true });
  writeFileSync(film("pipelines/mine.yaml"), mine);
  writeFileSync(film(`${scene}/shots/010-sky/pipeline.yaml`), "pipeline: mine\n");
  try {
    const CHOSEN: [Ref, string, string, string][] = [
      ...["shots/010-sky", "shots/_sky", "drafts/sky"].map((at): [Ref, string, string, string] => [SCENE, scene, `${at}/shot`, `${at}/shot.yaml`]),
      [SCENE, scene, "shots/010-sky/pipeline", "shots/010-sky/pipeline.yaml"], [FILM, "", `${scene}/scene`, `${scene}/scene.yaml`], [FILM, "", "pipelines/mine", "pipelines/mine.yaml"],
    ];
    for (const [i, [ref, base, asset, file]] of CHOSEN.entries()) {
      const run = `run_01KCAW2Q00000000000000${10 + i}G1`;
      const said = readFileSync(film(join(base, file)), "utf-8");
      const url = base === "" ? "/api/channels/tide/files" : "/api/channels/tide/series/010-shore/files";
      const made = async (content: string, step: string) => gateway.app.inject({ method: "PUT", url, headers: { ...token, "x-correlation-id": step }, payload: { path: `${asset}.bin`, content } });
      expect((await made("one", run)).statusCode).toBe(200);
      expect((await made("two", `run_01KCAW2Q00000000000000${30 + i}G1`)).statusCode).toBe(200);
      // What was made is chosen all the same.
      const answer = await agents.call("pva_choose_generation", ref, { asset, run });
      expect(answer.isError, `${asset}: ${answer.content[0]!.text}`).toBe(false);
      expect(readFileSync(film(join(base, `${asset}.bin`)), "utf-8")).toBe("one");
      expect.soft(existsSync(film(join(base, file))) && readFileSync(film(join(base, file)), "utf-8"), file).toBe(said);
      rmSync(film(join(base, `${asset}.bin`)));
    }
  } finally {
    for (const [file, text] of was) writeFileSync(film(file), text);
    for (const gone of ["pipelines", "journal", `${scene}/journal`, `${scene}/shots/_sky`, `${scene}/drafts`, `${scene}/shots/010-sky/pipeline.yaml`, `${scene}/shots/010-sky/journal`]) rmSync(film(gone), { recursive: true, force: true });
  }
});

describe("what is asked", () => {
  it("is refused in the one shape: a choice of no asset, of what was not read, of nothing there", async () => {
    const run = "run_01K6000000000000000000000A";
    for (const [payload, status, error] of [
      [{ asset: ASSET, run }, 400, "BAD_REQUEST"], [{ asset: "../s1", run, expectedRevision: null }, 400, "BAD_REQUEST"], [{ asset: ASSET, run, result: 0, expectedRevision: null }, 400, "BAD_REQUEST"],
      [{ asset: ASSET, run, expectedRevision: null }, 404, "RESULT_NOT_FOUND"],
    ] as const) expect(await choose(EPISODE, payload), JSON.stringify(payload)).toMatchObject({ status, body: { error } });
    expect(await choose({ ...EPISODE, episode: "none" }, { asset: ASSET, run, expectedRevision: null })).toMatchObject({ status: 404, body: { error: "UNIT_NOT_FOUND" } });
    expect(await undo(EPISODE, run)).toMatchObject({ status: 404, body: { error: "STEP_NOT_FOUND" } });
  });

  it("of which tools make several is said by the list of tools, and what several cost by the estimate", async () => {
    const answer = (await gateway.app.inject({ method: "GET", url: "/api/tools", headers: operator })).json() as { tools: { name: string; several: unknown }[] };
    expect(validateToolRuns("RunnableTools", answer)).toEqual([]);
    expect(answer.tools.filter(({ several }) => several !== null).map(({ name, several }) => [name, several])).toEqual([["pva_generate_image", { param: "count", most: 4 }]]);
    const res = await gateway.app.inject({ method: "POST", url: `${unit(EPISODE)}/tool-runs`, headers: operator, payload: { tool: "pva_estimate_cost", params: { tool: "pva_generate_image", params: { sceneId: "s1", prompt: "a", count: 3 } } } });
    expect((res.json() as ToolRun).result!.details).toMatchObject({ answer: "priced", amount: usd(75_000) });
  });
});
