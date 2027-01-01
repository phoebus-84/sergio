// ---------------------------------------------------------------------------
// The jobs and the record of a film's 3D sets (ADR-0138)
// ---------------------------------------------------------------------------
// What shared-place-sets.test.ts holds of a place's sets, for a film's, which
// go by the same road: a step is one job and one payment, whatever stops a call
// and whoever asks beside it. What differs: a job is of a step, so that two
// steps are made at once; and a set made before this goes on as it is.
//
// Against FakeAtlas: nothing leaves the machine and nothing is spent. A process
// that ends is told by the library as it was at that moment, gone on with from
// a copy.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFile, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { AtlasClient, FAKE_API_ROOT, FakeAtlas, NoopSleeper, estimate, type FakeAtlasOptions } from "@av/worldlabs-atlas";
import { toMicros } from "@studio/contracts/src/budget.mjs";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { moveFile } from "@studio/contracts/src/file-history.mjs";
import { putFile } from "@studio/contracts/src/guarded-write.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import * as notes from "../src/place-jobs.js";
import * as guards from "../src/trust-guards.js";
import { withRunContext } from "../src/run-context.js";
import { ATLAS_SETTINGS_RELATIVE, LOCATION_MESH_TOOL, LOCATION_SETS_TOOL, LOCATION_SET_TOOL, LOCATION_SPLAT_TOOL, LOCATION_VIEWS_TOOL, registerLocationTools } from "../src/location-tools.js";

type Params = Record<string, unknown>;
interface Tool { name: string; execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }>; details: Params }> }

const WORKER = fileURLToPath(new URL("./shared-place-sets.worker.ts", import.meta.url));
const WHERE = { film: "tide", location: "car_park", set: "a" };
const PICTURES = ["a", "b", "c"].map((name) => `locations/car_park/photos/${name}.png`);
const CREDITS = { images2PosedRGBD: 100, splats2Mesh: 1000, "atlasGenerate.perView": 50 };
const VIEWS = { viewsId: "around", path: "orbit", count: 2 };
const micros = (...of: Parameters<typeof estimate>) => toMicros(estimate(of[0], of[1], CREDITS).usd);
const [POSE, DRAFT, MESH, TWO_VIEWS] = [micros("images2PosedRGBD", {}), micros("posedImages2Splats", { refine: false }), micros("splats2Mesh", {}), micros("atlasGenerate", { views: 2 })];

let root: string;
let fake: FakeAtlas;
let tools: Record<string, Tool>;
let between: { before?: (path: string) => Promise<void> | void; after?: (path: string) => Promise<void> | void };
let bin: string[];
const previous = process.env.AVG_LIBRARY_ROOT;
const isTask = (path: string) => path.includes("/tasks:");
const filmDir = () => join(root, "tide");
const setDir = () => join(filmDir(), "locations/car_park/sets/a");
const noted = (step: string) => join(filmDir(), ".place-jobs/car_park/a", `${step}.json`);

