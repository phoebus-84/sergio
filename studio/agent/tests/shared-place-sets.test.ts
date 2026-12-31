// ---------------------------------------------------------------------------
// The 3D sets of a channel's and a series' places (ADR-0137)
// ---------------------------------------------------------------------------
// The real tools against FakeAtlas, as location-tools.test.ts holds a film's:
// nothing leaves the machine and nothing is spent. What is fixed here is what
// several episodes share: whose the set is, who pays, and that there is one job
// at a time for it, begun once and paid once whatever stops a call.
//
// A process that ends is told by the library as it was at that moment: copied
// then, and gone on with from the copy, while the call that was cut off never
// hears an answer.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AtlasClient, FAKE_API_ROOT, FakeAtlas, NoopSleeper, estimate, type FakeAtlasOptions } from "@av/worldlabs-atlas";
import { toMicros } from "@studio/contracts/src/budget.mjs";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { putFile } from "@studio/contracts/src/guarded-write.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { openOperatorTools, prepareParams } from "../mcp/operator-tools.js";
import { ATLAS_SETTINGS_RELATIVE, LOCATION_MESH_TOOL, LOCATION_SETS_TOOL, LOCATION_SET_TOOL, LOCATION_SPLAT_TOOL, LOCATION_VIEWS_TOOL, registerLocationTools, setMesh } from "../src/location-tools.js";

type Params = Record<string, unknown>;
interface Tool { name: string; execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }> }

const ONE = { channel: "jokes", series: "sketches", episode: "one" };
const TWO = { ...ONE, episode: "two" };
const OTHER = { channel: "jokes", series: "news", episode: "one" };
const WHERE = { location: "kitchen", set: "a" };
const PICTURES = ["photos/a.png", "photos/b.png", "photos/c.png"];
const CREDITS = { images2PosedRGBD: 100, splats2Mesh: 1000, "atlasGenerate.perView": 50 };
const WORKER = fileURLToPath(new URL("./shared-place-sets.worker.ts", import.meta.url));
const NOTE = ".place-jobs/kitchen/a.json";

/** A PNG's first 24 bytes, saying 1280 × 720, and then anything. */
function png(label: string): Buffer {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
  head.writeUInt32BE(13, 8);
  head.write("IHDR", 12);
  head.writeUInt32BE(1280, 16);
  head.writeUInt32BE(720, 20);
  return Buffer.concat([head, Buffer.from(label)]);
}

let root: string;
let fake: FakeAtlas;
let tools: Record<string, Tool>;
/** Asked of every request, before Atlas hears it and after it answered: what stands between the two. */
let between: { before?: (path: string) => Promise<void> | void; after?: (path: string) => Promise<void> | void };
let bin: string[];
const previous = process.env.AVG_LIBRARY_ROOT;

const episodeDir = ({ channel, series, episode }: typeof ONE, at = root) => join(at, channel, "series", series, "episodes", episode);
const seriesDir = () => join(root, "jokes", "series", "sketches");
const channelDir = () => join(root, "jokes");

/** The tools of a process, on the library at `at`. */
function open(at = root): void {
  root = at;
  process.env.AVG_LIBRARY_ROOT = at;
  const registered: Tool[] = [];
  registerLocationTools({ registerTool: (tool: Tool) => registered.push(tool) } as never, {
    client: ({ onEvent }) => new AtlasClient({
      config: { apiKey: "wl_live_test_key", baseUrl: FAKE_API_ROOT, maxRetries: 0 },
      transport: {
        request: async (request, signal) => {
          const path = new URL(request.url).pathname;
          await between.before?.(path);
          const answer = await fake.transport.request(request, signal);
          await between.after?.(path);
          return answer;
        },
      },
      fetchBytes: fake.fetchBytes, sleeper: new NoopSleeper(), random: () => 0.5, ...(onEvent ? { onEvent } : {}),
    }),
  });
  tools = Object.fromEntries(registered.map((tool) => [tool.name, tool]));
}
const atlas = (options: FakeAtlasOptions = {}) => { fake = new FakeAtlas(options); open(); };

