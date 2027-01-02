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
import { withLibraryLocks } from "@studio/contracts/src/file-locks.mjs";
import { moveFile } from "@studio/contracts/src/file-history.mjs";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AtlasClient, FAKE_API_ROOT, FakeAtlas, NoopSleeper, estimate, type FakeAtlasOptions } from "@av/worldlabs-atlas";
import { readBudget, releaseSpend, reserveSpend, toMicros } from "@studio/contracts/src/budget.mjs";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { putFile } from "@studio/contracts/src/guarded-write.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { openOperatorTools, prepareParams } from "../mcp/operator-tools.js";
import { ATLAS_SETTINGS_RELATIVE, LOCATION_MESH_TOOL, LOCATION_SETS_TOOL, LOCATION_SET_TOOL, LOCATION_SPLAT_TOOL, LOCATION_VIEWS_TOOL, registerLocationTools, setMesh } from "../src/location-tools.js";
import * as notes from "../src/place-jobs.js";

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

/** The Atlas of the test, for other processes of this machine: `first` is asked of each request before it is answered. */
async function serve(first?: (url: string) => Promise<void>): Promise<{ address: string; end: () => Promise<void> }> {
  const server = createServer((request, response) => void (async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const { url, request: asked, text, bytes } = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
    if (url) return void response.end(JSON.stringify({ bytes: Buffer.from(await fake.fetchBytes(url)).toString("base64") }));
    await first?.(asked.url);
    response.end(JSON.stringify(await fake.transport.request({ ...asked, ...(text !== undefined ? { body: text } : bytes !== undefined ? { body: new Uint8Array(Buffer.from(bytes, "base64")) } : {}) })));
  })().catch((error: unknown) => { response.statusCode = 500; response.end(String(error)); }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, end: () => new Promise((resolve) => void server.close(() => resolve())) };
}