function open(at = root): void {
  root = at;
  process.env.AVG_LIBRARY_ROOT = at;
  const registered: Tool[] = [];
  registerLocationTools({ registerTool: (tool: Tool) => registered.push(tool) } as never, {
    client: ({ onEvent }) => new AtlasClient({
      config: { apiKey: "wl_live_test_key", baseUrl: FAKE_API_ROOT, maxRetries: 0 }, fetchBytes: fake.fetchBytes, sleeper: new NoopSleeper(), random: () => 0.5, ...(onEvent ? { onEvent } : {}),
      transport: { request: async (request, signal) => {
        const path = new URL(request.url).pathname;
        await between.before?.(path);
        const answer = await fake.transport.request(request, signal);
        await between.after?.(path);
        return answer;
      } },
    }),
  });
  tools = Object.fromEntries(registered.map((tool) => [tool.name, tool]));
}
const atlas = (options: FakeAtlasOptions = {}) => { fake = new FakeAtlas(options); open(); };
const account = (value: Params = { plan: "paid", credits: CREDITS }) => {
  mkdirSync(join(root, ".render"), { recursive: true });
  writeFileSync(join(root, ATLAS_SETTINGS_RELATIVE), JSON.stringify(value));
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "film-sets-"));
  bin = [root];
  between = {};
  mkdirSync(join(filmDir(), "journal"), { recursive: true });
  mkdirSync(join(filmDir(), "locations/car_park/photos"), { recursive: true });
  writeFileSync(join(filmDir(), "film.yaml"), "title: Tide\n");
  for (const picture of PICTURES) {
    const head = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
    head.writeUInt32BE(13, 8);
    head.write("IHDR", 12);
    head.writeUInt32BE(1280, 16);
    head.writeUInt32BE(720, 20);
    writeFileSync(join(filmDir(), picture), Buffer.concat([head, Buffer.from(picture)]));
  }
  account();
  atlas();
});
afterEach(() => {
  for (const dir of bin) rmSync(dir, { recursive: true, force: true });
  if (previous === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = previous;
});

const run = (tool: string, params: Params = {}, signal?: AbortSignal) => tools[tool]!.execute("call", { ...WHERE, ...params }, signal, undefined, {});
const pose = () => run(LOCATION_SET_TOOL, { pictures: PICTURES });
const stop = async (step: string, more: Params = {}) => (await tools[LOCATION_SETS_TOOL]!.execute("call", { film: "tide", cancel: { location: "car_park", set: "a", step, ...more } }, undefined, undefined, {})).content[0]!.text;
const failed = (call: Promise<unknown>): Promise<Error> => call.then(() => { throw new Error("it did not fail"); }, (e) => e as Error);
const journal = () => (existsSync(join(filmDir(), JOURNAL_RELATIVE_PATH)) ? parseJournal(readFileSync(join(filmDir(), JOURNAL_RELATIVE_PATH), "utf-8")) : []);
const spent = () => journal().filter(({ type }) => type.startsWith("spend-")).map(({ type, data }) => [type.slice(6), (data as { cost?: { micros: number } }).cost?.micros ?? (data as { estimate?: { micros: number } }).estimate?.micros]);
const record = () => JSON.parse(readFileSync(join(setDir(), "set.json"), "utf-8"));
const keys = () => fake.requests.filter(({ path }) => isTask(path)).map(({ headers }) => headers["idempotency-key"]);
const short = () => account({ plan: "paid", credits: CREDITS, maxWaitMinutes: 1 });

/** The library as a process that ends now leaves it; the call that was cut off never hears more. */
function endsAt(when: (path: string) => boolean, moment: "before" | "after"): { left: Promise<string>; let: () => void } {
  let leave!: (at: string) => void;
  let release!: () => void;
  const left = new Promise<string>((resolve) => { leave = resolve; });
  const hold = new Promise<void>((resolve) => { release = resolve; });
  let done = false;
  between[moment] = async (path) => {
    if (done || !when(path)) return;
    done = true;
    const at = mkdtempSync(join(tmpdir(), "film-sets-left-"));
    bin.push(at);
    cpSync(root, at, { recursive: true, filter: (from) => !/[\\/]\.(locks|making)$/.test(from) });
    leave(at);
    await hold;
  };
  return { left, let: release };
}
/** Go on from what a call that is cut off leaves; the call is let go after, on its own library. */
async function cutOff(call: () => Promise<unknown>, when: (path: string) => boolean, moment: "before" | "after", after: () => Promise<void>): Promise<void> {
  const cut = endsAt(when, moment);
  const lost = call().catch(() => undefined);
  const first = root;
  open(await cut.left);
  await after();
  process.env.AVG_LIBRARY_ROOT = first;
  cut.let();
  await lost;
}

/** The Atlas of the test for another process of the machine, which asks for a step; `first` is waited for before each request is answered. */
async function beside(tool: string, params: Params, work: () => Promise<void> = async () => undefined, first?: (url: string) => Promise<void>): Promise<{ made: boolean; text: string }> {
  const server = createServer((request, response) => void (async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const { url, request: asked, text, bytes } = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
    if (url) return void response.end(JSON.stringify({ bytes: Buffer.from(await fake.fetchBytes(url)).toString("base64") }));
    await first?.(asked.url);
    response.end(JSON.stringify(await fake.transport.request({ ...asked, ...(text !== undefined ? { body: text } : bytes !== undefined ? { body: new Uint8Array(Buffer.from(bytes, "base64")) } : {}) })));
  })().catch((error: unknown) => { response.statusCode = 500; response.end(String(error)); }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const over = new AbortController();
  let ended: Promise<unknown> | undefined;
  try {
    const other = promisify(execFile)(process.execPath, ["--import", "tsx", WORKER, root, `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, tool, JSON.stringify({ ...WHERE, ...params })], { signal: over.signal, killSignal: "SIGKILL", timeout: 45_000 });
    ended = other.catch(() => undefined);
    await work();
    return JSON.parse((await other).stdout);
  } finally {
    over.abort();
    await ended;
    await new Promise((resolve) => void server.close(resolve));
  }
}

it("the ledger of a film whose steps all come out is as it always was: a reservation and what it cost for each, in their order", async () => {
  await pose();
  await run(LOCATION_VIEWS_TOOL, VIEWS);
  await run(LOCATION_SPLAT_TOOL, { withViews: ["around"] });
  await run(LOCATION_MESH_TOOL);
  const lines = journal().filter(({ type }) => type.startsWith("spend-")).map(({ type, data }) => {
    const { capability, provider, profile, purpose, estimate: of, cost, basis } = data as Record<string, { micros: number } & string>;
    return type === "spend-reserved" ? [type, capability, provider, profile, purpose, of!.micros] : [type, cost!.micros, basis];
  });
  expect(lines).toEqual([
    ["spend-reserved", "world.reconstruct", "worldlabs-atlas", "worldlabs-atlas/images2PosedRGBD", "location car_park, set a: pose 3 pictures", POSE], ["spend-settled", POSE, "estimate"],
    ["spend-reserved", "world.render", "worldlabs-atlas", "worldlabs-atlas/atlasGenerate.perView", "location car_park, set a: views around (2)", TWO_VIEWS], ["spend-settled", TWO_VIEWS, "estimate"],
    ["spend-reserved", "world.reconstruct", "worldlabs-atlas", "worldlabs-atlas/posedImages2Splats.draft", "location car_park, set a: draft splat from 5 frames", DRAFT], ["spend-settled", DRAFT, "estimate"],
    ["spend-reserved", "world.mesh", "worldlabs-atlas", "worldlabs-atlas/splats2Mesh", "location car_park, set a: mesh draft from the draft splat", MESH], ["spend-settled", MESH, "estimate"],
  ]);
  expect(record()).toMatchObject({ film: "tide", location: "car_park", set: "a", posed: { frames: 3 } });
  for (const name of ["of", "askedBy"]) expect(record()).not.toHaveProperty(name);
});

describe("a film's step whose job ended with nothing made", () => {
  it("is a new job when it is asked for again: stopped, failed or given up, each once on the ledger", async () => {
    await pose();
    short();
    atlas({ looksUntilDone: 30 });
    await failed(run(LOCATION_SPLAT_TOOL));
    expect(await stop("splat-draft")).toContain("🛑 Atlas stopped");
    await failed(run(LOCATION_SPLAT_TOOL));
    expect(await stop("splat-draft", { giveUp: true })).toContain("is given up");
    await failed(run(LOCATION_SPLAT_TOOL));
    expect([fake.submitted("posedImages2Splats").length, new Set(keys()).size, spent().filter(([type, cost]) => type === "settled" && cost === DRAFT).length]).toEqual([3, 3, 3]);
  });

  it("failed: a mesh, whose failure may be charged, is made and paid again; a splat, which is free when it fails, is given back", async () => {
    await pose();
    atlas({ failing: { posedImages2Splats: { reason: "BAD", message: "no" } } });
    await failed(run(LOCATION_SPLAT_TOOL));
    await failed(run(LOCATION_SPLAT_TOOL));
    expect([fake.submitted("posedImages2Splats").length, spent().slice(2).map(([type]) => type)]).toEqual([2, ["reserved", "released", "reserved", "released"]]);
    atlas();
    await run(LOCATION_SPLAT_TOOL);
    atlas({ failing: { splats2Mesh: { reason: "NO_SURFACE", message: "no" } } });
    await failed(run(LOCATION_MESH_TOOL));
    await failed(run(LOCATION_MESH_TOOL));
    expect([fake.submitted("splats2Mesh").length, spent().filter(([type, cost]) => type === "settled" && cost === MESH).length]).toEqual([2, 2]);
  });
});

describe("a film's step whose job was noted and never sent", () => {
  /** Leave one, a day and more ago with `old`; go on from it. */
  const left = (old: boolean, after: () => Promise<void>) => cutOff(pose, isTask, "before", async () => {
    // As a process that ends before its request may leave has it: nothing says that one may have.
    rmSync(join(filmDir(), ".place-jobs/car_park/a/pose.sent"), { recursive: true });
    if (old) writeFileSync(noted("pose"), JSON.stringify({ ...JSON.parse(readFileSync(noted("pose"), "utf-8")), startedAt: new Date(Date.now() - 25 * 3_600_000).toISOString() }));
    await after();
  });

  it("a day ago is let go by whoever asks for the step again, and its money is given back", () => left(true, async () => {
    await pose();
    expect([keys().length, spent().map(([type]) => type)]).toEqual([1, ["reserved", "released", "reserved", "settled"]]);
  }));

  it.each([["stopped", false, {}], ["given up", false, { giveUp: true }], ["given up a day later", true, { giveUp: true }]])("is let go at no price when it is %s", (_name, old, how) => left(old, async () => {
    expect(await stop("pose", how)).toMatch(/was noted and never sent: it is let go, and what was set aside for it is given back to tide/);
    expect([keys().length, spent().map(([type]) => type), existsSync(noted("pose"))]).toEqual([0, ["reserved", "released"], false]);
  }));
});

it("a film's set with a job under way keeps its name: neither it nor its place is moved, and the job is collected once", async () => {
  await pose();
  short();
  atlas({ looksUntilDone: 8 });
  await failed(run(LOCATION_SPLAT_TOOL));
  const history = { root, unit: { channel: "tide", series: "_", episode: "_" }, origin: "human" as const };
  for (const [from, to] of [["locations/car_park/sets/a", "locations/car_park/sets/b"], ["locations/car_park", "locations/garage"]]) {
    expect(await moveFile(history, { from: from!, to: to! })).toMatchObject({ outcome: "set-job", job: { set: "locations/car_park/sets/a", step: "splat-draft", by: null } });
  }
  const set = existsSync(join(filmDir(), "locations/car_park/sets/b")) ? "b" : "a";
  await run(LOCATION_SPLAT_TOOL, { set });
  expect([fake.submitted("posedImages2Splats").length, spent().slice(2)]).toEqual([1, [["reserved", DRAFT], ["settled", DRAFT]]]);
  expect(await moveFile(history, { from: "locations/car_park/sets/a", to: "locations/car_park/sets/b" })).toMatchObject({ outcome: "moved" });
});

it("the note of a job that is over goes last of what is left of it: whatever stops that, the job is found", async () => {
  await pose();
  let request = "";
  // Its request cannot be taken away: a folder is where it was.
  between.after = (path) => {
    if (request || !/\/operations\//.test(path)) return;
    const dir = join(filmDir(), ".place-jobs/car_park/a");
    request = join(dir, readdirSync(dir).find((name) => name.startsWith("splat-draft.request-"))!);
    rmSync(request);
    mkdirSync(join(request, "kept"), { recursive: true });
  };
  await run(LOCATION_SPLAT_TOOL).catch(() => undefined);
  expect([existsSync(request), existsSync(noted("splat-draft"))]).toEqual([true, true]);
});

describe("a step made late, by a call that was stopped while it waited for its job", () => {
  const loseTheSet = () => { for (const one of readdirSync(join(root, ".locks"), { recursive: true })) { const lock = join(root, ".locks", String(one)); if (statSync(lock).isFile()) rmSync(lock); } };
  /** Another process asks for the pose, and is ended when its request is at Atlas's door, which has it. */
  const cutBeside = async () => {
    const before = fake.submitted("images2PosedRGBD").length;
    let reached!: () => void;
    let gone!: () => void;
    const atTheDoor = new Promise<void>((resolve) => { reached = resolve; });
    const isGone = new Promise<void>((resolve) => { gone = resolve; });
    await expect(beside(LOCATION_SET_TOOL, { pictures: PICTURES }, async () => { await atTheDoor; throw new Error("cut"); }, async (url) => { if (isTask(url)) { reached(); await isGone; } })).rejects.toThrow("cut");
    gone();
    await vi.waitFor(() => expect(fake.submitted("images2PosedRGBD")).toHaveLength(before + 1));
  };
  it.each([
    ["was given up", async () => expect(await beside(LOCATION_SETS_TOOL, { cancel: { location: "car_park", set: "a", step: "pose", giveUp: true } })).toMatchObject({ text: expect.stringContaining("is given up") })],
    ["was collected, and its file taken away", async () => {
      expect(await beside(LOCATION_SET_TOOL, { pictures: PICTURES })).toMatchObject({ made: true });
      rmSync(join(setDir(), "posed.json"));
    }],
  ])("which %s: the job asked for since stays counted, since its request may have left", async (_name, meanwhile) => {
    let isStopped = false;
    between.before = async (path) => {
      if (isStopped || !/\/operations\//.test(path)) return;
      isStopped = true;
      loseTheSet();
      await meanwhile();
      loseTheSet();
      await cutBeside();
      loseTheSet();
    };
    await pose().catch(() => undefined);
    await expect(pose()).rejects.toThrow("already has its posed frames");
    const types = spent().map(([type]) => type).sort();
    expect([fake.submitted("images2PosedRGBD").length, types]).toEqual([2, ["reserved", "reserved", "settled", "settled"]]);
  }, 60_000);
});

describe("two who ask for a film's step at once", () => {
  it("are one job and one payment, and the second is told", async () => {
    let reached!: () => void;
    let letGo!: () => void;
    const atTheDoor = new Promise<void>((resolve) => { reached = resolve; });
    const refused = new Promise<void>((resolve) => { letGo = resolve; });
    let message = "";
    const made = await beside(LOCATION_SET_TOOL, { pictures: PICTURES }, async () => {
      await atTheDoor;
      ({ message } = await failed(pose()));
      letGo();
    }, async (url) => { if (isTask(url)) { reached(); await refused; } });
    expect(made).toMatchObject({ made: true });
    expect(message).toMatch(/another call is at work on this step of locations\/car_park\/sets\/a now \(a job is noted there: pose, begun .*Nothing was submitted or reserved/);
    expect([fake.submitted("images2PosedRGBD").length, spent()]).toEqual([1, [["reserved", POSE], ["settled", POSE]]]);
  }, 60_000);

  it("ask for two steps, and both are made, each by its own job; the record has both", async () => {
    await pose();
    let other: Promise<{ made: boolean }> | undefined;
    // While the splat is at Atlas's door, another process makes views.
    between.before = async (path) => { if (isTask(path) && !other) { other = beside(LOCATION_VIEWS_TOOL, VIEWS); await other; } };
    await run(LOCATION_SPLAT_TOOL);
    expect(await other).toMatchObject({ made: true });
    expect(record()).toMatchObject({ splats: { draft: { file: "draft.spz" } }, views: { around: { frames: 2 } } });
    expect([keys().length, spent().filter(([type]) => type === "settled").length]).toEqual([3, 3]);
  }, 60_000);
});

describe("a call for a film's step that is cut off", () => {
  it.each<[string, (path: string) => boolean, "before" | "after"]>([
    ["before Atlas heard the request", isTask, "before"],
    ["when Atlas had the job and its answer was not heard", isTask, "after"],
    ["while it waited for the job", (path) => /\/operations\//.test(path), "before"],
  ])("%s is gone on with: one job, one payment", async (_name, when, moment) => {
    await cutOff(pose, when, moment, async () => {
      expect(spent()).toEqual([["reserved", POSE]]);
      await pose();
      expect([fake.submitted("images2PosedRGBD").length, new Set(keys()).size, spent()]).toEqual([1, 1, [["reserved", POSE], ["settled", POSE]]]);
      expect(existsSync(noted("pose"))).toBe(false);
    });
  });

  it("in its uploads leaves money that the next asking gives back", async () => {
    await cutOff(pose, (path) => path.includes("asset"), "before", async () => {
      await pose();
      expect(spent().map(([type]) => type)).toEqual(["reserved", "released", "reserved", "settled"]);
    });
  });

  it("on another machine leaves money that stays counted, and that is said", async () => {
    await pose();
    await cutOff(() => run(LOCATION_SPLAT_TOOL), (path) => /\/operations\//.test(path), "before", async () => {
      rmSync(join(filmDir(), ".place-jobs"), { recursive: true });
      const made = await run(LOCATION_SPLAT_TOOL);
      expect(made.content[0]!.text).toMatch(/is open on the ledger of tide, and stays counted/);
      expect(spent().slice(2).map(([type]) => type)).toEqual(["reserved", "reserved", "settled"]);
    });
  });
});

describe("a film's set made before its record was the engine's", () => {
  /** A set and the job of its splat, as the tools left them before. */
  const before = async (purpose = "location car_park, set a: draft splat from 3 frames") => {
    await pose();
    short();
    atlas({ looksUntilDone: 8 });
    await failed(run(LOCATION_SPLAT_TOOL));
    const now = JSON.parse(readFileSync(noted("splat-draft"), "utf-8"));
    rmSync(join(filmDir(), ".place-jobs"), { recursive: true });
    const { posed: { framesSha256: _hash, ...posed }, ...rest } = record();
    writeFileSync(join(setDir(), "set.json"), JSON.stringify({ ...rest, posed }));
    // Its reservation was left open, by a session that ended.
    const lines = journal();
    const at = lines.findIndex(({ type, data }) => type === "spend-settled" && (data as { reserveId: string }).reserveId === now.reserveId);
    writeFileSync(join(filmDir(), JOURNAL_RELATIVE_PATH), lines.filter((_, i) => i !== at).map((line) => JSON.stringify((line.data as { reserveId?: string }).reserveId === now.reserveId ? { ...line, data: { ...line.data as object, purpose, detail: undefined } } : line)).join("\n") + "\n");
    mkdirSync(join(setDir(), "jobs"));
    writeFileSync(join(setDir(), "jobs/splat-draft.json"), JSON.stringify({ step: "splat-draft", task: now.task, operationId: now.operationId, asked: now.asked, reserveId: now.reserveId, submittedAt: now.startedAt, price: { ...now.price, usd: 0 }, request: { refine: false } }));
  };

  it("goes on as it is: its job is collected and paid once, at what was set aside, and the next steps are made", async () => {
    await before();
    const text = (await tools[LOCATION_SETS_TOOL]!.execute("call", { film: "tide" }, undefined, undefined, {})).content[0]!.text;
    expect(text).toContain("⏳ job splat-draft: Atlas operation");
    // To look is to change nothing.
    expect([existsSync(join(setDir(), "jobs/splat-draft.json")), existsSync(join(filmDir(), ".place-jobs"))]).toEqual([true, false]);
    await run(LOCATION_SPLAT_TOOL);
    expect([fake.submitted("posedImages2Splats").length, spent().slice(2)]).toEqual([1, [["reserved", DRAFT], ["settled", DRAFT]]]);
    expect([existsSync(join(setDir(), "jobs")), existsSync(noted("splat-draft"))]).toEqual([false, false]);
    account();
    await run(LOCATION_MESH_TOOL);
    await run(LOCATION_VIEWS_TOOL, VIEWS);
    expect(record()).toMatchObject({ splats: { draft: {} }, meshes: { draft: {} }, views: { around: { framesSha256: expect.any(String) } } });
  });

  it("closes no reservation but one of its own set, whatever its note says", async () => {
    await before("location yard, set b: draft splat from 3 frames");
    await run(LOCATION_SPLAT_TOOL);
    expect(spent().slice(2)).toEqual([["reserved", DRAFT]]);
  });

  it("believes no note that is kept through a link where anyone writes", async () => {
    await before();
    const at = join(setDir(), "jobs/splat-draft.json");
    renameSync(at, join(filmDir(), "stash.json"));
    symlinkSync(join(filmDir(), "stash.json"), at);
    await expect(run(LOCATION_SPLAT_TOOL)).rejects.toThrow(/jobs\/splat-draft\.json, a note of a job from before .*nothing was asked for/);
    expect([keys().length, spent().slice(2)]).toEqual([1, [["reserved", DRAFT]]]);
  });

  it("with a note that names no job, is asked nothing for that step, and the note is left", async () => {
    await before();
    const at = join(setDir(), "jobs/splat-draft.json");
    for (const text of ["{", "null", JSON.stringify({ step: "splat-draft" })]) {
      writeFileSync(at, text);
      await expect(run(LOCATION_SPLAT_TOOL), text).rejects.toThrow(/jobs\/splat-draft\.json, a note of a job from before .*nothing was asked for/);
      expect(readFileSync(at, "utf-8")).toBe(text);
    }
    expect(keys()).toHaveLength(1);
  });
});

describe("the record of a film's set", () => {
  it("is written by the tools that make its steps, and by no other write of the agent's or a person's", async () => {
    await pose();
    for (const by of ["agent", "human"] as const) {
      for (const file of ["set.json", "jobs/pose.json"]) {
        await expect(askedThrough({ by, entry: "a tool" }, () => atTheDoors(root, () => putFile(join(setDir(), file), "{}"))), `${by} ${file}`).rejects.toMatchObject({ code: "ENGINE_RECORD", details: { record: "place-set" } });
      }
    }
    // The tools themselves, asked by the agent.
    await askedThrough({ by: "agent", entry: "a tool" }, () => atTheDoors(root, () => run(LOCATION_SPLAT_TOOL)));
    expect(record().splats.draft).toMatchObject({ file: "draft.spz" });
    // No line of the history of files says it: what a person puts back is the set's files.
    expect(journal().filter(({ data }) => JSON.stringify(data).includes("set.json"))).toEqual([]);
    expect(journal().filter(({ data }) => JSON.stringify(data).includes("draft.spz")).length).toBeGreaterThan(0);
  });

  it("that is not what the tools write is refused in words, and left as it is", async () => {
    await pose();
    const whole = record();
    for (const text of ["{", "null", JSON.stringify({ ...whole, views: undefined }), JSON.stringify({ ...whole, splats: { draft: {} } }), JSON.stringify({ ...whole, posed: 1 }), JSON.stringify({ ...whole, pictures: [1] })]) {
      writeFileSync(join(setDir(), "set.json"), text);
      await expect(run(LOCATION_VIEWS_TOOL, VIEWS), text).rejects.toThrow(/set\.json is not the record of a set, as these tools write it\. It was left as it is, and nothing was asked for/);
      expect(readFileSync(join(setDir(), "set.json"), "utf-8")).toBe(text);
    }
    expect([keys().length, spent().length]).toEqual([1, 2]);
  });

  it("knows the frames that a later step is made from: a file that is another is refused before anything is asked", async () => {
    await pose();
    await run(LOCATION_VIEWS_TOOL, VIEWS);
    const asked = keys().length;
    for (const [file, params] of [["views/around/views.json", { withViews: ["around"] }], ["posed.json", {}]] as const) {
      const text = readFileSync(join(setDir(), file), "utf-8");
      writeFileSync(join(setDir(), file), text.replace(/asset_\d+/, "asset_9999"));
      await expect(run(LOCATION_SPLAT_TOOL, params), file).rejects.toThrow(`${file} is not as it was kept`);
      writeFileSync(join(setDir(), file), text);
    }
    expect(keys()).toHaveLength(asked);
    await run(LOCATION_SPLAT_TOOL, { withViews: ["around"] });
  });

  it("says of a step whose file was taken away that it may be made again; asked for the same, Atlas gives what it made, for nothing", async () => {
    await pose();
    await run(LOCATION_SPLAT_TOOL);
    await expect(run(LOCATION_SPLAT_TOOL)).rejects.toThrow("draft.spz already exists");
    rmSync(join(setDir(), "draft.spz"));
    expect((await run(LOCATION_SPLAT_TOOL)).content[0]!.text).toContain("nothing was paid for it now");
    expect([existsSync(join(setDir(), "draft.spz")), fake.submitted("posedImages2Splats").length, spent().at(-1)![0]]).toEqual([true, 1, "released"]);
  });

  it("says so of the posed frames too: posed again, the pictures are sent again, and it is a new job and a new payment", async () => {
    await pose();
    await expect(pose()).rejects.toThrow("already has its posed frames");
    rmSync(join(setDir(), "posed.json"));
    await pose();
    expect([existsSync(join(setDir(), "posed.json")), fake.submitted("images2PosedRGBD").length, spent()]).toEqual([true, 2, [["reserved", POSE], ["settled", POSE], ["reserved", POSE], ["settled", POSE]]]);
  });

  it("holds the last making of a step made twice; how the first was made is in its provenance", async () => {
    await pose();
    await run(LOCATION_VIEWS_TOOL, VIEWS);
    await run(LOCATION_SPLAT_TOOL);
    const first = record().splats.draft.operationId;
    rmSync(join(setDir(), "draft.spz"));
    await run(LOCATION_SPLAT_TOOL, { withViews: ["around"] });
    const { operationId } = record().splats.draft;
    expect(operationId).not.toBe(first);
    expect(readFileSync(join(setDir(), "set.json"), "utf-8")).not.toContain(first);
    for (const id of [first, operationId]) expect(JSON.parse(readFileSync(join(setDir(), `provenance/${id}.json`), "utf-8"))).toMatchObject({ step: "splat-draft" });
  });

  it("that is a folder, or a pipe, is refused in words, and is not waited on", async () => {
    await pose();
    const at = join(setDir(), "set.json");
    rmSync(at);
    mkdirSync(at);
    await expect(run(LOCATION_SPLAT_TOOL)).rejects.toThrow(/set\.json is not the record of a set/);
    rmSync(at, { recursive: true });
    execFileSync("mkfifo", [at]);
    await expect(run(LOCATION_SPLAT_TOOL)).rejects.toThrow(/set\.json is not the record of a set/);
    expect(keys()).toHaveLength(1);
  });

  it("kept through a link in a folder that is no set's is not gone by", async () => {
    await pose();
    const away = join(filmDir(), "stash");
    cpSync(setDir(), away, { recursive: true });
    rmSync(setDir(), { recursive: true });
    symlinkSync(away, setDir());
    await expect(run(LOCATION_SPLAT_TOOL)).rejects.toThrow(/is kept through a link, in a folder that is no set's/);
    expect(keys()).toHaveLength(1);
  });
});

it("a film's set whose first job was asked for and not heard of is listed, though it has no folder yet", async () => {
  await cutOff(pose, isTask, "after", async () => {
    expect(existsSync(setDir())).toBe(false);
    const list = async (more: Params = {}) => (await tools[LOCATION_SETS_TOOL]!.execute("call", { film: "tide", ...more }, undefined, undefined, {})).content[0]!.text;
    expect(await list()).toMatch(/car_park\/sets\/a — nothing in it yet\n {3}⏳ job pose: .* whether Atlas has it was not heard/);
    expect(await list({ location: "yard" })).toContain("has no location sets");
  });
});

it("a film's note is by its step, and what is known beside it is no note", async () => {
  await pose();
  short();
  atlas({ looksUntilDone: 30 });
  await failed(run(LOCATION_SPLAT_TOOL));
  await failed(run(LOCATION_VIEWS_TOOL, VIEWS));
  expect(readdirSync(join(noted("pose"), "..")).filter((name) => /^[^.]+\.json$/.test(name))).toEqual(["splat-draft.json", "views-around.json"]);
  await expect(stop("mesh-draft")).rejects.toThrow("has no job named mesh-draft: its jobs are splat-draft, views-around");
  vi.restoreAllMocks();
});

describe("a person, at a film's sets", () => {
  /** As the gateway runs the tool for a person, and as Sergio calls it. */
  const sets = (who: "human" | "agent", cancel?: Params) => withRunContext({ origin: who, actor: who === "human" ? "human" : "pi", correlationId: "run_1" }, () =>
    tools[LOCATION_SETS_TOOL]!.execute("call", { film: "tide", ...(cancel ? { cancel: { location: "car_park", set: "a", ...cancel } } : {}) }, undefined, undefined, {})) as Promise<{ content: { text: string }[]; details: { sets: { jobs: Params[]; unread: Params[] }[] } }>;
  const jobsOf = async () => (await sets("human")).details.sets[0]!;
  const cancelled = () => fake.requests.filter(({ path }) => path.endsWith(":cancel")).length;
  /** A splat at Atlas, asked for by a call that ended with its process: its money is open. */
  const waiting = async () => {
    await pose();
    short();
    atlas({ looksUntilDone: 30 });
    await failed(run(LOCATION_SPLAT_TOOL));
    writeFileSync(join(filmDir(), JOURNAL_RELATIVE_PATH), journal().filter(({ type, data }) => !(type === "spend-settled" && (data as { cost: { micros: number } }).cost.micros === DRAFT)).map((line) => `${JSON.stringify(line)}\n`).join(""));
  };
  const last = () => journal().filter(({ type }) => type.startsWith("spend-")).at(-1)!;

  it("sees each job: its step, its price, and where it stands at Atlas as it was asked now, or why that is not known", async () => {
    await waiting();
    const before = Date.now();
    const { jobs, unread } = await jobsOf();
    expect([jobs.length, unread]).toEqual([1, []]);
    expect(jobs[0]).toMatchObject({ step: "splat-draft", askedBy: "tide", isYours: true, neverSent: false, operationId: expect.any(String), price: { usd: DRAFT / 1e6, priced: true }, provider: { state: "running", done: false, problem: null } });
    expect(Date.parse((jobs[0] as { provider: { askedAt: string } }).provider.askedAt)).toBeGreaterThanOrEqual(before);
    // What the engine keeps for itself is not said: by which name it asks.
    expect(jobs[0]).not.toHaveProperty("key");
    between.before = () => { throw new Error("no way there"); };
    expect((await jobsOf()).jobs[0]).toMatchObject({ provider: { state: null, done: null, problem: expect.stringContaining("no way there") } });
  });

  it("stops one: its price stays spent, once", async () => {
    await waiting();
    expect((await sets("human", { step: "splat-draft" })).content[0]!.text).toMatch(/🛑 Atlas stopped .*stays on the ledger of tide/);
    expect([cancelled(), spent().slice(2), (await jobsOf()).jobs]).toEqual([1, [["reserved", DRAFT], ["settled", DRAFT]], []]);
  });

  it.each([["human", "a person's"], ["agent", "the agent's"]] as const)("gives one up by their word, which is said as that and not as an end: %s", async (who, whose) => {
    await waiting();
    const { text } = (await sets(who, { step: "splat-draft", giveUp: true })).content[0]!;
    expect(text).toMatch(/is given up.*whether it ended is not known/);
    expect(text).not.toMatch(/finished|stopped/);
    expect([cancelled(), last().actor, last().data]).toEqual([0, who === "human" ? "human" : "pi", expect.objectContaining({ cost: { currency: "USD", micros: DRAFT }, detail: { closed: `given up on ${whose} word: its provider was not asked` } })]);
  });

  it("is told, of two who close one at once, that somebody is at it, and not that a call waits for it", async () => {
    await waiting();
    const real = notes.countEnded;
    let second: Promise<Error> | undefined;
    const spy = vi.spyOn(notes, "countEnded").mockImplementation(async (...asked) => { second ??= failed(sets("human", { step: "splat-draft", giveUp: true })); await second; return real(...asked); });
    try { await sets("human", { step: "splat-draft", giveUp: true }); } finally { spy.mockRestore(); }
    expect((await second!).message).toMatch(/somebody is at the job splat-draft of .* now: a call that waits for it, or another who closes it\. Nothing was changed: look again/);
    expect(spent().slice(2)).toEqual([["reserved", DRAFT], ["settled", DRAFT]]);
  });

  it("is asked which job, when none is named", async () => {
    await waiting();
    await expect(sets("human", { giveUp: true })).rejects.toThrow(/which job .*`step`/);
  });

  describe("lets a set go whose job cannot be read", () => {
    const UNREADABLE: [string, (at: string) => void][] = [
      ["cut short", (at) => writeFileSync(at, "{")],
      ["of another version", (at) => writeFileSync(at, JSON.stringify({ version: 2, step: "splat-draft", over: null }))],
      ["a folder", (at) => { rmSync(at); mkdirSync(join(at, "x"), { recursive: true }); }],
      ["a pipe", (at) => { rmSync(at); execFileSync("mkfifo", [at]); }],
      ["a link", (at) => { renameSync(at, join(filmDir(), "away.json")); symlinkSync(join(filmDir(), "away.json"), at); }],
    ];
    const history = () => ({ root, unit: { channel: "tide", series: "_", episode: "_" }, origin: "human" as const });
    const move = () => moveFile(history(), { from: "locations/car_park/sets/a", to: "locations/car_park/sets/b" });

    it.each(UNREADABLE)("%s: why is said, no money is given back, and its folder can be moved", async (_name, spoil) => {
      await waiting();
      spoil(noted("splat-draft"));
      expect((await jobsOf()).unread).toEqual([{ step: "splat-draft", why: expect.stringMatching(/\S/) }]);
      expect(await move()).toMatchObject({ outcome: "set-job" });
      const { text } = (await sets("human", { free: true })).content[0]!;
      expect(text).toMatch(/is let go on a person's word, and Atlas was not asked: .*stays counted on the ledger of whoever asked for it/s);
      expect([cancelled(), spent().slice(2)]).toEqual([0, [["reserved", DRAFT]]]);
      expect(await move()).toMatchObject({ outcome: "moved" });
    });

    it("and asked for again, the step has the job that was running, by its name: no second one is made", async () => {
      await waiting();
      writeFileSync(noted("splat-draft"), "{");
      await sets("human", { free: true });
      account();
      await run(LOCATION_SPLAT_TOOL);
      expect([new Set(keys()).size, fake.submitted("posedImages2Splats").length]).toEqual([1, 1]);
      expect(spent().slice(2).filter(([type]) => type === "released").length).toBeLessThanOrEqual(1);
      expect(spent().slice(2).filter(([type]) => type === "reserved")).toHaveLength(2);
    });

    it("but not the agent, which is told why; nor anyone a job that can be read", async () => {
      await waiting();
      await expect(sets("human", { free: true })).rejects.toThrow(/can be read, so nothing is let go: stop its job/);
      writeFileSync(noted("splat-draft"), "{");
      await expect(sets("agent", { free: true })).rejects.toThrow(/only a person lets it go: whether one runs at Atlas is not known/);
      expect(readFileSync(noted("splat-draft"), "utf-8")).toBe("{");
    });

    it("and nothing more when what is known beside the note is all that cannot be read: its job is there still, and is collected once", async () => {
      await waiting();
      const known = join(filmDir(), ".place-jobs/car_park/a/splat-draft.record.json");
      writeFileSync(known, "{");
      await expect(sets("human", { step: "splat-draft", giveUp: true })).rejects.toThrow(/free: true/);
      expect((await sets("human", { step: "splat-draft", free: true })).content[0]!.text).toMatch(/Its job splat-draft is noted still/);
      expect([existsSync(noted("splat-draft")), existsSync(known), spent().slice(2)]).toEqual([true, false, [["reserved", DRAFT]]]);
      account();
      await run(LOCATION_SPLAT_TOOL);
      expect([fake.submitted("posedImages2Splats").length, spent().slice(2)]).toEqual([1, [["reserved", DRAFT], ["settled", DRAFT]]]);
    });

    it.each(["EIO", "EACCES", "EMFILE"])("but not when it is the disk that fails for a moment (%s): it is asked again, and nothing is changed", async (code) => {
      await waiting();
      const was = readFileSync(noted("splat-draft"), "utf-8");
      const real = guards.readCheckedFile;
      const spy = vi.spyOn(guards, "readCheckedFile").mockImplementation(async (root, file, options) => {
        if (file.endsWith("splat-draft.json")) throw Object.assign(new Error(`${code}: read`), { code, errno: -5, syscall: "read" });
        return real(root, file, options);
      });
      try {
        await expect(sets("human", { free: true })).rejects.toThrow(/could not be read now.*Nothing was changed.*try again/s);
        expect((await jobsOf()).unread).toMatchObject([{ step: "splat-draft", why: expect.stringMatching(/could not be read now/) }]);
      } finally { spy.mockRestore(); }
      expect([readFileSync(noted("splat-draft"), "utf-8"), spent().slice(2)]).toEqual([was, [["reserved", DRAFT]]]);
    });

    it("nor then the note the set has in itself from before", async () => {
      await pose();
      const old = join(setDir(), "jobs/splat-draft.json");
      mkdirSync(join(old, ".."));
      writeFileSync(old, "{");
      const real = guards.readCheckedFile;
      const spy = vi.spyOn(guards, "readCheckedFile").mockImplementation(async (root, file, options) => {
        if (file.endsWith("jobs/splat-draft.json")) throw Object.assign(new Error("EIO: read"), { code: "EIO", errno: -5, syscall: "read" });
        return real(root, file, options);
      });
      try { await expect(sets("human", { free: true })).rejects.toThrow(/could not be read now.*try again/s); } finally { spy.mockRestore(); }
      expect(readFileSync(old, "utf-8")).toBe("{");
    });

    it("but not a note that was put there meanwhile: what is let go is looked at once more with the set held", async () => {
      await waiting();
      const was = readFileSync(noted("splat-draft"), "utf-8");
      writeFileSync(noted("splat-draft"), "{");
      const real = notes.unreadOf;
      const spy = vi.spyOn(notes, "unreadOf").mockImplementation(async (...asked) => { const unread = await real(...asked); if (unread) writeFileSync(noted("splat-draft"), was); return unread; });
      try { await expect(sets("human", { free: true })).rejects.toThrow(/can be read, so nothing is let go/); } finally { spy.mockRestore(); }
      expect(readFileSync(noted("splat-draft"), "utf-8")).toBe(was);
    });

    it("once: asked again, there is no job to let go", async () => {
      await waiting();
      writeFileSync(noted("splat-draft"), "{");
      await sets("human", { free: true });
      await expect(sets("human", { free: true })).rejects.toThrow(/no job is noted of locations\/car_park\/sets\/a, so there is nothing to let go/);
    });

    it("when it is the note the set has in itself from before", async () => {
      await pose();
      mkdirSync(join(setDir(), "jobs"));
      writeFileSync(join(setDir(), "jobs/splat-draft.json"), "{");
      await expect(run(LOCATION_SPLAT_TOOL)).rejects.toThrow(/free: true/);
      await sets("human", { free: true });
      await run(LOCATION_SPLAT_TOOL);
      expect(spent().slice(2)).toEqual([["reserved", DRAFT], ["settled", DRAFT]]);
    });
  });

  it.each<[string, (at: string) => void]>([
    ["cut short", (at) => writeFileSync(at, "{")],
    ["a pipe", (at) => { rmSync(at); execFileSync("mkfifo", [at]); }],
    ["a folder", (at) => { rmSync(at); mkdirSync(at); }],
  ])("is told what was done, and that the licence cannot be read, when that is %s", async (_name, spoil) => {
    await waiting();
    spoil(join(setDir(), "licence.json"));
    const { text } = (await sets("human", { step: "splat-draft", giveUp: true })).content[0]!;
    expect(text).toMatch(/is given up on a person's word.*licence: licence\.json cannot be read/s);
    expect(spent().slice(2)).toEqual([["reserved", DRAFT], ["settled", DRAFT]]);
  });

  it("is told what was done when the sets cannot be listed after it", async () => {
    await waiting();
    const spy = vi.spyOn(notes, "stepsNoted").mockImplementation(() => { throw new Error("no list"); });
    try { expect((await sets("human", { step: "splat-draft", giveUp: true })).content[0]!.text).toMatch(/is given up on a person's word.*could not be listed.*no list/s); } finally { spy.mockRestore(); }
  });

  it("is told that nothing was changed when Atlas does not answer, and what they can do", async () => {
    await waiting();
    between.before = (path) => { if (path.endsWith(":cancel")) throw new Error("fetch failed"); };
    await expect(sets("human", { step: "splat-draft" })).rejects.toThrow(/fetch failed.*Nothing was changed here.*ask again, or give it up/s);
    expect([existsSync(noted("splat-draft")), spent().slice(2)]).toEqual([true, [["reserved", DRAFT]]]);
  });
});