function place(level: string, id = "kitchen"): void {
  const dir = join(root, level, "locations", id);
  mkdirSync(join(dir, "photos"), { recursive: true });
  writeFileSync(join(dir, "location.yaml"), `apiVersion: studio.sergio.dev/v1alpha1\nkind: Place\nid: ${id}\nname: The ${id}\n`);
  for (const name of ["a", "b", "c"]) writeFileSync(join(dir, "photos", `${name}.png`), png(`${level} ${name}`));
}
const budget = (unit: typeof ONE, limitUsd: number) => writeFileSync(join(episodeDir(unit), "settings.yaml"), `budget:\n  currency: USD\n  limitMicros: ${toMicros(limitUsd)}\n`);
const account = (value: Params = { plan: "paid", credits: CREDITS }) => {
  mkdirSync(join(root, ".render"), { recursive: true });
  writeFileSync(join(root, ATLAS_SETTINGS_RELATIVE), JSON.stringify(value));
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "shared-sets-"));
  bin = [root];
  between = {};
  for (const unit of [ONE, TWO, OTHER]) {
    mkdirSync(join(episodeDir(unit), "journal"), { recursive: true });
    writeFileSync(join(episodeDir(unit), "episode.json"), JSON.stringify({ title: unit.episode }));
  }
  mkdirSync(join(root, "garden", "series", "beds", "episodes", "one"), { recursive: true });
  const { PLACE_API_VERSION } = await import("@studio/contracts/src/place.mjs");
  place("jokes");
  writeFileSync(join(root, "jokes/locations/kitchen/location.yaml"), `apiVersion: ${PLACE_API_VERSION}\nkind: Place\nid: kitchen\nname: The kitchen\n`);
  account();
  atlas();
});
afterEach(() => {
  for (const dir of bin) rmSync(dir, { recursive: true, force: true });
  if (previous === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = previous;
});
/** A place of the series' own, of the same id as the channel's. */
const ofTheSeries = () => {
  const text = readFileSync(join(root, "jokes/locations/kitchen/location.yaml"), "utf-8");
  place("jokes/series/sketches");
  writeFileSync(join(seriesDir(), "locations/kitchen/location.yaml"), text);
};

const run = (tool: string, unit: Params, params: Params = {}, signal?: AbortSignal, onUpdate?: (u: unknown) => void) => tools[tool]!.execute("call", { ...unit, ...WHERE, ...params }, signal, onUpdate, {});
const pose = (unit: Params = ONE, params: Params = {}) => run(LOCATION_SET_TOOL, unit, { pictures: PICTURES, ...params });
const sets = async (params: Params) => (await tools[LOCATION_SETS_TOOL]!.execute("call", params, undefined, undefined, {})).content[0]!.text;
const failed = (call: Promise<unknown>): Promise<Error> => call.then(() => { throw new Error("it did not fail"); }, (e) => e as Error);
const lines = (dir: string) => (existsSync(join(dir, JOURNAL_RELATIVE_PATH)) ? parseJournal(readFileSync(join(dir, JOURNAL_RELATIVE_PATH), "utf-8")) : []);
const spent = (unit: typeof ONE) => lines(episodeDir(unit)).filter(({ type }) => type.startsWith("spend-")).map(({ type, data }) => [type.slice(6), (data as { cost?: { micros: number }; estimate?: { micros: number } }).cost?.micros ?? (data as { estimate?: { micros: number } }).estimate?.micros]);
const record = (dir = channelDir()) => JSON.parse(readFileSync(join(dir, "locations/kitchen/sets/a/set.json"), "utf-8"));
const note = (dir = channelDir()) => join(dir, NOTE);
const keys = () => fake.requests.filter(({ path }) => path.includes("/tasks:")).map(({ headers }) => headers["idempotency-key"]);
const POSE = toMicros(estimate("images2PosedRGBD", {}, CREDITS).usd);
const DRAFT = toMicros(estimate("posedImages2Splats", { refine: false }, CREDITS).usd);
const isTask = (path: string) => path.includes("/tasks:");

describe("a set of a place that several episodes share", () => {
  it("is made in the place's own folder, of the channel, by every step a film's is; the episode that asks pays, and nothing is copied into it", async () => {
    budget(ONE, 5);
    const posed = await pose();
    expect(posed.content[0]!.text).toContain("it is of jokes, there for every episode that goes back to the place; jokes/sketches/one asked for it and paid");
    expect(record()).toMatchObject({ of: { channel: "jokes" }, askedBy: ONE, location: "kitchen", set: "a", posed: { askedBy: ONE, frames: 3 }, pictures: [{ file: "locations/kitchen/photos/a.png" }, {}, {}] });
    expect(record()).not.toHaveProperty("film");
    // Another episode goes on with it, and pays its own step.
    await run(LOCATION_SPLAT_TOOL, TWO);
    const meshed = await run(LOCATION_MESH_TOOL, OTHER);
    expect(meshed.content[0]!.text).toContain('pva_stage_shot { channel: "jokes", series: "news", episode: "one", locationSet: { location: "kitchen", set: "a", mesh: "draft" }');
    await run(LOCATION_VIEWS_TOOL, ONE, { viewsId: "around", path: "orbit", count: 2 });
    expect(record()).toMatchObject({ askedBy: ONE, splats: { draft: { askedBy: TWO } }, meshes: { draft: { askedBy: OTHER } }, views: { around: { askedBy: ONE } } });
    expect([spent(ONE), spent(TWO), spent(OTHER)]).toEqual([
      [["reserved", POSE], ["settled", POSE], ["reserved", toMicros(0.1)], ["settled", toMicros(0.1)]], [["reserved", DRAFT], ["settled", DRAFT]], [["reserved", toMicros(1)], ["settled", toMicros(1)]],
    ]);
    const { operationId } = record().posed;
    expect(JSON.parse(readFileSync(join(channelDir(), `locations/kitchen/sets/a/provenance/${operationId}.json`), "utf-8"))).toMatchObject({ of: { channel: "jokes" }, askedBy: ONE, step: "pose" });
    for (const unit of [ONE, TWO, OTHER]) expect(existsSync(join(episodeDir(unit), "locations"))).toBe(false);
    // The files are lines of the channel's history, and the spend is none of it.
    expect(lines(channelDir()).some(({ type }) => type.startsWith("spend-"))).toBe(false);
    expect(lines(channelDir()).length).toBeGreaterThan(0);
    expect(existsSync(join(channelDir(), ".place-jobs"))).toBe(false);
    expect(await setMesh(root, TWO, WHERE)).toEqual({ file: join(channelDir(), "locations/kitchen/sets/a/draft.glb"), shown: "locations/kitchen/sets/a/draft.glb", of: "jokes" });
    const listed = await sets({ channel: "jokes", series: "news" });
    expect(listed).toContain("locations/kitchen/sets/a of jokes — 3 pictures at 1280×720; 3 posed frames");
    expect(listed).toContain("begun for jokes/sketches/one");
  });

  it("is of the place that is meant: the series' own before its channel's of the same id, and each has its sets", async () => {
    ofTheSeries();
    await pose(ONE);
    await pose(OTHER);
    expect(record(seriesDir())).toMatchObject({ of: { channel: "jokes", series: "sketches" }, askedBy: ONE });
    expect(record(channelDir())).toMatchObject({ of: { channel: "jokes" }, askedBy: OTHER });
    expect(record(seriesDir()).pictures[0].sha256).not.toBe(record(channelDir()).pictures[0].sha256);
    expect(new Set(keys()).size).toBe(2);
    // One that a person has to mend is not passed over: what is paid for would go in another place.
    writeFileSync(join(seriesDir(), "locations/kitchen/location.yaml"), "name: [");
    const events = fake.requests.length;
    await expect(run(LOCATION_SPLAT_TOOL, ONE)).rejects.toThrow(/jokes\/sketches has a place "kitchen" of its own that cannot be used .*: mend it/s);
    expect([fake.requests.length, spent(ONE).length]).toEqual([events, 2]);
  });

  it("is one job and one payment when two episodes ask at once, and the second is told", async () => {
    let second: Promise<Error> | undefined;
    // While the first is at Atlas's door, the other episode asks for the same.
    between.before = async (path) => { if (isTask(path) && !second) { second = failed(pose(TWO)); await second; } };
    const [first] = await Promise.all([pose(ONE)]);
    expect(first.content[0]!.text).toContain("✅");
    expect((await second!).message).toMatch(/another call is at work on the set a of kitchen now, for the episode jokes\/sketches\/one, which pays .*Nothing was submitted or reserved/);
    expect([keys().length, spent(ONE), spent(TWO)]).toEqual([1, [["reserved", POSE], ["settled", POSE]], []]);
    // Asked again once it is there: there is nothing to pay for.
    await expect(pose(TWO)).rejects.toThrow("already has its posed frames");
    expect(spent(TWO)).toEqual([]);
  });

  it.each([["one while the other's request is at Atlas, and is told whose it is", true], ["in the same instant, and one is told", false]])("is one job and one reservation for two processes of the machine that ask %s", async (_when, after) => {
    // The Atlas of both. The first request for a job is answered only once the other process has ended.
    let reached!: () => void;
    let letGo!: () => void;
    const atTheDoor = new Promise<void>((resolve) => { reached = resolve; });
    const otherEnded = new Promise<void>((resolve) => { letGo = resolve; });
    const server = createServer((request, response) => void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const { url, request: asked, text, bytes } = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
      if (url) return void response.end(JSON.stringify({ bytes: Buffer.from(await fake.fetchBytes(url)).toString("base64") }));
      if (isTask(asked.url)) { reached(); await otherEnded; }
      response.end(JSON.stringify(await fake.transport.request({ ...asked, ...(text !== undefined ? { body: text } : bytes !== undefined ? { body: new Uint8Array(Buffer.from(bytes, "base64")) } : {}) })));
    })().catch((error: unknown) => { response.statusCode = 500; response.end(String(error)); }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const asks = (unit: typeof ONE) => promisify(execFile)(process.execPath, ["--import", "tsx", WORKER, root, address, LOCATION_SET_TOOL, JSON.stringify({ ...unit, ...WHERE, pictures: PICTURES })])
      .then(({ stdout }) => ({ unit, ...JSON.parse(stdout) as { made: boolean; text: string } }));
    try {
      const first = asks(ONE);
      if (after) await Promise.race([atTheDoor, first]);
      const both = [first, asks(TWO)];
      // One of them is refused while the other's request is held; whichever ends first lets the other go.
      const refused = await Promise.race(both);
      letGo();
      const made = (await Promise.all(both)).find(({ unit }) => unit !== refused.unit)!;
      expect([refused.made, made.made], `${refused.text}\n${made.text}`).toEqual([false, true]);
      expect(refused.text).toMatch(/another call is at work on the set a of kitchen now.*Nothing was submitted or reserved/);
      if (after) expect([refused.unit, refused.text]).toEqual([TWO, expect.stringContaining("for the episode jokes/sketches/one, which pays (pose, begun ")]);
      expect([keys().length, fake.submitted("images2PosedRGBD").length, spent(made.unit), spent(refused.unit)]).toEqual([1, 1, [["reserved", POSE], ["settled", POSE]], []]);
      expect([record().askedBy, existsSync(note())]).toEqual([made.unit, false]);
    } finally {
      letGo();
      await new Promise((resolve) => server.close(resolve));
    }
  }, 60_000);

  it("keeps a job that is under way for the episode that began it: another is told whose it is, and no other step begins", async () => {
    await pose();
    account({ plan: "paid", credits: CREDITS, maxWaitMinutes: 1 });
    atlas({ looksUntilDone: 8 });
    const failure = await failed(run(LOCATION_SPLAT_TOOL, ONE));
    expect(failure.message).toMatch(/did not finish within 60s.*The job of locations\/kitchen\/sets\/a of jokes is noted: call this tool again with the same arguments, for jokes\/sketches\/one/s);
    expect(JSON.parse(readFileSync(note(), "utf-8"))).toMatchObject({ step: "splat-draft", by: ONE, operationId: fake.submitted("posedImages2Splats")[0]!.id });
    for (const unit of [TWO, OTHER]) await expect(run(LOCATION_SPLAT_TOOL, unit)).rejects.toThrow(/has a job under way \(splat-draft, .*\) that the episode jokes\/sketches\/one asked for, and pays: .*Nothing was submitted or reserved for jokes/);
    await expect(run(LOCATION_VIEWS_TOOL, ONE, { viewsId: "around", path: "orbit", count: 2 })).rejects.toThrow(/has a job under way \(splat-draft, .*\), and it was asked for something else: a set has one at a time/);
    expect(await sets({ channel: "jokes" })).toMatch(/⏳ job splat-draft: Atlas operation \S+, submitted \S+ for jokes\/sketches\/one/);
    const before = spent(ONE);
    expect((await run(LOCATION_SPLAT_TOOL, ONE)).content[0]!.text).toContain("(a job taken up again)");
    expect([spent(ONE), spent(TWO), keys().length, existsSync(note())]).toEqual([before, [], 1, false]);
  });

  it("is collected from the channel's place by the episode that asked there, though its series was given a place of the same id meanwhile", async () => {
    await pose();
    account({ plan: "paid", credits: CREDITS, maxWaitMinutes: 1 });
    atlas({ looksUntilDone: 8 });
    await failed(run(LOCATION_SPLAT_TOOL, ONE));
    ofTheSeries();
    await run(LOCATION_SPLAT_TOOL, ONE);
    expect(record().splats.draft.askedBy).toEqual(ONE);
    expect(keys()).toHaveLength(1);
    // Collected, the id means the series' own again.
    await expect(run(LOCATION_MESH_TOOL, ONE)).rejects.toThrow("has no posed frames yet");
  });
});

/** The library as a process that ends now leaves it, without the locks that end with it; the call that was cut off never hears more. */
function endsAt(when: (path: string) => boolean, moment: "before" | "after"): { left: Promise<string>; let: () => void } {
  let leave!: (at: string) => void;
  let release!: () => void;
  const left = new Promise<string>((resolve) => { leave = resolve; });
  const hold = new Promise<void>((resolve) => { release = resolve; });
  let done = false;
  between[moment] = async (path) => {
    if (done || !when(path)) return;
    done = true;
    const at = mkdtempSync(join(tmpdir(), "shared-sets-left-"));
    bin.push(at);
    cpSync(root, at, { recursive: true, filter: (from) => !/[\\/]\.(locks|making)$/.test(from) });
    leave(at);
    await hold;
  };
  return { left, let: release };
}

describe("a call that is cut off", () => {
  const MOMENTS: [string, (path: string) => boolean, "before" | "after", string | null][] = [
    ["before Atlas heard the request", isTask, "before", null],
    ["when Atlas had the job and its answer was not heard", isTask, "after", null],
    ["while it waited for the job", (path) => /\/operations\//.test(path), "before", "taken"],
  ];
  it.each(MOMENTS)("%s is gone on with by the same episode: one job, one payment", async (_name, when, moment, operation) => {
    budget(ONE, POSE / 1e6);
    const cut = endsAt(when, moment);
    const lost = pose(ONE).catch(() => undefined);
    const at = await cut.left;
    const first = root;
    open(at);
    expect(spent(ONE)).toEqual([["reserved", POSE]]);
    const noted = JSON.parse(readFileSync(note(), "utf-8"));
    expect([noted.by, noted.operationId === null]).toEqual([ONE, operation === null]);
    await expect(pose(TWO)).rejects.toThrow("that the episode jokes/sketches/one asked for");

    const updates: string[] = [];
    await run(LOCATION_SET_TOOL, ONE, { pictures: PICTURES }, undefined, (u) => updates.push((u as { content: { text: string }[] }).content[0]!.text));
    expect(updates[0]).toContain(operation === null ? "Asking Atlas again, under the same name" : "Taking up Atlas operation");
    expect(fake.submitted("images2PosedRGBD")).toHaveLength(1);
    expect(new Set(keys()).size).toBe(1);
    expect(spent(ONE)).toEqual([["reserved", POSE], ["settled", POSE]]);
    expect(record()).toMatchObject({ askedBy: ONE, posed: { operationId: fake.submitted("images2PosedRGBD")[0]!.id } });
    expect(existsSync(note())).toBe(false);
    // The one that was cut off is let go, on its own library.
    process.env.AVG_LIBRARY_ROOT = first;
    cut.let();
    await lost;
  });

  it("with its files kept and its note left leaves nothing to do twice, for any episode", async () => {
    const cut = endsAt((path) => /\/operations\//.test(path), "before");
    const going = pose(ONE);
    await cut.left;
    const noted = readFileSync(note(), "utf-8");
    cut.let();
    await going;
    mkdirSync(join(channelDir(), ".place-jobs/kitchen"), { recursive: true });
    writeFileSync(note(), noted);
    await run(LOCATION_SPLAT_TOOL, TWO);
    expect([spent(ONE).length, spent(TWO).length, keys().length, existsSync(note())]).toEqual([2, 2, 2, false]);
  });

  it("by its caller leaves the job running, and the next call collects it", async () => {
    atlas({ looksUntilDone: 50 });
    const controller = new AbortController();
    await failed(run(LOCATION_SET_TOOL, ONE, { pictures: PICTURES }, controller.signal, (u) => { if ((u as { content: { text: string }[] }).content[0]!.text.startsWith("Atlas operation")) controller.abort(); }));
    expect(fake.requests.some(({ path }) => path.endsWith(":cancel"))).toBe(false);
    await pose(ONE);
    expect([keys().length, spent(ONE).length]).toEqual([1, 2]);
  });

  it("before anything was sent costs nothing, and leaves no note", async () => {
    const controller = new AbortController();
    const failure = await failed(run(LOCATION_SET_TOOL, ONE, { pictures: PICTURES }, controller.signal, (u) => { if ((u as { content: { text: string }[] }).content[0]!.text.startsWith("Submitting")) queueMicrotask(() => controller.abort()); }));
    expect(failure.message).toBe("interrupted before anything was sent to Atlas: nothing was submitted or spent");
    expect([keys(), spent(ONE).map(([type]) => type), existsSync(join(channelDir(), ".place-jobs"))]).toEqual([[], ["reserved", "released"], false]);
  });

  it("whose episode was taken away is anyone's to go on with: collected for nothing, or paid once by who goes on", async () => {
    for (const [when, moment, pays] of [[(path: string) => /\/operations\//.test(path), "before", false], [isTask, "after", true]] as const) {
      const first = root;
      atlas();
      const cut = endsAt(when, moment);
      const lost = pose(ONE).catch(() => undefined);
      open(await cut.left);
      renameSync(episodeDir(ONE), join(root, "away"));
      await pose(TWO);
      expect([fake.submitted("images2PosedRGBD").length, new Set(keys()).size, spent(TWO).length]).toEqual([1, 1, pays ? 2 : 0]);
      open(first);
      between = {};
      cut.let();
      await lost;
      rmSync(join(first, "jokes/locations/kitchen/sets"), { recursive: true, force: true });
    }
  });

  it("is not gone on with by another request than the one that was sent", async () => {
    const cut = endsAt(isTask, "after");
    const lost = pose(ONE).catch(() => undefined);
    const first = root;
    open(await cut.left);
    writeFileSync(join(channelDir(), ".place-jobs/kitchen/a.request.json"), "{}");
    await expect(pose(ONE)).rejects.toThrow(/is not there as it was sent, so it cannot be sent again/);
    expect([keys().length, spent(ONE)]).toEqual([1, [["reserved", POSE]]]);
    process.env.AVG_LIBRARY_ROOT = first;
    cut.let();
    await lost;
  });

  it("long ago, and never heard of, is not asked for again under a name Atlas may have forgotten", async () => {
    const cut = endsAt(isTask, "after");
    const lost = pose(ONE).catch(() => undefined);
    const first = root;
    open(await cut.left);
    const old = { ...JSON.parse(readFileSync(note(), "utf-8")), startedAt: "2026-01-01T00:00:00.000Z" };
    writeFileSync(note(), JSON.stringify(old));
    await expect(pose(ONE)).rejects.toThrow(/was never heard, and it is too long ago to ask again under the same name/);
    expect(keys()).toHaveLength(1);
    await expect(sets({ ...ONE, cancel: { ...WHERE, step: "pose" } })).rejects.toThrow(/was not heard, so there is nothing to stop yet/);
    expect(await sets({ ...ONE, cancel: { ...WHERE, step: "pose", giveUp: true } })).toContain("is given up, and Atlas was not asked. Its price stays on the ledger of jokes/sketches/one");
    expect([spent(ONE), existsSync(note())]).toEqual([[["reserved", POSE], ["settled", POSE]], false]);
    process.env.AVG_LIBRARY_ROOT = first;
    cut.let();
    await lost;
  });
});

describe("a person's run, by the tools the gateway starts", () => {
  it("makes a set for the episode of its address, on that one's ledger as a person's; stopped in the middle, the next run collects it and pays nothing more", async () => {
    fake = new FakeAtlas({ looksUntilDone: 1 });
    vi.stubGlobal("fetch", fake.fetch);
    const start = () => openOperatorTools({ cwd: root, environment: { AVG_LIBRARY_ROOT: root, WLT_API_KEY: "a-key-for-tests", WLT_API_BASE_URL: FAKE_API_ROOT } });
    let runs = await start();
    try {
      const go = async (tool: string, signal: AbortSignal, params: Params, correlationId: string) => {
        const prepared = prepareParams(runs.get(tool)!, { ...ONE, film: false }, { ...WHERE, ...params });
        if (!prepared.ok) throw new Error(JSON.stringify(prepared.problems));
        return runs.run(tool, prepared.params, { signal, context: { origin: "human", actor: "human", correlationId }, onUpdate: () => undefined });
      };
      // The gateway stops as soon as Atlas has the job.
      const stop = new AbortController();
      vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
        const answer = await (fake.fetch as (input: unknown, init?: RequestInit) => Promise<Response>)(input, init);
        if (isTask(String(input))) stop.abort();
        return answer;
      });
      expect(await go(LOCATION_SET_TOOL, stop.signal, { pictures: PICTURES }, "run_1")).toMatchObject({ isError: true, stopped: true });
      expect([spent(ONE).length, JSON.parse(readFileSync(note(), "utf-8")).by]).toEqual([2, ONE]);
      await runs.close();
      runs = await start();
      const collected = await go(LOCATION_SET_TOOL, new AbortController().signal, { pictures: PICTURES }, "run_2");
      expect(collected.isError, JSON.stringify(collected.content)).toBe(false);
      expect([fake.submitted("images2PosedRGBD").length, spent(ONE)]).toEqual([1, [["reserved", POSE], ["settled", POSE]]]);
      expect(lines(episodeDir(ONE)).filter(({ type }) => type.startsWith("spend-")).map(({ actor }) => actor)).toEqual(["human", "human"]);
      expect(record()).toMatchObject({ of: { channel: "jokes" }, askedBy: ONE, posed: { frames: 3 } });
      // The files are lines of the channel's history, of that run and that person.
      expect(new Set(lines(channelDir()).filter(({ data }) => JSON.stringify(data).includes("posed.json")).map(({ actor, correlationId }) => `${actor} ${correlationId}`))).toEqual(new Set(["human run_2"]));
    } finally {
      await runs.close();
      vi.unstubAllGlobals();
    }
  }, 60_000);
});

describe("the money of a shared set", () => {
  /** What an episode has said of its budget, what the operator has of the prices, and what a step then does. */
  const TABLE: [string, { limit?: number | "unreadable"; credits?: Params; settings?: string }, "paid" | "unpriced" | RegExp][] = [
    ["no budget, a known price", {}, "paid"],
    ["no budget, no price known", { credits: {} }, "unpriced"],
    ["a budget with room", { limit: 1 }, "paid"],
    ["a budget without room", { limit: 0.01 }, /would take the episode past its/],
    ["a budget, and no price known", { limit: 1, credits: {} }, /No price is known for .*Atlas publishes no price for images2PosedRGBD/s],
    ["a budget that cannot be read", { limit: "unreadable" }, /settings\.yaml/],
    ["prices that cannot be read", { settings: "{ not json" }, /nothing was submitted or reserved/],
  ];
  it.each(TABLE)("%s", async (_name, { limit, credits, settings }, then) => {
    if (limit === "unreadable") writeFileSync(join(episodeDir(ONE), "settings.yaml"), "budget: [");
    else if (limit !== undefined) budget(ONE, limit);
    if (credits) account({ plan: "paid", credits });
    if (settings !== undefined) writeFileSync(join(root, ATLAS_SETTINGS_RELATIVE), settings);
    if (then instanceof RegExp) {
      expect((await failed(pose())).message).toMatch(then);
      expect([fake.requests.length, spent(ONE), existsSync(join(channelDir(), ".place-jobs")), existsSync(join(channelDir(), "locations/kitchen/sets"))]).toEqual([0, [], false, false]);
      return;
    }
    await pose();
    expect(spent(ONE)).toEqual(then === "paid" ? [["reserved", POSE], ["settled", POSE]] : [["reserved", 0], ["settled", 0]]);
    expect(lines(episodeDir(ONE)).find(({ type }) => type === "spend-reserved")!.data.priced).toBe(then === "paid" ? undefined : false);
    expect(record().posed.costUsd).toBe(then === "paid" ? POSE / 1e6 : null);
  });

  it("is given back for what Atlas turned away or a splat that failed there, with no note left; and stays for what may have run", async () => {
    atlas({ refusing: { images2PosedRGBD: 402 } });
    await expect(pose()).rejects.toThrow("out of credits");
    expect([spent(ONE).map(([type]) => type), existsSync(note())]).toEqual([["reserved", "released"], false]);
    atlas();
    await pose();
    atlas({ failing: { posedImages2Splats: { reason: "BAD_FRAMES", message: "no" } } });
    await failed(run(LOCATION_SPLAT_TOOL, TWO));
    expect([spent(TWO).map(([type]) => type), existsSync(note())]).toEqual([["reserved", "released"], false]);
    // An answer lost on the way: it may be running.
    atlas();
    fake.interruptions.push({ status: 503, afterAccepting: true });
    const failure = await failed(run(LOCATION_SPLAT_TOOL, TWO));
    expect(failure.message).toContain("is noted");
    expect(spent(TWO).at(-1)).toEqual(["settled", DRAFT]);
    const before = spent(TWO).length;
    await run(LOCATION_SPLAT_TOOL, TWO);
    expect([fake.submitted("posedImages2Splats").length, spent(TWO).length]).toEqual([1, before]);
  });

  it("is on the ledger of who asked when a job is stopped, by that episode alone; one that had finished is collected", async () => {
    await pose();
    account({ plan: "paid", credits: CREDITS, maxWaitMinutes: 1 });
    atlas({ looksUntilDone: 30 });
    await failed(run(LOCATION_SPLAT_TOOL, ONE));
    await expect(sets({ ...TWO, cancel: { ...WHERE, step: "splat-draft" } })).rejects.toThrow(/was asked for by jokes\/sketches\/one, which pays it: that episode stops it/);
    await expect(sets({ ...TWO, cancel: { ...WHERE, step: "splat-draft", giveUp: true } })).rejects.toThrow(/that episode stops it/);
    await expect(sets({ channel: "jokes", series: "sketches", cancel: { ...WHERE, step: "splat-draft" } })).rejects.toThrow(/the episode that asks for it/);
    expect(fake.requests.some(({ path }) => path.endsWith(":cancel"))).toBe(false);
    expect(await sets({ ...ONE, cancel: { ...WHERE, step: "splat-draft" } })).toContain("🛑 Atlas stopped");
    expect([existsSync(note()), spent(ONE).at(-1)]).toEqual([false, ["settled", DRAFT]]);
  });
});

describe("who may, and where", () => {
  it.each<[string, Params, RegExp]>([
    ["no episode", { channel: "jokes", series: "sketches" }, /give `channel`, `series` and `episode`: the episode that asks/],
    ["nobody", {}, /whose place is it\?/],
    ["a film and an episode at once", { film: "jokes", ...ONE }, /and not both/],
    ["an episode that is not there", { ...ONE, episode: "nine" }, /there is no episode jokes\/sketches\/nine/],
    ["an episode by a path", { ...ONE, episode: "../one" }, /are the names of an episode/],
    ["a place by a path", { ...ONE, location: "../../garden/locations/kitchen" }, /place's id/],
    ["a set by a path", { ...ONE, set: "../b" }, /no name of a set/],
    ["a place of another channel, which its series does not see", { channel: "garden", series: "beds", episode: "one" }, /there is no place "kitchen" in garden\/beds or garden/],
  ])("%s is refused before anything is asked or reserved", async (_name, params, why) => {
    await expect(pose(params, params)).rejects.toThrow(why);
    expect([fake.requests.length, existsSync(join(channelDir(), "locations/kitchen/sets"))]).toEqual([0, false]);
  });

  it("no link is followed below the folder of the channel, to read a picture, to write the set or to note its job", async () => {
    const elsewhere = join(root, "garden");
    const kitchen = join(channelDir(), "locations/kitchen");
    symlinkSync(join(kitchen, "photos/a.png"), join(kitchen, "photos/linked.png"));
    await expect(pose(ONE, { pictures: ["photos/linked.png"] })).rejects.toThrow("photos/linked.png is a symbolic link");
    for (const at of ["locations/kitchen/sets", ".place-jobs"]) {
      symlinkSync(elsewhere, join(channelDir(), at));
      await expect(pose()).rejects.toThrow(/is a symbolic link: nothing of a place's set is read or written through one/);
      rmSync(join(channelDir(), at));
    }
    expect([fake.requests.length, spent(ONE)]).toEqual([0, []]);
    expect(existsSync(join(elsewhere, "a"))).toBe(false);
  });

  it("the note of a job is the engine's own, of a channel and of a series: no other write of the agent's or a person's makes one", async () => {
    for (const by of ["agent", "human"] as const) {
      for (const dir of [channelDir(), seriesDir()]) {
        await expect(askedThrough({ by, entry: "a tool" }, () => atTheDoors(root, () => putFile(note(dir), "{}"))), by).rejects.toMatchObject({ code: "ENGINE_RECORD", details: { record: "place-jobs" } });
      }
    }
  });

  it("a note that is not one is no reason to begin another job", async () => {
    mkdirSync(join(channelDir(), ".place-jobs/kitchen"), { recursive: true });
    for (const text of ["{", "{}", "null", JSON.stringify({ version: 2 })]) {
      writeFileSync(note(), text);
      await expect(pose(), text).rejects.toThrow(/nothing was asked for/);
    }
    expect([fake.requests.length, spent(ONE)]).toEqual([0, []]);
  });
});