/** The tools of a process, on the library at `at`. */
function open(at = root, maxRetries = 0): void {
  root = at;
  process.env.AVG_LIBRARY_ROOT = at;
  const registered: Tool[] = [];
  registerLocationTools({ registerTool: (tool: Tool) => registered.push(tool) } as never, {
    client: ({ onEvent }) => new AtlasClient({
      config: { apiKey: "wl_live_test_key", baseUrl: FAKE_API_ROOT, maxRetries },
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
/** What the engine keeps of a set beside the note of its job. */
const kept = (dir = channelDir()) => join(dir, ".place-jobs/kitchen/a.record.json");
/** Where the request of the job noted is, beside its note. */
const asked = (dir = channelDir()) => join(dir, ".place-jobs/kitchen", readdirSync(join(dir, ".place-jobs/kitchen")).find((name) => name.startsWith("a.request-"))!);
/** As a process that ends once its job is noted, and before its request may leave, has it: nothing says that one may have. */
const neverSent = (dir = channelDir()) => rmSync(join(dir, ".place-jobs/kitchen/a.sent"), { recursive: true });
const keptOfSets = () => readdirSync(join(channelDir(), ".place-jobs/kitchen")).filter((name) => name !== "a.sent");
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
    expect(existsSync(note())).toBe(false);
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

  it("with a job under way keeps its name: neither it nor its place is moved, and the job is collected once", async () => {
    await pose();
    account({ plan: "paid", credits: CREDITS, maxWaitMinutes: 1 });
    atlas({ looksUntilDone: 8 });
    await failed(run(LOCATION_SPLAT_TOOL, ONE));
    const history = { root, unit: { channel: "jokes", series: "_", episode: "_" }, origin: "human" as const };
    for (const [from, to] of [["locations/kitchen/sets/a", "locations/kitchen/sets/b"], ["locations/kitchen", "locations/pantry"]]) {
      expect(await moveFile({ ...history, levelDir: channelDir() }, { from: from!, to: to! })).toMatchObject({ outcome: "set-job", job: { set: "locations/kitchen/sets/a", step: "splat-draft", by: "jokes/sketches/one" } });
    }
    const set = existsSync(join(channelDir(), "locations/kitchen/sets/b")) ? "b" : "a";
    await run(LOCATION_SPLAT_TOOL, ONE, { set });
    expect([fake.submitted("posedImages2Splats").length, spent(ONE).slice(2)]).toEqual([1, [["reserved", DRAFT], ["settled", DRAFT]]]);
  });

  it("is one job and one payment when two episodes ask at once, and the second is told", async () => {
    let second: Promise<Error> | undefined;
    // While the first is at Atlas's door, the other episode asks for the same.
    between.before = async (path) => { if (isTask(path) && !second) { second = failed(pose(TWO)); await second; } };
    const [first] = await Promise.all([pose(ONE)]);
    expect(first.content[0]!.text).toContain("✅");
    expect((await second!).message).toMatch(/another call is at work on the set a of kitchen now \(a job is noted there for the episode jokes\/sketches\/one: pose, begun .*Nothing was submitted or reserved/);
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
    const { address, end } = await serve(async (url) => { if (isTask(url)) { reached(); await otherEnded; } });
    const over = new AbortController();
    const asks = (unit: typeof ONE) => promisify(execFile)(process.execPath, ["--import", "tsx", WORKER, root, address, LOCATION_SET_TOOL, JSON.stringify({ ...unit, ...WHERE, pictures: PICTURES })], { signal: over.signal, killSignal: "SIGKILL", timeout: 45_000 })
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
      if (after) expect([refused.unit, refused.text]).toEqual([TWO, expect.stringContaining("(a job is noted there for the episode jokes/sketches/one: pose, begun ")]);
      expect([keys().length, fake.submitted("images2PosedRGBD").length, spent(made.unit), spent(refused.unit)]).toEqual([1, 1, [["reserved", POSE], ["settled", POSE]], []]);
      expect([record().askedBy, existsSync(note())]).toEqual([made.unit, false]);
    } finally {
      // Neither process outlives the test, however it ends.
      over.abort();
      letGo();
      await end();
    }
  }, 60_000);

  it("is refused beside a call at work though what is noted cannot be read", async () => {
    let second: Promise<Error> | undefined;
    between.before = async (path) => {
      if (!isTask(path) || second) return;
      const noted = readFileSync(note(), "utf-8");
      writeFileSync(note(), "{");
      second = failed(pose(TWO));
      await second;
      writeFileSync(note(), noted);
    };
    await pose(ONE);
    expect((await second!).message).toMatch(/^another call is at work on the set a of kitchen now: a set has one job at a time.*Nothing was submitted or reserved$/);
    expect(keys()).toHaveLength(1);
  });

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
    expect([keys(), spent(ONE).map(([type]) => type), existsSync(note())]).toEqual([[], ["reserved", "released"], false]);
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
    writeFileSync(asked(), "{}");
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
    expect(await sets({ ...ONE, cancel: { ...WHERE, step: "pose", giveUp: true } })).toContain("is given up, and Atlas was not asked: whether it ended is not known. Its price stays on the ledger of jokes/sketches/one");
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

describe("a person, at the sets of a place that several episodes share", () => {
  let runs: Awaited<ReturnType<typeof openOperatorTools>>;
  beforeEach(async () => {
    vi.stubGlobal("fetch", (input: unknown, init?: RequestInit) => (fake.fetch as (input: unknown, init?: RequestInit) => Promise<Response>)(input, init));
    runs = await openOperatorTools({ cwd: root, environment: { AVG_LIBRARY_ROOT: root, WLT_API_KEY: "a-key-for-tests", WLT_API_BASE_URL: FAKE_API_ROOT } });
  }, 60_000);
  afterEach(async () => { await runs.close(); vi.unstubAllGlobals(); });
  /** As the gateway runs the tool, at the episode of the address. */
  const sets = async (unit: typeof ONE, cancel?: Params) => {
    const prepared = prepareParams(runs.get(LOCATION_SETS_TOOL)!, { ...unit, film: false }, cancel ? { cancel: { ...WHERE, ...cancel } } : {});
    if (!prepared.ok) throw new Error(JSON.stringify(prepared.problems));
    const { isError, content, details } = await runs.run(LOCATION_SETS_TOOL, prepared.params, { signal: new AbortController().signal, context: { origin: "human", actor: "human", correlationId: "run_9" }, onUpdate: () => undefined });
    return { isError, text: String(content?.[0]?.["text"]), sets: (details as { sets: { set: string; jobs: Params[]; unread: Params[] }[] } | undefined)?.sets };
  };
  const waiting = async () => {
    await pose(TWO);
    account({ plan: "paid", credits: CREDITS, maxWaitMinutes: 1 });
    atlas({ looksUntilDone: 30 });
    await failed(run(LOCATION_SPLAT_TOOL, ONE));
  };

  it("sees whose a job is, and closes it at the episode that asked, on whose ledger it stays", async () => {
    await waiting();
    expect((await sets(TWO)).sets![0]!.jobs).toMatchObject([{ step: "splat-draft", askedBy: "jokes/sketches/one", isYours: false, price: { usd: DRAFT / 1e6 }, provider: { state: "running" } }]);
    expect(await sets(TWO, { step: "splat-draft", giveUp: true })).toMatchObject({ isError: true, text: expect.stringContaining("that episode stops it") });
    expect((await sets(ONE)).sets![0]!.jobs).toMatchObject([{ isYours: true }]);
    expect(await sets(ONE, { step: "splat-draft" })).toMatchObject({ isError: false, text: expect.stringContaining("🛑 Atlas stopped") });
    expect([spent(ONE), spent(TWO).length, existsSync(note())]).toEqual([[["reserved", DRAFT], ["settled", DRAFT]], 2, false]);
  }, 60_000);

  it("closes at any episode that sees the place the job of one that is deleted", async () => {
    await waiting();
    rmSync(episodeDir(ONE), { recursive: true });
    expect((await sets(TWO)).sets![0]!.jobs).toMatchObject([{ isYours: true }]);
    expect(await sets(TWO, { step: "splat-draft", giveUp: true })).toMatchObject({ isError: false, text: expect.stringMatching(/is given up on a person's word.*No ledger has its price: jokes\/sketches\/one, which asked for it, is gone/) });
    expect([spent(TWO).length, existsSync(note())]).toEqual([2, false]);
  }, 60_000);

  it("lets a set go, at any episode that sees it, whose job cannot be read: nobody's money is given back", async () => {
    await waiting();
    writeFileSync(note(), "{");
    expect((await sets(OTHER)).sets![0]).toMatchObject({ jobs: [], unread: [{ step: null }] });
    expect(await sets(OTHER, { free: true })).toMatchObject({ isError: false, text: expect.stringContaining("is let go on a person's word") });
    expect([spent(ONE), spent(OTHER), existsSync(note())]).toEqual([[["reserved", DRAFT], ["settled", DRAFT]], [], false]);
  }, 60_000);

  it("lets go of one of the channel's place that a place of the series' own now hides", async () => {
    await waiting();
    ofTheSeries();
    writeFileSync(note(), "{");
    await expect(pose(ONE)).rejects.toThrow(/free: true/);
    expect(await sets(ONE, { free: true })).toMatchObject({ isError: false });
    expect(existsSync(note())).toBe(false);
  }, 60_000);

  it("waits for no call that is at the set: it is told, and nothing changes", async () => {
    await waiting();
    let said: Awaited<ReturnType<typeof sets>> | undefined;
    between.before = async (path) => { if (/\/operations\//.test(path) && !said) { const was = readFileSync(note(), "utf-8"); writeFileSync(note(), "{"); said = await sets(ONE, { free: true }); writeFileSync(note(), was); } };
    await run(LOCATION_SPLAT_TOOL, ONE).catch(() => undefined);
    expect(said).toMatchObject({ isError: true, text: expect.stringMatching(/somebody is at .* now: .*Nothing was changed/) });
  }, 60_000);
});

describe("the money of a shared set", () => {
  /** What an episode has said of its budget, what the operator has of the prices, and what a step then does. */
  const TABLE: [string, { limit?: number | "unreadable"; credits?: Params; settings?: string | null }, "paid" | "unpriced" | RegExp][] = [
    ["no budget, a known price", {}, "paid"],
    ["no budget, no price known", { credits: {} }, "unpriced"],
    ["a budget with room", { limit: 1 }, "paid"],
    ["a budget without room", { limit: 0.01 }, /would take the episode past its/],
    ["a budget, and no price known", { limit: 1, credits: {} }, /No price is known for .*Atlas publishes no price for images2PosedRGBD/s],
    ["a budget that cannot be read", { limit: "unreadable" }, /settings\.yaml/],
    ["prices in a folder that is a file", { settings: null }, /worldlabs-atlas\.json cannot be read: .*nothing was submitted or reserved/s],
    ["prices that cannot be read", { settings: "{ not json" }, /nothing was submitted or reserved/],
  ];
  it.each(TABLE)("%s", async (_name, { limit, credits, settings }, then) => {
    if (limit === "unreadable") writeFileSync(join(episodeDir(ONE), "settings.yaml"), "budget: [");
    else if (limit !== undefined) budget(ONE, limit);
    if (credits) account({ plan: "paid", credits });
    if (settings === null) { rmSync(dirname(join(root, ATLAS_SETTINGS_RELATIVE)), { recursive: true, force: true }); writeFileSync(dirname(join(root, ATLAS_SETTINGS_RELATIVE)), ""); }
    else if (settings !== undefined) writeFileSync(join(root, ATLAS_SETTINGS_RELATIVE), settings);
    if (then instanceof RegExp) {
      expect((await failed(pose())).message).toMatch(then);
      expect([fake.requests.length, spent(ONE), existsSync(note()), existsSync(join(channelDir(), "locations/kitchen/sets"))]).toEqual([0, [], false, false]);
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

describe("what a set's job is told by", () => {
  /** A splat of ONE that outlasts its call, noted. */
  const underWay = async (unit = ONE) => {
    await pose();
    account({ plan: "paid", credits: CREDITS, maxWaitMinutes: 1 });
    atlas({ looksUntilDone: 8 });
    await failed(run(LOCATION_SPLAT_TOOL, unit));
    return JSON.parse(readFileSync(note(), "utf-8"));
  };
  const jobs = (task: Parameters<FakeAtlas["submitted"]>[0]) => fake.submitted(task).length;

  it("is the engine's note alone: nothing the set's own files say ends a job, or has another begin", async () => {
    const { operationId } = await underWay();
    const before = readFileSync(note(), "utf-8");
    writeFileSync(join(channelDir(), "locations/kitchen/sets/a/set.json"), JSON.stringify({ ...record(), meshes: { x: { operationId, file: "x.glb" } } }));
    await expect(run(LOCATION_VIEWS_TOOL, TWO, { viewsId: "v", path: "orbit", count: 2 })).rejects.toThrow("that the episode jokes/sketches/one asked for");
    expect([readFileSync(note(), "utf-8") === before, spent(TWO)]).toEqual([true, []]);
    await run(LOCATION_SPLAT_TOOL, ONE);
    expect([jobs("posedImages2Splats"), spent(ONE).filter(([type]) => type === "settled").length]).toEqual([1, 2]);
  });

  it("is collected again for nothing by its own episode when its files were kept and its note was not ended", async () => {
    await underWay();
    const kept = readFileSync(note(), "utf-8"), requestAt = asked(), request = readFileSync(asked(), "utf-8");
    await run(LOCATION_SPLAT_TOOL, ONE);
    mkdirSync(join(channelDir(), ".place-jobs/kitchen"), { recursive: true });
    writeFileSync(note(), kept);
    writeFileSync(requestAt, request);
    const before = spent(ONE);
    await expect(run(LOCATION_MESH_TOOL, TWO)).rejects.toThrow("that the episode jokes/sketches/one asked for");
    expect((await run(LOCATION_SPLAT_TOOL, ONE)).content[0]!.text).toContain("(a job taken up again)");
    expect([spent(ONE), jobs("posedImages2Splats"), existsSync(note())]).toEqual([before, 1, false]);
  });

  it("gone already when a call that was held up ends, is said to be nothing left to do", async () => {
    await pose();
    let woke = false;
    between.after = (path) => { if (/\/operations\//.test(path) && !woke) { woke = true; rmSync(note()); } };
    const made = await run(LOCATION_SPLAT_TOOL, ONE);
    expect(made.content[0]!.text).not.toMatch(/⚠️ (the note|what was set aside)/);
    expect(spent(ONE).slice(2)).toEqual([["reserved", DRAFT], ["settled", DRAFT]]);
  });

  it("is let go by the job it is of, and never by another", async () => {
    await pose();
    // A call that has made its files finds another job noted there: that one's note stays.
    let other = "";
    const cut = (path: string) => { if (/\/operations\//.test(path) && other === "") { other = JSON.stringify({ ...JSON.parse(readFileSync(note(), "utf-8")), key: "sergio-another", by: TWO }); writeFileSync(note(), other); } };
    between.after = cut;
    await run(LOCATION_SPLAT_TOOL, ONE).catch(() => undefined);
    expect(readFileSync(note(), "utf-8")).toBe(other);
  });
});

describe("a job that ended with nothing made", () => {
  const types = (unit = ONE) => spent(unit).map(([type, micros]) => `${type} ${micros}`);

  it("cancelled, is a new job when the step is asked for again, and each is on the ledger once", async () => {
    await pose();
    account({ plan: "paid", credits: CREDITS, maxWaitMinutes: 1 });
    atlas({ looksUntilDone: 30 });
    for (const times of [1, 2]) {
      await failed(run(LOCATION_SPLAT_TOOL, ONE));
      expect(await sets({ ...ONE, cancel: { ...WHERE, step: "splat-draft" } })).toContain("🛑 Atlas stopped");
      expect([fake.submitted("posedImages2Splats").length, types().filter((one) => one === `settled ${DRAFT}`).length]).toEqual([times, times]);
    }
    expect(new Set(keys()).size).toBe(2);
  });

  it("failed at the provider, is a new job too", async () => {
    await pose();
    await run(LOCATION_SPLAT_TOOL, ONE);
    atlas({ failing: { splats2Mesh: { reason: "NO_SURFACE", message: "no" } } });
    for (const times of [1, 2, 3]) {
      await failed(run(LOCATION_MESH_TOOL, ONE));
      expect([fake.submitted("splats2Mesh").length, types().filter((one) => one === `settled ${toMicros(1)}`).length, existsSync(note())]).toEqual([times, times, false]);
    }
  });

  it("failed while nobody waited, is counted by the call that hears of it, and the next asking is a new job", async () => {
    await pose();
    await run(LOCATION_SPLAT_TOOL, ONE);
    account({ plan: "paid", credits: CREDITS, maxWaitMinutes: 1 });
    atlas({ failing: { splats2Mesh: { reason: "NO_SURFACE", message: "no" } }, looksUntilDone: 8 });
    expect((await failed(run(LOCATION_MESH_TOOL, ONE))).message).toContain("did not finish within");
    expect((await failed(run(LOCATION_MESH_TOOL, ONE))).message).toContain("NO_SURFACE");
    expect(existsSync(note())).toBe(false);
    await failed(run(LOCATION_MESH_TOOL, ONE));
    expect([fake.submitted("splats2Mesh").length, new Set(keys()).size]).toEqual([2, 2]);
  });

  it("given up, is a new job and a new payment, as it is said to be", async () => {
    await pose();
    account({ plan: "paid", credits: CREDITS, maxWaitMinutes: 1 });
    atlas({ looksUntilDone: 8 });
    await failed(run(LOCATION_SPLAT_TOOL, ONE));
    await sets({ ...ONE, cancel: { ...WHERE, step: "splat-draft", giveUp: true } });
    await failed(run(LOCATION_SPLAT_TOOL, ONE));
    expect([fake.submitted("posedImages2Splats").length, types().filter((one) => one === `settled ${DRAFT}`).length]).toEqual([2, 2]);
  });

  it("long before this asking, costs nothing: the money is given back, it is said, and the next asking is a new job", async () => {
    await pose();
    atlas({ failing: { splats2Mesh: { reason: "NO_SURFACE", message: "no" } } });
    await run(LOCATION_SPLAT_TOOL, ONE);
    await failed(run(LOCATION_MESH_TOOL, ONE));
    // The count of what ended is lost, and that Atlas had a job by this name is not: the same request has the same name again.
    writeFileSync(kept(), JSON.stringify({ ...JSON.parse(readFileSync(kept(), "utf-8")), ended: {} }));
    expect((await failed(run(LOCATION_MESH_TOOL, TWO))).message).toMatch(/had ended before it was asked for now: nothing was paid\. The step, asked for again, is a new job/);
    expect(spent(TWO).map(([type]) => type)).toEqual(["reserved", "released"]);
    expect(fake.submitted("splats2Mesh")).toHaveLength(1);
    await failed(run(LOCATION_MESH_TOOL, TWO));
    expect(fake.submitted("splats2Mesh")).toHaveLength(2);
  });

  it("but was made before, is collected for nothing by who asks for the same", async () => {
    await pose();
    await run(LOCATION_SPLAT_TOOL, ONE);
    const { splats: _gone, ...rest } = record();
    writeFileSync(join(channelDir(), "locations/kitchen/sets/a/set.json"), JSON.stringify({ ...rest, splats: {} }));
    const made = await run(LOCATION_SPLAT_TOOL, TWO);
    expect(made.content[0]!.text).toContain("nothing was paid for it now");
    expect([spent(TWO).map(([type]) => type), fake.submitted("posedImages2Splats").length, record().splats.draft.costUsd]).toEqual([["reserved", "released"], 1, 0]);
  });
});

describe("a job that Atlas had ended in its very answer", () => {
  /** An Atlas that ends a splat as it is asked for, and says of each job that it was made at `madeAt`. */
  const atOnce = (madeAt: number | null) => {
    const real = Object.getOwnPropertyDescriptor(FakeAtlas.prototype, "transport")!.get!.call(fake) as typeof fake.transport;
    Object.defineProperty(fake, "transport", { configurable: true, get: () => ({ request: async (request: { url: string; method: string; headers: Record<string, string>; body?: string }, signal?: AbortSignal) => {
      const said = await real.request(request as never, signal);
      if (!isTask(request.url) || said.status >= 300) return said;
      const { id } = JSON.parse(said.body);
      const ended = await real.request({ method: "GET", url: `${FAKE_API_ROOT}/operations/${id}`, headers: request.headers } as never, signal);
      return { ...said, body: JSON.stringify({ ...JSON.parse(ended.body), createdAtSecs: madeAt }) };
    } }) });
  };
  const minute = 60, now = () => Math.floor(Date.now() / 1000);

  it.each<[string, () => number | null]>([
    ["the provider's clock is behind", () => now() - 65], ["far behind", () => now() - 86_400], ["ahead", () => now() + minute], ["the same", now], ["it says no time", () => null],
  ])("is this asking's own and is paid, where this machine knows of no earlier one: %s", async (_name, madeAt) => {
    await pose();
    atlas({ looksUntilDone: 1 });
    atOnce(madeAt());
    await run(LOCATION_SPLAT_TOOL, ONE);
    expect([spent(ONE).slice(2), record().splats.draft.costUsd]).toEqual([[["reserved", DRAFT], ["settled", DRAFT]], DRAFT / 1e6]);
  });

  it("is an earlier one, and is given back, by what this machine knows alone and whatever the provider's clock says", async () => {
    await pose();
    await run(LOCATION_SPLAT_TOOL, ONE);
    for (const madeAt of [now() + minute, now(), null]) {
      const { splats: _gone, ...rest } = record();
      writeFileSync(join(channelDir(), "locations/kitchen/sets/a/set.json"), JSON.stringify({ ...rest, splats: {} }));
      atOnce(madeAt);
      await run(LOCATION_SPLAT_TOOL, TWO);
      expect(spent(TWO).at(-1)![0]).toBe("released");
    }
  });

  it("is this asking's own when it was asked for twice, or when the one before was turned away", async () => {
    await pose();
    atlas({ looksUntilDone: 1 });
    fake.interruptions.push({ status: 402 });
    await failed(run(LOCATION_SPLAT_TOOL, ONE));
    atOnce(null);
    await run(LOCATION_SPLAT_TOOL, ONE);
    expect(spent(ONE).slice(-2)).toEqual([["reserved", DRAFT], ["settled", DRAFT]]);
    // Known to this machine, and asked for twice by one call: what it answers may be of the first asking.
    const { splats: _gone, ...rest } = record();
    writeFileSync(join(channelDir(), "locations/kitchen/sets/a/set.json"), JSON.stringify({ ...rest, splats: {} }));
    open(root, 1);
    fake.interruptions.push({ status: 503 });
    await run(LOCATION_SPLAT_TOOL, TWO);
    expect(spent(TWO).at(-1)).toEqual(["settled", DRAFT]);
  });
});

describe("the last look before a request leaves", () => {
  it("a call held up in its uploads while another made the set sends nothing, and pays nothing", async () => {
    let held = false;
    between.before = async (path) => {
      if (held || !path.includes("asset")) return;
      held = true;
      // Its lease ran out: the lock files are as a process that was stopped leaves them.
      const locks = readdirSync(join(root, ".locks"), { recursive: true }).map((one) => join(root, ".locks", String(one)));
      for (const lock of locks) if (statSync(lock).isFile()) rmSync(lock);
      const { stdout } = await other(TWO);
      expect(JSON.parse(stdout)).toMatchObject({ made: true });
    };
    const stop = await serve();
    try {
      expect((await failed(pose(ONE))).message).toMatch(/Nothing was submitted/i);
    } finally { await stop.end(); }
    expect([fake.submitted("images2PosedRGBD").length, spent(ONE).map(([type]) => type), spent(TWO).map(([type]) => type)]).toEqual([1, ["reserved", "released"], ["reserved", "settled"]]);
    expect(record().askedBy).toEqual(TWO);

    /** Another process of the machine, asked for the same. */
    function other(unit: typeof ONE) { return promisify(execFile)(process.execPath, ["--import", "tsx", WORKER, root, stop.address, LOCATION_SET_TOOL, JSON.stringify({ ...unit, ...WHERE, pictures: PICTURES })], { killSignal: "SIGKILL", timeout: 45_000 }); }
  }, 60_000);

  it.each([
    ["another call came to be at work", () => { for (const one of readdirSync(join(root, ".locks"), { recursive: true })) { const lock = join(root, ".locks", String(one)); if (statSync(lock).isFile()) rmSync(lock); } }, /another call came to be at work on .* Nothing was submitted/],
    ["the step was made", () => { mkdirSync(join(channelDir(), "locations/kitchen/sets/a"), { recursive: true }); writeFileSync(join(channelDir(), "locations/kitchen/sets/a/set.json"), JSON.stringify({ size: "1280x720", pictures: [], views: {}, splats: {}, meshes: {}, posed: { operationId: "op_9" } })); writeFileSync(join(channelDir(), "locations/kitchen/sets/a/posed.json"), "{}"); }, /was given what this step makes while this call was held up\. Nothing was submitted/],
  ])("%s during the uploads: nothing is sent, and the money is given back", async (_name, meanwhile, why) => {
    let done = false;
    between.before = (path) => { if (!done && path.includes("asset")) { done = true; meanwhile(); } };
    await expect(pose()).rejects.toThrow(why);
    expect([keys(), spent(ONE).map(([type]) => type), existsSync(note())]).toEqual([[], ["reserved", "released"], false]);
  });

  describe("held up once its job is noted, a call has lost the set", () => {
    const loseTheSet = () => { for (const one of readdirSync(join(root, ".locks"), { recursive: true })) { const lock = join(root, ".locks", String(one)); if (statSync(lock).isFile()) rmSync(lock); } };
    /** Another process of the machine that asks. */
    const process_ = (address: string, unit: typeof ONE, tool = LOCATION_SET_TOOL, signal?: AbortSignal, params: Params = {}) => promisify(execFile)(process.execPath, ["--import", "tsx", WORKER, root, address, tool, JSON.stringify({ ...unit, ...WHERE, ...(tool === LOCATION_SET_TOOL ? { pictures: PICTURES } : {}), ...params })], { killSignal: "SIGKILL", timeout: 45_000, ...(signal ? { signal } : {}) });
    /** Do `work` while a call is held up, just before or just after its note is written; what is asked of the set at the last moment was asked before. */
    const heldUp = async (when: "before" | "after", work: () => Promise<unknown>, call: () => Promise<unknown>, lose = loseTheSet): Promise<Error> => {
      const real = notes.notesOf;
      const spy = vi.spyOn(notes, "notesOf").mockImplementation((at) => {
        const writers = real(at);
        return { ...writers, begin: async (job, request, before, look) => {
          const during = async () => { spy.mockImplementation(real); lose(); await work(); };
          if (when === "before") { look(); await during(); return writers.begin(job, request, before, lose === loseTheSet ? () => undefined : look); }
          const noted = await writers.begin(job, request, before, look);
          await during();
          return noted;
        } };
      });
      try { return await failed(call()); } finally { spy.mockRestore(); }
    };
    /** Another process asks for views of the set, and has them. */
    const viewsBeside = async (viewsId: string) => {
      const { address, end } = await serve();
      try { expect(JSON.parse((await process_(address, TWO, LOCATION_VIEWS_TOOL, undefined, { viewsId, path: "orbit", count: 2 })).stdout)).toMatchObject({ made: true }); } finally { await end(); }
    };
    const LOST = /the set was taken by another call.*Nothing was submitted by this one/;

    it("and leaves the note where it is, with its money: the next asking goes on with it, once", async () => {
      expect((await heldUp("after", async () => undefined, () => pose())).message).toMatch(LOST);
      expect([keys(), spent(ONE), existsSync(note())]).toEqual([[], [["reserved", POSE]], true]);
      await pose(ONE);
      expect([fake.submitted("images2PosedRGBD").length, spent(ONE), existsSync(note())]).toEqual([1, [["reserved", POSE], ["settled", POSE]], false]);
    });

    it("to another process that took its note up and made the set: one job, paid once", async () => {
      const { address, end } = await serve();
      try {
        expect((await heldUp("after", async () => expect(JSON.parse((await process_(address, ONE)).stdout)).toMatchObject({ made: true }), () => pose())).message).toMatch(LOST);
      } finally { await end(); }
      expect([fake.submitted("images2PosedRGBD").length, spent(ONE), existsSync(note())]).toEqual([1, [["reserved", POSE], ["settled", POSE]], false]);
    }, 60_000);

    it("to another process that took its note up and was cut off while it waited: the note is there until its job is collected, once", async () => {
      const stop = new AbortController();
      let waits!: () => void;
      const waiting = new Promise<void>((resolve) => { waits = resolve; });
      const { address, end } = await serve(async (url) => { if (/\/operations\//.test(url)) { waits(); await new Promise<void>((resolve) => stop.signal.addEventListener("abort", () => resolve(), { once: true })); } });
      try {
        const { message } = await heldUp("after", async () => {
          const other = process_(address, ONE, LOCATION_SET_TOOL, stop.signal).catch(() => undefined);
          await Promise.race([waiting, other]);
          stop.abort();
          await other;
        }, () => pose());
        expect(message).toMatch(LOST);
      } finally { stop.abort(); await end(); }
      expect([existsSync(note()), spent(ONE)]).toEqual([true, [["reserved", POSE]]]);
      loseTheSet();
      await expect(pose(TWO)).rejects.toThrow("that the episode jokes/sketches/one asked for");
      await pose(ONE);
      expect([fake.submitted("images2PosedRGBD").length, new Set(keys()).size, spent(ONE), spent(TWO), existsSync(note())]).toEqual([1, 1, [["reserved", POSE], ["settled", POSE]], [], false]);
    }, 60_000);

    it.each([["the episode that asks next is another", TWO], ["it is the same", ONE]])("to one that made the step without it: its note is let go by the next asking, and money for a job that never was is given back; %s", async (_name, next) => {
      const { address, end } = await serve();
      try {
        expect((await heldUp("before", async () => expect(JSON.parse((await process_(address, TWO)).stdout)).toMatchObject({ made: true }), () => pose())).message).toMatch(LOST);
      } finally { await end(); }
      expect([fake.submitted("images2PosedRGBD").length, spent(ONE), existsSync(note())]).toEqual([1, [["reserved", POSE]], true]);
      await expect(pose(next)).rejects.toThrow("already has its posed frames");
      expect([fake.submitted("images2PosedRGBD").length, spent(ONE).map(([type]) => type), existsSync(note()), record().askedBy]).toEqual([1, ["reserved", "released"], false, TWO]);
    }, 60_000);

    it("just before its job is noted, to one that asks for something else after: whoever asks lets the note go, its request never having left", async () => {
      await pose();
      // ONE is held up as it notes its splat, and TWO makes views meanwhile, and is done.
      const { message } = await heldUp("before", () => viewsBeside("v"), () => run(LOCATION_SPLAT_TOOL, ONE));
      expect(message).toMatch(LOST);
      expect([existsSync(note()), spent(ONE).at(-1)]).toEqual([true, ["reserved", DRAFT]]);
      const made = await run(LOCATION_VIEWS_TOOL, OTHER, { viewsId: "w", path: "orbit", count: 2 });
      expect(made.content[0]!.text).toMatch(/⚠️ a job splat-draft that a call of jokes\/sketches\/one noted was never sent: what was set aside for it is given back/);
      expect([spent(ONE).at(-1)![0], fake.submitted("posedImages2Splats").length, existsSync(note())]).toEqual(["released", 0, false]);
    }, 60_000);

    it("and its own next asking goes on with its request as it was, whatever another asked for meanwhile", async () => {
      await pose();
      await heldUp("before", () => viewsBeside("v"), () => run(LOCATION_SPLAT_TOOL, ONE));
      await run(LOCATION_SPLAT_TOOL, ONE);
      expect([fake.submitted("posedImages2Splats").length, spent(ONE).slice(2)]).toEqual([1, [["reserved", DRAFT], ["settled", DRAFT]]]);
    }, 60_000);

    it("and its own next asking for something else lets it go", async () => {
      await pose();
      await heldUp("before", () => viewsBeside("w"), () => run(LOCATION_SPLAT_TOOL, ONE));
      await run(LOCATION_VIEWS_TOOL, ONE, { viewsId: "x", path: "orbit", count: 2 });
      expect([spent(ONE).slice(2).map(([type]) => type), fake.submitted("posedImages2Splats").length]).toEqual([["reserved", "released", "reserved", "settled"], 0]);
    }, 60_000);

    it("between its note and its request, leaves what the next asking lets go; and leaves nothing of its own when it wakes", async () => {
      await pose();
      const cut = endsAt(isTask, "before");
      const lost = run(LOCATION_SPLAT_TOOL, ONE).catch(() => undefined);
      const first = root;
      open(await cut.left);
      // As a process that ends between the two leaves them.
      rmSync(asked());
      neverSent();
      await run(LOCATION_SPLAT_TOOL, ONE);
      expect([spent(ONE).slice(2).map(([type]) => type), fake.submitted("posedImages2Splats").length]).toEqual([["reserved", "released", "reserved", "settled"], 1]);
      expect(keptOfSets()).toEqual(["a.record.json"]);
      process.env.AVG_LIBRARY_ROOT = first;
      cut.let();
      await lost;
    });

    it("to one that let its note go and made the step: it wakes to send nothing, and leaves no request behind", async () => {
      const { address, end } = await serve();
      try {
        expect((await heldUp("after", async () => {
          // It was stopped between its note and its request, which it writes as it wakes.
          const [at, text] = [asked(), readFileSync(asked(), "utf-8")];
          rmSync(at);
          expect(JSON.parse((await process_(address, TWO)).stdout)).toMatchObject({ made: true });
          writeFileSync(at, text);
        }, () => pose())).message).toMatch(LOST);
      } finally { await end(); }
      expect([keys().length, spent(ONE).map(([type]) => type), spent(TWO).map(([type]) => type)]).toEqual([1, ["reserved", "released"], ["reserved", "settled"]]);
      expect(keptOfSets()).toEqual(["a.record.json"]);
    }, 60_000);

    /** Do `work` while a call is stopped in the writing that says its request may leave: it has found its note there, and goes on with that when it wakes. */
    const stoppedInSending = async (work: () => Promise<unknown>, call: () => Promise<unknown>): Promise<Error> => {
      const real = notes.notesOf;
      const spy = vi.spyOn(notes, "notesOf").mockImplementation((at) => ({ ...real(at), sending: async (job) => {
        spy.mockImplementation(real);
        const was = readFileSync(kept(), "utf-8");
        loseTheSet();
        await work();
        // What it writes as it wakes: that its request may leave, and what it had read of what is known, were it to write that.
        const at = join(channelDir(), ".place-jobs/kitchen/a.sent", `${createHash("sha256").update(job.reserveId).digest("hex").slice(0, 32)}.json`);
        mkdirSync(join(at, ".."), { recursive: true });
        writeFileSync(at, "{}\n");
        writeFileSync(kept(), was);
        return true;
      } }));
      try { return await failed(call()); } finally { spy.mockRestore(); }
    };

    it("in the writing that says its request may leave, to one that let its job go and made the step: it sends nothing", async () => {
      const { address, end } = await serve();
      try {
        expect((await stoppedInSending(async () => expect(JSON.parse((await process_(address, TWO)).stdout)).toMatchObject({ made: true }), () => pose())).message).toMatch(LOST);
      } finally { await end(); }
      expect([keys().length, spent(ONE).map(([type]) => type), spent(TWO).map(([type]) => type)]).toEqual([1, ["reserved", "released"], ["reserved", "settled"]]);
    }, 60_000);

    it("in that writing, to one that was cut off before it heard of its own job: what the first writes as it wakes does not make that job one never sent", async () => {
      const stop = new AbortController();
      let reached!: () => void;
      const atTheDoor = new Promise<void>((resolve) => { reached = resolve; });
      const { address, end } = await serve(async (url) => { if (isTask(url)) { reached(); await new Promise<void>((resolve) => stop.signal.addEventListener("abort", () => resolve(), { once: true })); } });
      try {
        await stoppedInSending(async () => {
          const other = process_(address, TWO, LOCATION_SET_TOOL, stop.signal).catch(() => undefined);
          await Promise.race([atTheDoor, other]);
          stop.abort();
          await other;
        }, () => pose());
      } finally { stop.abort(); await end(); }
      loseTheSet();
      await expect(pose(ONE)).rejects.toThrow("that the episode jokes/sketches/two asked for");
      expect([spent(ONE).map(([type]) => type), spent(TWO).map(([type]) => type)]).toEqual([["reserved", "released"], ["reserved"]]);
      await pose(TWO);
      expect([fake.submitted("images2PosedRGBD").length, new Set(keys()).size, spent(TWO).map(([type]) => type)]).toEqual([1, 1, ["reserved", "settled"]]);
    }, 60_000);

    it("in that writing, as it goes on with a job noted before, to one that let it go and made the step: it sends nothing", async () => {
      await heldUp("after", async () => undefined, () => pose());
      const { address, end } = await serve();
      try {
        expect((await stoppedInSending(async () => expect(JSON.parse((await process_(address, TWO)).stdout)).toMatchObject({ made: true }), () => pose())).message).toMatch(/the set was taken by another call/);
      } finally { await end(); }
      expect([keys().length, spent(ONE).map(([type]) => type), spent(TWO).map(([type]) => type)]).toEqual([1, ["reserved", "released"], ["reserved", "settled"]]);
    }, 60_000);

    it.each([["was given up", true], ["was collected, and its file taken away", false]])("while it waited for its job, which %s, and makes the step late: the job another asked for since stays counted, since its request may have left", async (_name, isGivenUp) => {
      let isStopped = false;
      let gone = new Promise<void>(() => undefined);
      let reached: (() => void) | undefined;
      const { address, end } = await serve(async (url) => { if (reached && isTask(url)) { reached(); await gone; } });
      try {
        between.before = async (path) => {
          if (isStopped || !/\/operations\//.test(path)) return;
          isStopped = true;
          loseTheSet();
          if (isGivenUp) expect(JSON.parse((await process_(address, ONE, LOCATION_SETS_TOOL, undefined, { cancel: { location: "kitchen", set: "a", step: "pose", giveUp: true } })).stdout).text).toContain("is given up");
          else {
            expect(JSON.parse((await process_(address, ONE)).stdout)).toMatchObject({ made: true });
            rmSync(join(channelDir(), "locations/kitchen/sets/a/posed.json"));
          }
          loseTheSet();
          // Another episode asks, and its process ends when its request is at Atlas's door, which has it.
          const stop = new AbortController();
          let letGo!: () => void;
          gone = new Promise<void>((resolve) => { letGo = resolve; });
          const atTheDoor = new Promise<void>((resolve) => { reached = resolve; });
          const other = process_(address, TWO, LOCATION_SET_TOOL, stop.signal).catch(() => undefined);
          await Promise.race([atTheDoor, other]);
          stop.abort();
          await other;
          letGo();
          await vi.waitFor(() => expect(fake.submitted("images2PosedRGBD")).toHaveLength(2));
          loseTheSet();
        };
        await pose().catch(() => undefined);
      } finally { await end(); }
      await expect(pose(OTHER)).rejects.toThrow("already has its posed frames");
      expect([spent(ONE).map(([type]) => type), spent(TWO).map(([type]) => type), fake.submitted("images2PosedRGBD").length]).toEqual([["reserved", "settled"], ["reserved", "settled"], 2]);
    }, 60_000);

    it("once its request left, by an engine that wrote so in what is known of the set, is not taken for one that never sent it", async () => {
      const cut = endsAt(isTask, "after");
      const lost = pose(ONE).catch(() => undefined);
      const first = root;
      open(await cut.left);
      neverSent();
      const { reserveId } = JSON.parse(readFileSync(note(), "utf-8"));
      writeFileSync(kept(), JSON.stringify({ ...JSON.parse(readFileSync(kept(), "utf-8")), noted: [reserveId] }));
      await expect(pose(TWO)).rejects.toThrow("that the episode jokes/sketches/one asked for");
      expect([spent(ONE), spent(TWO)]).toEqual([[["reserved", POSE]], []]);
      process.env.AVG_LIBRARY_ROOT = first;
      cut.let();
      await lost;
    });

    it("and its note is another machine's, and the step was made without it: its money stays counted, since nothing here says that no request left", async () => {
      await heldUp("after", async () => undefined, () => pose());
      writeFileSync(note(), JSON.stringify({ ...JSON.parse(readFileSync(note(), "utf-8")), mark: "of-another-machine" }));
      writeFileSync(kept(), JSON.stringify({ ...JSON.parse(readFileSync(kept(), "utf-8")), made: { pose: 1 } }));
      await pose(TWO);
      expect([spent(ONE), spent(TWO).map(([type]) => type)]).toEqual([[["reserved", POSE], ["settled", POSE]], ["reserved", "settled"]]);
    });

    it("and went on with it later, is cut off again once its request left: it is that episode's still, and no other lets it go", async () => {
      await heldUp("after", async () => undefined, () => pose());
      const cut = endsAt(isTask, "after");
      const lost = pose(ONE).catch(() => undefined);
      const first = root;
      open(await cut.left);
      await expect(pose(TWO)).rejects.toThrow("that the episode jokes/sketches/one asked for");
      expect(spent(ONE)).toEqual([["reserved", POSE]]);
      await pose(ONE);
      expect([fake.submitted("images2PosedRGBD").length, spent(ONE)]).toEqual([1, [["reserved", POSE], ["settled", POSE]]]);
      process.env.AVG_LIBRARY_ROOT = first;
      cut.let();
      await lost;
    });

    it("whose folder is moved meanwhile, before its job is noted: nothing is noted or sent, and the money is given back", async () => {
      await pose();
      const sets = join(channelDir(), "locations/kitchen/sets");
      const { message } = await heldUp("before", async () => renameSync(join(sets, "a"), join(sets, "b")), () => run(LOCATION_SPLAT_TOOL, ONE), () => undefined);
      expect(message).toMatch(/was moved or taken away while this call was held up\. Nothing was submitted/);
      expect([existsSync(note()), fake.submitted("posedImages2Splats").length, spent(ONE).slice(2).map(([type]) => type)]).toEqual([false, 0, ["reserved", "released"]]);
    });

    it("whose folder is being moved as its job is to be noted waits for that, and then notes nothing", async () => {
      await pose();
      const sets = join(channelDir(), "locations/kitchen/sets");
      let moving: Promise<void> | undefined;
      const { message } = await heldUp("before", () => new Promise<void>((held) => {
        moving = withLibraryLocks(root, [realpathSync(join(sets, "a"))], async () => {
          held();
          // The call goes on meanwhile as far as it can, which is to the lock: were it to need none, its note would be there after a few of its own reads.
          for (let turn = 0; turn < 2000 && !existsSync(note()); turn += 1) await stat(root);
          expect(existsSync(note())).toBe(false);
          renameSync(join(sets, "a"), join(sets, "b"));
        });
      }), () => run(LOCATION_SPLAT_TOOL, ONE), () => undefined);
      await moving;
      expect(message).toMatch(/was moved or taken away while this call was held up/);
      expect([existsSync(note()), fake.submitted("posedImages2Splats").length]).toEqual([false, 0]);
    });

    it("or has it still, and its note was taken away: nothing is sent for a job that is not noted, and the next asking gives the money back", async () => {
      expect((await heldUp("after", async () => rmSync(note()), () => pose(), () => undefined)).message).toMatch(/Nothing was submitted by this one/);
      expect([keys(), spent(ONE), keptOfSets()]).toEqual([[], [["reserved", POSE]], ["a.record.json"]]);
      await pose();
      expect([keys().length, spent(ONE).map(([type]) => type)]).toEqual([1, ["reserved", "released", "reserved", "settled"]]);
    });

    it("and a note that came from another machine is not taken for one that was never sent", async () => {
      await heldUp("after", async () => undefined, () => pose());
      writeFileSync(kept(), JSON.stringify({ ...JSON.parse(readFileSync(kept(), "utf-8")), mark: "of-another-machine" }));
      await expect(pose(TWO)).rejects.toThrow("that the episode jokes/sketches/one asked for");
      expect([keys(), spent(ONE), existsSync(note())]).toEqual([[], [["reserved", POSE]], true]);
    });

    it("to one that made the same step under the same name: its own request never left, which is known here, and its money is given back", async () => {
      await pose();
      const { address, end } = await serve();
      try {
        await heldUp("before", async () => expect(JSON.parse((await process_(address, TWO, LOCATION_SPLAT_TOOL)).stdout)).toMatchObject({ made: true }), () => run(LOCATION_SPLAT_TOOL, ONE));
      } finally { await end(); }
      await expect(run(LOCATION_SPLAT_TOOL, TWO)).rejects.toThrow("already exists");
      expect([fake.submitted("posedImages2Splats").length, spent(ONE).slice(2), existsSync(note())]).toEqual([1, [["reserved", DRAFT], ["released", undefined]], false]);
    }, 60_000);
  });

  it("a step made before is not a reason to let go of the job that makes it again", async () => {
    await pose();
    rmSync(join(channelDir(), "locations/kitchen/sets"), { recursive: true });
    const cut = endsAt(isTask, "after");
    const lost = pose(ONE).catch(() => undefined);
    const first = root;
    open(await cut.left);
    await expect(run(LOCATION_SPLAT_TOOL, TWO)).rejects.toThrow("that the episode jokes/sketches/one asked for");
    await pose(ONE);
    expect([fake.submitted("images2PosedRGBD").length, spent(ONE).map(([type]) => type)]).toEqual([2, ["reserved", "settled", "reserved", "settled"]]);
    process.env.AVG_LIBRARY_ROOT = first;
    cut.let();
    await lost;
  });

  it("the note of a job is taken away for that job alone", async () => {
    await pose();
    account({ plan: "paid", credits: CREDITS, maxWaitMinutes: 1 });
    atlas({ looksUntilDone: 8 });
    await failed(run(LOCATION_SPLAT_TOOL, ONE));
    const at = { libraryRoot: root, owner: ["jokes"] as const, levelDir: channelDir(), location: "kitchen", set: "a", shown: "locations/kitchen/sets/a" };
    const job = (await notes.placeJob(at))!;
    for (const other of [{ key: "sergio-another" }, { reserveId: "spend-another" }]) await notes.dropPlaceJob(at, { ...job, ...other });
    expect(existsSync(note())).toBe(true);
    await notes.dropPlaceJob(at, job);
    expect(existsSync(note())).toBe(false);
  });

  it("a note that came there meanwhile is not written over, nor the request beside it", async () => {
    await pose();
    let other = "";
    // Between the money set aside and the note: another's job is noted.
    const beside = () => note().replace(".json", ".request.json");
    const put = { by: TWO, key: "sergio-another", reserveId: "spend-0-another" };
    const call = run(LOCATION_SPLAT_TOOL, ONE, {}, undefined, (u) => {
      if (!(u as { content: { text: string }[] }).content[0]!.text.startsWith("Submitting")) return;
      other = JSON.stringify({ version: 1, step: "mesh-draft", task: "splats2Mesh", asked: "x", purpose: "x", price: {}, requestSha256: "x", startedAt: "x", operationId: "op", over: null, ...put });
      mkdirSync(join(channelDir(), ".place-jobs/kitchen"), { recursive: true });
      writeFileSync(note(), other);
      writeFileSync(beside(), "theirs");
    });
    const { message } = await failed(call);
    expect(message).toMatch(/another job was noted/);
    expect(message).not.toContain(root);
    expect([readFileSync(note(), "utf-8"), readFileSync(beside(), "utf-8"), fake.submitted("posedImages2Splats").length, spent(ONE).at(-1)![0]]).toEqual([other, "theirs", 0, "released"]);
  });

  it("the folder of the place's level is proven to be one that can be written in before anything is reserved", async () => {
    writeFileSync(join(channelDir(), ".making"), "in the way");
    await failed(pose());
    expect([fake.requests.length, spent(ONE)]).toEqual([0, []]);
  });
});

describe("the money of a call that was cut off", () => {
  it("before its job was noted is given back by the next asking, which sets its own aside once", async () => {
    budget(ONE, POSE / 1e6);
    const cut = endsAt((path) => path.includes("asset"), "before");
    const lost = pose(ONE).catch(() => undefined);
    const first = root;
    open(await cut.left);
    expect([spent(ONE), existsSync(note())]).toEqual([[["reserved", POSE]], false]);
    await pose(ONE);
    expect(spent(ONE)).toEqual([["reserved", POSE], ["released", undefined], ["reserved", POSE], ["settled", POSE]]);
    process.env.AVG_LIBRARY_ROOT = first;
    cut.let();
    await lost;
  });

  /** A splat of ONE whose process ended while Atlas worked: its money set aside, and open. */
  const splatLeft = async () => {
    await pose();
    const cut = endsAt((path) => /\/operations\//.test(path), "before");
    const lost = run(LOCATION_SPLAT_TOOL, ONE).catch(() => undefined);
    const first = root;
    open(await cut.left);
    return async () => { process.env.AVG_LIBRARY_ROOT = first; cut.let(); await lost; };
  };
  const isOpen = () => spent(ONE).slice(2, 3).concat(spent(ONE).filter(([type]) => type === "released"));

  it("on another machine stays set aside, and that is said: the notes of jobs are not there", async () => {
    const done = await splatLeft();
    rmSync(join(channelDir(), ".place-jobs"), { recursive: true });
    const made = await run(LOCATION_VIEWS_TOOL, ONE, { viewsId: "v", path: "orbit", count: 2 });
    expect(isOpen()).toEqual([["reserved", DRAFT]]);
    expect(made.content[0]!.text).toMatch(/⚠️ .*set aside for this set .* is open on the ledger of jokes\/sketches\/one, .*stays counted/);
    await done();
  });

  it("is closed by a call that finds its note gone when it wakes, for the job it made", async () => {
    const done = await splatLeft();
    let woke = false;
    between = { after: (path) => { if (/\/operations\//.test(path) && !woke) { woke = true; rmSync(note()); } } };
    const made = await run(LOCATION_SPLAT_TOOL, ONE);
    expect(made.content[0]!.text).not.toMatch(/⚠️ (the note|what)/);
    expect(spent(ONE).slice(2)).toEqual([["reserved", DRAFT], ["settled", DRAFT]]);
    await done();
  });

  it("noted, and cut off before the engine wrote so beside it, is one job and one payment", async () => {
    // As a process that ends between the two leaves them: the note, and a record that does not know it.
    const cut = endsAt(isTask, "before");
    const lost = pose(ONE).catch(() => undefined);
    const first = root;
    open(await cut.left);
    neverSent();
    // Without the note, nothing was sent: it is given back.
    rmSync(note());
    budget(ONE, POSE / 1e6);
    await pose(ONE);
    expect(spent(ONE).map(([type]) => type)).toEqual(["reserved", "released", "reserved", "settled"]);
    process.env.AVG_LIBRARY_ROOT = first;
    cut.let();
    await lost;
  });

  it("is not reckoned by a record that cannot be read: it is refused, and not written over", async () => {
    await pose();
    for (const text of ["{", "null", "[]", JSON.stringify({ version: 2 }), JSON.stringify({ ...JSON.parse(readFileSync(kept(), "utf-8")), noted: "x" })]) {
      writeFileSync(kept(), text);
      expect((await failed(run(LOCATION_SPLAT_TOOL, ONE))).message, text).toMatch(/what is known here of the jobs of .* cannot be read .*nothing was asked for/);
      expect([readFileSync(kept(), "utf-8"), spent(ONE).length, fake.submitted("posedImages2Splats").length]).toEqual([text, 2, 0]);
      writeFileSync(kept(), JSON.stringify({ version: 1, mark: "m", noted: [], answered: [], ended: {}, made: {} }));
    }
  });

  it("whose note was taken away on the disk stays set aside, and that is said", async () => {
    const done = await splatLeft();
    rmSync(note());
    const made = await run(LOCATION_VIEWS_TOOL, ONE, { viewsId: "v", path: "orbit", count: 2 });
    expect(isOpen()).toEqual([["reserved", DRAFT]]);
    expect(made.content[0]!.text).toMatch(/stays counted/);
    await done();
  });

  it("is given back for this set alone: what the episode set aside for another set, or for other work, stays", async () => {
    const cut = endsAt((path) => path.includes("asset"), "before");
    const lost = pose(ONE).catch(() => undefined);
    const first = root;
    open(await cut.left);
    const [mine] = (await readBudget(episodeDir(ONE), { root })).open;
    const aside = async (purpose: string, detail?: Record<string, unknown>) => {
      const kept = await reserveSpend(episodeDir(ONE), { root, episode: ONE, capability: "image.generate", provider: "fal", purpose, estimate: { currency: "USD", micros: 7 }, ...(detail ? { detail } : {}) });
      if (!kept.ok) throw new Error(kept.reason);
      return kept.reserveId;
    };
    const others = [await aside("another set", { ...mine!.detail, placeSet: "jokes/locations/kitchen/sets/b" }), await aside("another machine", { ...mine!.detail, mark: "another" }), await aside("an image")];
    await pose(ONE);
    const { open: left } = await readBudget(episodeDir(ONE), { root });
    expect(left.map(({ reserveId }) => reserveId)).toEqual(others);
    process.env.AVG_LIBRARY_ROOT = first;
    cut.let();
    await lost;
  });

  it("starts nothing where the settings cannot be read, though the job is noted: it was never heard of", async () => {
    const cut = endsAt(isTask, "before");
    const lost = pose(ONE).catch(() => undefined);
    const first = root;
    open(await cut.left);
    const before = keys().length;
    writeFileSync(join(episodeDir(ONE), "settings.yaml"), "budget: [");
    await expect(pose(ONE)).rejects.toThrow(/settings\.yaml/);
    writeFileSync(join(episodeDir(ONE), "settings.yaml"), "");
    writeFileSync(join(root, ATLAS_SETTINGS_RELATIVE), "{ not json");
    await expect(pose(ONE)).rejects.toThrow(/nothing was submitted/i);
    expect([keys().length, spent(ONE), existsSync(note())]).toEqual([before, [["reserved", POSE]], true]);
    account();
    await pose(ONE);
    expect(spent(ONE)).toEqual([["reserved", POSE], ["settled", POSE]]);
    process.env.AVG_LIBRARY_ROOT = first;
    cut.let();
    await lost;
  });

  it("is closed though the settings broke while the job was waited for", async () => {
    const cut = endsAt((path) => /\/operations\//.test(path), "before");
    const lost = pose(ONE).catch(() => undefined);
    const first = root;
    open(await cut.left);
    between = { before: (path) => { if (/\/operations\//.test(path)) writeFileSync(join(episodeDir(ONE), "settings.yaml"), "budget: ["); } };
    await pose(ONE);
    expect(spent(ONE)).toEqual([["reserved", POSE], ["settled", POSE]]);
    process.env.AVG_LIBRARY_ROOT = first;
    cut.let();
    await lost;
  });

  it("that cannot be closed is said, and is closed by the next asking of anyone", async () => {
    const cut = endsAt((path) => /\/operations\//.test(path), "before");
    const lost = pose(ONE).catch(() => undefined);
    const first = root;
    open(await cut.left);
    // The ledger's line cannot be written: a folder is at its lock.
    const lock = join(episodeDir(ONE), ".locks");
    between = { before: (path) => { if (/\/operations\//.test(path)) { rmSync(lock, { recursive: true, force: true }); writeFileSync(lock, "in the way"); } } };
    const made = await pose(ONE);
    expect(made.content[0]!.text).toMatch(/⚠️ what was set aside for this job is still open on the ledger of jokes\/sketches\/one/);
    expect(spent(ONE)).toEqual([["reserved", POSE]]);
    await expect(run(LOCATION_SPLAT_TOOL, TWO)).rejects.toThrow(/still open on the ledger of jokes\/sketches\/one/);
    between = {};
    rmSync(lock);
    await run(LOCATION_SPLAT_TOOL, TWO);
    expect([spent(ONE), spent(TWO).length]).toEqual([[["reserved", POSE], ["settled", POSE]], 2]);
    process.env.AVG_LIBRARY_ROOT = first;
    cut.let();
    await lost;
  });
});

it("money that could not be closed is said by a call that ends in an error too", async () => {
  await pose();
  await run(LOCATION_SPLAT_TOOL, ONE);
  atlas({ failing: { splats2Mesh: { reason: "NO_SURFACE", message: "no" } } });
  const lock = join(episodeDir(TWO), ".locks");
  between = { before: (path) => { if (/\/operations\//.test(path)) { rmSync(lock, { recursive: true, force: true }); writeFileSync(lock, "in the way"); } } };
  expect((await failed(run(LOCATION_MESH_TOOL, TWO))).message).toMatch(/failed .*⚠️ what was set aside for this job is still open on the ledger of jokes\/sketches\/two/s);
  expect(spent(TWO)).toEqual([["reserved", toMicros(1)]]);
  between = {};
  rmSync(lock);
  await failed(run(LOCATION_MESH_TOOL, ONE));
  expect(spent(TWO)).toEqual([["reserved", toMicros(1)], ["settled", toMicros(1)]]);
});

describe("what is written once a step is made", () => {
  /** End a call as it writes that a step was made: before that, or after it and before the note is ended. */
  const endsWhereMade = async (when: "before" | "after", call: () => Promise<unknown>) => {
    const real = notes.countMade;
    const spy = vi.spyOn(notes, "countMade").mockImplementation(async (...said) => {
      if (when === "after") await real(...said);
      throw new Error("the process ended here");
    });
    try { await expect(call()).rejects.toThrow("the process ended here"); } finally { spy.mockRestore(); }
  };

  it("is written while its job is noted still: ended before that, the job is there to be collected, and no other of the step takes its place", async () => {
    await pose();
    await endsWhereMade("before", () => run(LOCATION_SPLAT_TOOL, ONE));
    expect(existsSync(note())).toBe(true);
    // A call that was held up all that time notes nothing over it.
    const at = { libraryRoot: root, owner: ["jokes"] as const, levelDir: channelDir(), location: "kitchen", set: "a", shown: "locations/kitchen/sets/a" };
    const late = { ...(await notes.placeJob(at))!, by: TWO, key: "sergio-late", reserveId: "spend-late" };
    await expect(notes.notesOf(at).begin(late, {}, null, () => undefined)).rejects.toThrow(/another job was noted/);
    await run(LOCATION_SPLAT_TOOL, ONE);
    expect([fake.submitted("posedImages2Splats").length, spent(ONE).slice(2).map(([type]) => type), existsSync(note())]).toEqual([1, ["reserved", "settled"], false]);
  });

  it("names the job that made it, though neither its note nor what is known had heard of it: its money is never given back", async () => {
    await pose();
    const cut = endsAt(isTask, "after");
    const lost = run(LOCATION_SPLAT_TOOL, ONE).catch(() => undefined);
    const first = root;
    open(await cut.left);
    // The call that takes the job up can write neither the operation nor that the name was answered.
    const real = notes.notesOf;
    const spies = [
      vi.spyOn(notes, "knowAnswered").mockRejectedValue(new Error("no room")),
      vi.spyOn(notes, "notesOf").mockImplementation((at) => ({ ...real(at), write: async () => { throw new Error("no room"); } })),
    ];
    await endsWhereMade("after", () => run(LOCATION_SPLAT_TOOL, ONE));
    for (const spy of spies) spy.mockRestore();
    expect(JSON.parse(readFileSync(note(), "utf-8")).operationId).toBeNull();
    await run(LOCATION_MESH_TOOL, TWO);
    expect([spent(ONE).slice(2), fake.submitted("posedImages2Splats").length, existsSync(note())]).toEqual([[["reserved", DRAFT], ["settled", DRAFT]], 1, false]);
    process.env.AVG_LIBRARY_ROOT = first;
    cut.let();
    await lost;
  });
});

describe("a job that may be running", () => {
  const splatting = async (options: FakeAtlasOptions = { looksUntilDone: 8 }) => {
    await pose();
    account({ plan: "paid", credits: CREDITS, maxWaitMinutes: 1 });
    atlas(options);
  };

  it("turned away only when asked a second time, keeps its note and its money", async () => {
    await splatting({});
    open(root, 1);
    fake.interruptions.push({ status: 503, afterAccepting: true }, { status: 402 });
    await failed(run(LOCATION_SPLAT_TOOL, ONE));
    expect([spent(ONE).at(-1), existsSync(note())]).toEqual([["settled", DRAFT], true]);
    await run(LOCATION_SPLAT_TOOL, ONE);
    expect([fake.submitted("posedImages2Splats").length, spent(ONE).filter(([type]) => type === "reserved").length]).toEqual([1, 2]);
  });

  it("taken over from an episode that is gone, and turned away, keeps its note and its money", async () => {
    const cut = endsAt(isTask, "after");
    const lost = pose(ONE).catch(() => undefined);
    const first = root;
    open(await cut.left);
    renameSync(episodeDir(ONE), join(root, "away"));
    fake.interruptions.push({ status: 402 });
    await failed(pose(TWO));
    expect([spent(TWO), existsSync(note())]).toEqual([[["reserved", POSE], ["settled", POSE]], true]);
    await pose(TWO);
    expect([fake.submitted("images2PosedRGBD").length, spent(TWO).length]).toEqual([1, 2]);
    process.env.AVG_LIBRARY_ROOT = first;
    cut.let();
    await lost;
  });

  it("is not given up, nor its note taken, while a call waits for it", async () => {
    await pose();
    let answer: Promise<Error> | undefined;
    between.before = async (path) => { if (/\/operations\//.test(path) && !answer) { answer = failed(sets({ ...ONE, cancel: { ...WHERE, step: "splat-draft", giveUp: true } })); await answer; expect(existsSync(note())).toBe(true); } };
    await run(LOCATION_SPLAT_TOOL, ONE);
    expect((await answer!).message).toMatch(/somebody is at the job splat-draft .* now: a call that waits for it.*end that call first/);
  });

  it("asked to stop and running still, or finished before it was asked, keeps its note", async () => {
    await splatting({ looksUntilDone: 30 });
    await failed(run(LOCATION_SPLAT_TOOL, ONE));
    const { operationId } = JSON.parse(readFileSync(note(), "utf-8"));
    const real = fake.transport;
    const says = (done: boolean, response: object | null) => Object.defineProperty(fake, "transport", { configurable: true, get: () => ({ request: async (request: { url: string }, signal?: AbortSignal) => (request.url.endsWith(":cancel")
      ? { status: 200, headers: {}, body: JSON.stringify({ id: operationId, name: `accounts/a/projects/p/operations/${operationId}`, metadata: { task: "posedImages2Splats" }, done, response, error: null }) } : real.request(request as never, signal)) }) });
    says(false, null);
    expect(await sets({ ...ONE, cancel: { ...WHERE, step: "splat-draft" } })).toMatch(/still\. The set takes no other job until it has ended/);
    expect(existsSync(note())).toBe(true);
    says(true, {});
    expect(await sets({ ...ONE, cancel: { ...WHERE, step: "splat-draft" } })).toMatch(/had already finished: call the step's tool again/);
    expect(existsSync(note())).toBe(true);
  });

  it("whose reservation was given back and that was never heard of is anyone's; one of another purpose is not it", async () => {
    const cut = endsAt(isTask, "before");
    const lost = pose(ONE).catch(() => undefined);
    const first = root;
    open(await cut.left);
    const noted = JSON.parse(readFileSync(note(), "utf-8"));
    const ref = { root, episode: ONE };
    // A reservation of that id for something else is not this job's.
    expect(await notes.whoseJob(root, ONE, noted)).toEqual({ is: "ours", paid: true });
    expect(await notes.whoseJob(root, ONE, { ...noted, purpose: "an image" })).toEqual({ is: "nobodys" });
    expect(await notes.whoseJob(root, TWO, noted)).toEqual({ is: "theirs" });
    await releaseSpend(episodeDir(ONE), { ...ref, reserveId: noted.reserveId, reason: "given back" });
    expect(await notes.whoseJob(root, TWO, noted)).toEqual({ is: "nobodys" });
    expect(await notes.whoseJob(root, TWO, { ...noted, operationId: "op_1" })).toEqual({ is: "theirs" });
    process.env.AVG_LIBRARY_ROOT = first;
    cut.let();
    await lost;
  });

  it("has a name of its own in the channel's place and in the series', though the same is asked of the same pictures", async () => {
    await pose(OTHER);
    ofTheSeries();
    for (const name of ["a", "b", "c"]) cpSync(join(channelDir(), `locations/kitchen/photos/${name}.png`), join(seriesDir(), `locations/kitchen/photos/${name}.png`));
    await pose(ONE);
    await run(LOCATION_SPLAT_TOOL, OTHER);
    cpSync(join(channelDir(), "locations/kitchen/sets/a/posed.json"), join(seriesDir(), "locations/kitchen/sets/a/posed.json"));
    const same = record(seriesDir());
    writeFileSync(join(seriesDir(), "locations/kitchen/sets/a/set.json"), JSON.stringify({ ...same, posed: { ...same.posed, framesSha256: record().posed.framesSha256 } }));
    await run(LOCATION_SPLAT_TOOL, ONE);
    expect([new Set(keys()).size, fake.submitted("posedImages2Splats").length]).toEqual([4, 2]);
  });
});

it("a channel that has two names has one job for a set, and a refusal names no place of the machine", async () => {
  symlinkSync(channelDir(), join(root, "gags"));
  let second: Promise<Error> | undefined;
  between.before = async (path) => { if (isTask(path) && !second) { second = failed(pose({ ...TWO, channel: "gags" })); await second; } };
  await pose(ONE);
  const { message } = await second!;
  expect(message).toMatch(/another call is at work/);
  expect(message).not.toContain(root);
  expect(keys()).toHaveLength(1);
});

it("a set.json that is not one is refused in words, for a shared set and for a film's", async () => {
  await pose();
  const at = join(channelDir(), "locations/kitchen/sets/a/set.json");
  const whole = record();
  const { views: _views, ...without } = whole;
  for (const text of ["{", "[]", "null", JSON.stringify(without), JSON.stringify({ ...whole, splats: [] })]) {
    writeFileSync(at, text);
    await expect(run(LOCATION_SPLAT_TOOL, ONE), text).rejects.toThrow(/locations\/kitchen\/sets\/a\/set\.json is not the record of a set/);
  }
  const film = join(root, "tide/locations/kitchen/sets/a");
  mkdirSync(film, { recursive: true });
  writeFileSync(join(root, "tide/film.yaml"), "title: Tide\n");
  writeFileSync(join(film, "set.json"), JSON.stringify(without));
  await expect(run(LOCATION_SPLAT_TOOL, { film: "tide" })).rejects.toThrow(/locations\/kitchen\/sets\/a\/set\.json is not the record of a set/);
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
      const { message } = await failed(pose());
      expect(message, text).toMatch(/nothing was asked for/);
      if (text === "{") expect(message).toMatch(/lets the set go .*free: true.*stays counted.*may be paid a second time/);
    }
    expect([fake.requests.length, spent(ONE)]).toEqual([0, []]);
  });
});
